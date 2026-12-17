import { ref } from 'vue';
import type { AdminApi, AdminError, AdminRoute, Me } from '../../../services/api/src/admin/contract';
import { navigate, route as currentRoute } from './router';

export const API_BASE = '/avtryon/api/admin';

export type CallParams = Record<string, string | number | boolean | undefined>;

export class AdminApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'AdminApiError';
    this.status = status;
    this.code = code;
  }
}

export function messageOf(error: unknown): string {
  if (error instanceof AdminApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return '操作失败，请稍后重试';
}

export const me = ref<Me | null>(null);

export function setMe(user: Me | null): void {
  me.value = user;
}

const SKIP_401_REDIRECT: ReadonlySet<AdminRoute> = new Set([
  'POST /login',
  'GET /setup/:token',
  'POST /setup',
]);

export function buildRequestUrl(
  route: AdminRoute,
  params?: CallParams,
  base = API_BASE,
): { method: string; url: string } {
  const space = route.indexOf(' ');
  const method = route.slice(0, space);
  const pattern = route.slice(space + 1);
  const used = new Set<string>();

  const path = pattern.replace(/:([A-Za-z0-9_]+)/g, (_m, key: string) => {
    const value = params?.[key];
    if (value === undefined || value === '') {
      throw new Error(`Missing route parameter: ${key}`);
    }
    used.add(key);
    return encodeURIComponent(String(value));
  });

  const query = new URLSearchParams();
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (used.has(k) || v === undefined || v === '') continue;
      query.set(k, String(v));
    }
  }
  const qs = query.toString();
  const cleanBase = base.replace(/\/+$/, '');
  return { method, url: `${cleanBase}${path}${qs ? `?${qs}` : ''}` };
}

function isAdminError(value: unknown): value is AdminError {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return v.success === false && typeof v.code === 'string' && typeof v.message === 'string';
}

export interface AdminClientOptions {
  base?: string;
  fetchImpl?: typeof fetch;
  onUnauthorized?: () => void;
}

export function createAdminClient(options: AdminClientOptions = {}) {
  const base = options.base ?? API_BASE;
  const fetchImpl = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  const onUnauthorized =
    options.onUnauthorized ??
    (() => {
      me.value = null;
      if (currentRoute.value.name !== 'setup' && currentRoute.value.name !== 'login') {
        navigate('/login');
      }
    });

  async function request<R extends AdminRoute>(
    route: R,
    params?: CallParams,
    body?: AdminApi[R]['req'],
  ): Promise<AdminApi[R]['res']> {
    const { method, url } = buildRequestUrl(route, params, base);
    const headers: Record<string, string> = {};
    let encodedBody: BodyInit | undefined;

    if (body instanceof Blob) {
      headers['Content-Type'] = body.type || 'application/octet-stream';
      encodedBody = body;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      encodedBody = JSON.stringify(body);
    }

    let res: Response;
    try {
      res = await fetchImpl(url, {
        method,
        credentials: 'same-origin',
        headers,
        body: encodedBody,
      });
    } catch {
      throw new AdminApiError(0, 'OFFLINE', '无法连接服务器，请检查网络');
    }

    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (!res.ok) {
      if (res.status === 401 && !SKIP_401_REDIRECT.has(route)) {
        onUnauthorized();
      }
      if (isAdminError(parsed)) {
        throw new AdminApiError(res.status, parsed.code, parsed.message);
      }
      throw new AdminApiError(res.status, 'HTTP_ERROR', `请求失败（${res.status}）`);
    }

    return parsed as AdminApi[R]['res'];
  }

  return { call: request };
}

const defaultClient = createAdminClient();

type CallHandler = <R extends AdminRoute>(
  route: R,
  params?: CallParams,
  body?: AdminApi[R]['req'],
) => Promise<AdminApi[R]['res']>;

let overrideHandler: CallHandler | null = null;

/** Used by unit tests to inject a fresh in-memory mock server without bundling mock.ts into production. */
export function setCallHandler(handler: CallHandler | null): void {
  overrideHandler = handler;
}

export async function call<R extends AdminRoute>(
  route: R,
  params?: CallParams,
  body?: AdminApi[R]['req'],
): Promise<AdminApi[R]['res']> {
  if (overrideHandler) {
    return overrideHandler(route, params, body);
  }
  if (import.meta.env.VITE_ADMIN_MOCK === '1') {
    const { mockCall } = await import('./mock');
    return mockCall(route, params, body);
  }
  return defaultClient.call(route, params, body);
}
