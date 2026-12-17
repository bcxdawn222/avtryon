import { computed, ref } from 'vue';

// The page's client for services/api: invite-code login, balance, garments, character pictures, tickets. The login
// token is kept in localStorage; a 401 on any call signs out.

export type Me = { readonly name: string; readonly balanceMs: number };
export type UsageSession = { readonly startedAt: number; readonly chargedMs: number; readonly state: 'open' | 'closed' };
export type Usage = { readonly balanceMs: number; readonly sessions: readonly UsageSession[] };
export type GarmentKind = 'top' | 'bottom' | 'dress';
export type Garment = {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly kind?: GarmentKind;
  readonly mine?: boolean;
};
export type IssuedTicket = { readonly ticket: string; readonly expiresAt: number; readonly model: string; readonly scope?: 'tryon' | 'character' };
export type Character = { readonly id: number; readonly url: string; readonly createdAt: number };
/** What each picture is confirmed against before upload (compliance section 6); the version goes with the upload. */
export type Statement = { readonly version: string; readonly text: string };

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const KEY = 'avtryon.login';

/** Formats a millisecond duration as "x 小时 y 分钟", clamping negative values to 0. */
export function formatDuration(ms: number): string {
  const minutes = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 60_000) : 0;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}

/** One session's charged time, to the second, so a short session never reads as nothing: 38 秒, 3 分 12 秒, 1 小时 5 分. */
export function formatSpan(ms: number): string {
  const s = Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0;
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
  return `${Math.floor(s / 3600)} 小时 ${Math.floor((s % 3600) / 60)} 分`;
}

/** A message for the user from anything thrown. */
export function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error && error.message ? error.message : '出错了，请重试';
}

export function createApi(
  base: string = __API_BASE__,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage,
) {
  const token = ref(storage.getItem(KEY));

  function signOut(): void {
    token.value = null;
    storage.removeItem(KEY);
  }

  // A Blob is sent as itself (a picture); any other body as JSON.
  async function call<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: object | Blob): Promise<T> {
    const headers: Record<string, string> = {};
    if (token.value) headers.Authorization = `Bearer ${token.value}`;
    if (body instanceof Blob) headers['Content-Type'] = body.type;
    else if (body) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, { method, headers, body: body instanceof Blob ? body : body ? JSON.stringify(body) : undefined });
    } catch {
      throw new ApiError(0, 'OFFLINE', '连不上 avtryon 服务，检查网络后再试');
    }
    const data = (await res.json().catch(() => null)) as { code?: string; message?: string } | null;
    if (!res.ok) {
      if (res.status === 401 && path !== '/login') signOut();
      // Only our own errors carry a code and a message written for people; anything else (a framework 404 from an
      // older service, a proxy page) gets a plain Chinese line instead of its raw text.
      if (data?.code && data.message) throw new ApiError(res.status, data.code, data.message);
      throw new ApiError(res.status, 'HTTP_ERROR', res.status === 404 ? 'avtryon 服务版本不对，请重启服务后再试' : `请求失败（${res.status}）`);
    }
    return data as T;
  }

  return {
    signedIn: computed(() => token.value !== null),
    async login(code: string): Promise<void> {
      const { token: issued } = await call<{ token: string }>('POST', '/login', { code: code.trim() });
      token.value = issued;
      storage.setItem(KEY, issued);
    },
    me: () => call<Me>('GET', '/me'),
    usage: () => call<Usage>('GET', '/me/usage'),
    garments: () => call<Garment[]>('GET', '/garments'),
    uploadGarment: (file: Blob, name: string, kind: GarmentKind) =>
      call<Garment>('POST', `/garments?name=${encodeURIComponent(name)}&kind=${encodeURIComponent(kind)}`, file),
    updateGarment: (id: string, patch: { readonly name?: string; readonly kind?: GarmentKind }) =>
      call<Garment>('PATCH', `/garments/${encodeURIComponent(id)}`, patch),
    removeGarment: (id: string) => call<{ ok: true }>('DELETE', `/garments/${encodeURIComponent(id)}`),
    statement: () => call<Statement>('GET', '/characters/statement'),
    characters: () => call<Character[]>('GET', '/characters'),
    /** Only after the person confirmed this picture against this statement version. */
    uploadCharacter: (picture: Blob, statementVersion: string) =>
      call<Character>('POST', `/characters?statement=${encodeURIComponent(statementVersion)}`, picture),
    removeCharacter: (id: number) => call<{ ok: true }>('DELETE', `/characters/${id}`),
    /** A try-on ticket, or with a character id one bound to that picture. */
    ticket: (character?: number) => call<IssuedTicket>('POST', '/ticket', character === undefined ? undefined : { character }),
    signOut,
  };
}

export type Api = ReturnType<typeof createApi>;

export const api = createApi();
