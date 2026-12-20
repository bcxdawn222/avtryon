import { computed, ref } from 'vue';

export type LoginFields =
  | { mode: 'password'; username: string; password: string }
  | { mode: 'bind'; username: string; password: string; code: string }
  | { mode: 'invite'; code: string };
export type LoginRequest = LoginFields & { id: string; offset: number };
export type LoginPuzzle = { id: string; image: string; piece: string };

export type Me = { readonly name: string; readonly balanceMs: number };
export type UsageSession = { readonly startedAt: number; readonly chargedMs: number; readonly state: 'open' | 'closed' };
export type Usage = { readonly stopPending?: boolean; readonly balanceMs: number; readonly sessions: readonly UsageSession[] };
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
export type CatalogCharacter = {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly sort: number;
  readonly category?: string;
  readonly thumb?: string;
};
export type LedgerItem = {
  readonly id: number;
  readonly kind: 'recharge' | 'redeem' | 'adjust' | 'consume' | 'refund';
  readonly deltaMs: number;
  readonly balanceAfterMs: number;
  readonly note: string;
  readonly createdAt: number;
  readonly ref: string;
};
export type LedgerPage = { readonly items: readonly LedgerItem[]; readonly page: number; readonly pageSize: number; readonly total: number };
export type Plan = {
  readonly id: number;
  readonly name: string;
  readonly priceCents: number;
  readonly baseMs: number;
  readonly bonusMs: number;
  readonly creditsMs: number;
  readonly level: number;
  readonly durationDays: number;
  readonly sort: number;
  readonly enabled: boolean;
  readonly createdAt: number;
};
export type OrderStatus = 'pending' | 'paid' | 'cancelled';
export type Order = {
  readonly id: number;
  readonly orderNo: string;
  readonly planId: number;
  readonly planName: string;
  readonly amountCents: number;
  readonly creditsMs: number;
  readonly status: OrderStatus;
  readonly createdAt: number;
  readonly paidAt: number | null;
  readonly paidBy: string | null;
  readonly note: string;
  readonly cancelledAt: number | null;
};
export type OrderPage = { readonly items: readonly Order[]; readonly page: number; readonly pageSize: number; readonly total: number };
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
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
) {
  const web = base === '/avtryon/api';
  const saved = web ? null : storage ?? localStorage;
  const token = ref(saved?.getItem(KEY) ?? null);
  const signedIn = ref(token.value !== null);
  let generation = 0;
  let pageSession: string | undefined;

  function clearSession(): void {
    generation++;
    pageSession = undefined;
    token.value = null;
    saved?.removeItem(KEY);
    signedIn.value = false;
  }

  async function signOut(): Promise<void> {
    const current = generation;
    await call('POST', '/logout');
    if (current === generation) clearSession();
  }

  async function restore(): Promise<void> {
    if (!web) return;
    try {
      const account = await call<{ pageSession?: unknown }>('GET', '/me');
      if (typeof account.pageSession !== 'string' || !account.pageSession) throw new ApiError(502, 'UPDATE_REQUIRED', '服务版本不匹配，请稍后刷新');
      pageSession = account.pageSession;
      signedIn.value = true;
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) throw error;
    }
  }

  // A Blob is sent as itself (a picture); any other body as JSON.
  async function call<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: object | Blob): Promise<T> {
    const current = generation;
    const headers: Record<string, string> = web ? { 'X-Mira-Web': '1' } : {};
    const loginCall = path === '/login' || path === '/login/puzzle';
    if (web && !loginCall) {
      if (pageSession) headers['X-Mira-Page'] = pageSession;
      else if (path !== '/me') throw new ApiError(401, 'SESSION_CHANGED', '请重新确认登录账号');
    }
    const sentToken = token.value;
    if (sentToken && !loginCall) headers.Authorization = `Bearer ${sentToken}`;
    if (body instanceof Blob) headers['Content-Type'] = body.type;
    else if (body) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, {
        credentials: web ? 'same-origin' : 'omit', redirect: 'error', method, headers, body: body instanceof Blob ? body : body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(body instanceof Blob ? 50_000 : 15_000),
      });
    } catch {
      throw new ApiError(0, 'OFFLINE', '连不上 幻映 Live 服务，检查网络后再试');
    }
    const data = (await res.json().catch(() => null)) as { code?: string; message?: string } | null;
    if (!res.ok) {
      if (res.status === 401 && !loginCall && current === generation) clearSession();
      // Only our own errors carry a code and a message written for people; anything else (a framework 404 from an
      // older service, a proxy page) gets a plain Chinese line instead of its raw text.
      if (data?.code && data.message) throw new ApiError(res.status, data.code, data.message);
      throw new ApiError(res.status, 'HTTP_ERROR', res.status === 404 ? '幻映 Live 服务版本不对，请重启服务后再试' : `请求失败（${res.status}）`);
    }
    if (current !== generation) throw new ApiError(401, 'SESSION_CHANGED', '登录已变更');
    return data as T;
  }

  return {
    signedIn: computed(() => signedIn.value),
    restore,
    puzzle: (mode: LoginFields['mode']) => call<LoginPuzzle>('POST', '/login/puzzle', { mode }),
    async login(request: LoginRequest, remember: boolean): Promise<void> {
      if (web) {
        const result = await call<{ signedIn?: boolean }>('POST', '/login', { ...request, remember });
        if (result?.signedIn !== true) throw new ApiError(502, 'BAD_LOGIN_REPLY', '登录未完成，请重试');
        clearSession();
        await restore();
        if (!signedIn.value) throw new ApiError(401, 'COOKIES_REQUIRED', '请允许此网站使用 Cookie 后重新登录');
        return;
      }
      const { token: issued } = await call<{ token: string }>('POST', '/login', request);
      if (!issued || typeof issued !== 'string') throw new ApiError(502, 'BAD_LOGIN_REPLY', '登录未完成，请重试');
      if (remember) saved?.setItem(KEY, issued);
      else saved?.removeItem(KEY);
      generation++;
      token.value = issued;
      signedIn.value = true;
    },
    desktopCode: () => call<{ code: string }>('POST', '/me/desktop-code'),
    revokeDesktop: () => call<{ ok: true }>('POST', '/me/revoke-desktop'),
    me: () => call<Me>('GET', '/me'),
    usage: () => call<Usage>('GET', '/me/usage'),
    ledger: (page = 1, pageSize = 20) => call<LedgerPage>('GET', `/me/ledger?page=${page}&pageSize=${pageSize}`),
    plans: () => call<Plan[]>('GET', '/plans'),
    redeem: (code: string) => call<{ creditedMs: number; balanceMs: number; codeId: number }>('POST', '/redeem', { code: code.trim() }),
    createOrder: (planId: number) =>
      call<{ orderNo: string; amountCents: number; creditsMs: number; status: OrderStatus }>('POST', '/orders', { planId }),
    orders: (page = 1, pageSize = 20) => call<OrderPage>('GET', `/orders?page=${page}&pageSize=${pageSize}`),
    cancelOrder: (orderNo: string) => call<Order>('POST', `/orders/${encodeURIComponent(orderNo)}/cancel`),
    garments: () => call<Garment[]>('GET', '/garments'),
    uploadGarment: (file: Blob, name: string, kind: GarmentKind) =>
      call<Garment>('POST', `/garments?name=${encodeURIComponent(name)}&kind=${encodeURIComponent(kind)}`, file),
    updateGarment: (id: string, patch: { readonly name?: string; readonly kind?: GarmentKind }) =>
      call<Garment>('PATCH', `/garments/${encodeURIComponent(id)}`, patch),
    removeGarment: (id: string) => call<{ ok: true }>('DELETE', `/garments/${encodeURIComponent(id)}`),
    characters: () => call<Character[]>('GET', '/characters'),
    // Public polling must neither send the login nor sign the user out on a 401.
    async updateInfo(): Promise<unknown> {
      const response = await fetchImpl(`${base}/version`, {
        cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    },
    catalogCharacters: () => call<CatalogCharacter[]>('GET', '/catalog/characters'),
    uploadCharacter: (picture: Blob) => call<Character>('POST', '/characters', picture),
    removeCharacter: (id: number) => call<{ ok: true }>('DELETE', `/characters/${id}`),
    /** A try-on ticket, or with a character id one bound to that picture. */
    ticket: (character?: number | string) => call<IssuedTicket>('POST', '/ticket', character === undefined ? undefined : { character }),
    closeStaleSessions: web ? undefined : () => call<{ closed: number }>('POST', '/rt/sessions/close-stale'),
    signOut,
  };
}

export type Api = ReturnType<typeof createApi>;

export const api = createApi();
