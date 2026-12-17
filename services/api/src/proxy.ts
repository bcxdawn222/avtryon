import { sha256Hex } from './character.ts';
import type { Config } from './config.ts';
import { openTicket, type Ticket } from './ticket.ts';

// Same-origin proxy for the four Xmax calls the Web SDK makes (session, heartbeat, close, relay), after shanshang
// apps/server/src/lib/rtProxy.js. The client sends its ticket where the SDK puts the API key; the proxy checks it,
// checks the body, and calls Xmax with the temporary key sealed inside.

export type Endpoint = 'session' | 'heartbeat' | 'close' | 'relay';

export type ProxyRequest = {
  readonly endpoint: Endpoint;
  /** The X-Api-Key header the SDK sends: our ticket. */
  readonly token: unknown;
  /** Path parameter of heartbeat and close. */
  readonly sessionId?: string;
  readonly body: unknown;
};

export type ProxyResponse = { readonly status: number; readonly body: unknown };

/** Which Xmax session belongs to which ticket, and the time ledger. One ticket opens one session. */
export interface SessionBook {
  /** Takes the ticket's single session slot; false when it is taken or being taken. */
  claim(ticket: Ticket, now: number): boolean;
  /** Gives the slot back when creating the session failed. */
  unclaim(ticket: Ticket): void;
  /** The session Xmax opened for this ticket, and the model instance it runs on (what the relay calls modelId). */
  bind(ticket: Ticket, sessionId: string, modelId: string | null, now: number): void;
  /** With a modelId, also that it is the instance this session runs on. */
  owns(ticket: Ticket, sessionId: string, modelId?: string): boolean;
  /** Whether this ticket's session was revoked by an admin or its account was disabled while live. */
  revoked?(ticket: Ticket, sessionId: string, modelId?: string): boolean;
  heartbeat(ticket: Ticket, sessionId: string, now: number): { readonly exhausted: boolean };
  close(ticket: Ticket, sessionId: string, now: number): void;
}

export type ForwarderDeps = {
  readonly config: Config;
  readonly book: SessionBook;
  readonly fetchImpl: typeof fetch;
  readonly now: () => number;
  readonly garmentAllowed: (accountId: number, url: string) => boolean;
};

type Call = {
  readonly method: 'POST' | 'PUT' | 'DELETE';
  readonly path: string;
  readonly body: unknown;
  readonly sessionId: string;
  readonly modelId?: string;
};

const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
const END_GRACE_MS = 60_000;
const UPSTREAM_TIMEOUT_MS = 15_000;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasOnly = (v: unknown, keys: readonly string[]) => isObject(v) && Object.keys(v).every((k) => keys.includes(k));
const fail = (status: number, code: string, message: string): ProxyResponse => ({ status, body: { success: false, code, message } });

const BAD_REQUEST = fail(400, 'BAD_REQUEST', '参数不正确');

function plan(req: ProxyRequest, ticket: Ticket, garmentAllowed: (accountId: number, url: string) => boolean): Call | ProxyResponse {
  const body = req.body;
  switch (req.endpoint) {
    case 'session':
      if (!hasOnly(body, ['model']) || (body as { model?: unknown }).model !== ticket.model) return BAD_REQUEST;
      return { method: 'POST', path: '/session', body, sessionId: '' };
    case 'relay': {
      if (!hasOnly(body, ['sessionId', 'modelId', 'data'])) return BAD_REQUEST;
      const { sessionId, modelId, data } = body as Record<string, unknown>;
      // modelId is the model instance Xmax put the session on (modelUid in the session response), not the model name.
      // forward checks it against the ledger, which ties the session, and so its model, to this ticket.
      if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId) || typeof modelId !== 'string' || !SESSION_ID.test(modelId) || !isObject(data)) {
        return BAD_REQUEST;
      }
      // A tryon ticket may name any listed garment or this account's own live uploaded garment; a character ticket
      // only the picture it was issued for. This guards the HTTP relay only: commands over RTC go to Xmax directly.
      const params = data.params;
      if (isObject(params) && 'ref_image_path' in params) {
        const ref = params.ref_image_path;
        const allowed = ticket.scope === 'character'
          ? typeof ref === 'string' && sha256Hex(ref) === ticket.refHash
          : typeof ref === 'string' && garmentAllowed(ticket.accountId, ref);
        if (!allowed) {
          return fail(400, 'INVALID_REF', ticket.scope === 'character' ? '只能用这次选的人物图' : '这件衣服不能试穿');
        }
      }
      return { method: 'POST', path: '/client-event/relay', body, sessionId, modelId };
    }
    case 'heartbeat':
    case 'close': {
      const id = req.sessionId ?? '';
      if (!SESSION_ID.test(id)) return BAD_REQUEST;
      const grace = (body as { firstHeartbeatGraceSeconds?: unknown } | undefined)?.firstHeartbeatGraceSeconds;
      const bodyOk = body === undefined || (req.endpoint === 'heartbeat'
        ? hasOnly(body, ['firstHeartbeatGraceSeconds']) && (grace === undefined || (Number.isInteger(grace) && (grace as number) >= 0 && (grace as number) <= 600))
        : hasOnly(body, []));
      if (!bodyOk) return BAD_REQUEST;
      const path = `/session/${encodeURIComponent(id)}${req.endpoint === 'heartbeat' ? '/heartbeat' : ''}`;
      return { method: req.endpoint === 'heartbeat' ? 'PUT' : 'DELETE', path, body, sessionId: id };
    }
  }
}

function sessionIdOf(body: unknown): string | null {
  const data = isObject(body) && isObject(body.data) ? body.data : {};
  const id = data.sessionUid ?? data.sessionId ?? (isObject(body) ? body.sessionUid ?? body.sessionId : undefined);
  return typeof id === 'string' && SESSION_ID.test(id) ? id : null;
}

function modelIdOf(body: unknown): string | null {
  const data = isObject(body) && isObject(body.data) ? body.data : {};
  return typeof data.modelUid === 'string' && SESSION_ID.test(data.modelUid) ? data.modelUid : null;
}

export function createForwarder({ config, book, fetchImpl, now, garmentAllowed }: ForwarderDeps) {
  async function upstream(ticket: Ticket, call: Pick<Call, 'method' | 'path' | 'body'>): Promise<Response> {
    return fetchImpl(`${config.xmax.apiBase}${call.path}`, {
      method: call.method,
      redirect: 'error',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Api-Key': ticket.key,
        'X-Platform': 'web', 'X-SDK-Version': config.xmax.sdkVersion },
      body: call.body === undefined ? undefined : JSON.stringify(call.body),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  }

  return async function forward(req: ProxyRequest): Promise<ProxyResponse> {
    if (!config.xmax.apiBase) return fail(503, 'ENGINE_NOT_CONFIGURED', '换装服务还没配置');
    const grace = req.endpoint === 'heartbeat' || req.endpoint === 'close' ? END_GRACE_MS : 0;
    const opened = openTicket(config.ticketSecret, req.token, now(), grace);
    if (!opened.ok) return fail(401, 'INVALID_TICKET', '试穿凭证无效或已过期');
    const ticket = opened.ticket;
    const call = plan(req, ticket, garmentAllowed);
    if ('status' in call) return call;
    if (req.endpoint === 'session') {
      if (!book.claim(ticket, now())) return fail(409, 'SESSION_BOUND', '这张凭证已经建过会话');
    } else if ((req.endpoint === 'heartbeat' || req.endpoint === 'relay') && book.revoked?.(ticket, call.sessionId, call.modelId)) {
      await upstream(ticket, { method: 'DELETE', path: `/session/${encodeURIComponent(call.sessionId)}`, body: undefined }).catch(() => undefined);
      book.close(ticket, call.sessionId, now());
      return fail(403, 'SESSION_REVOKED', '管理员已停止这次实时生成');
    } else if (!book.owns(ticket, call.sessionId, call.modelId)) {
      return fail(403, 'NOT_YOUR_SESSION', '没有权限');
    }

    let status: number;
    let parsed: unknown;
    try {
      const res = await upstream(ticket, call);
      const text = await res.text();
      status = res.status;
      parsed = text ? JSON.parse(text) : null;
    } catch {
      if (req.endpoint === 'session') book.unclaim(ticket);
      if (req.endpoint === 'close') book.close(ticket, call.sessionId, now());
      return fail(502, 'ENGINE_UNAVAILABLE', '换装服务暂时不可用');
    }
    const ok = status >= 200 && status < 300 && !(isObject(parsed) && parsed.success === false);

    if (req.endpoint === 'session') {
      const id = ok ? sessionIdOf(parsed) : null;
      if (id) book.bind(ticket, id, modelIdOf(parsed), now());
      else book.unclaim(ticket);
    } else if (req.endpoint === 'close') {
      book.close(ticket, call.sessionId, now());
    } else if (req.endpoint === 'heartbeat' && ok && book.heartbeat(ticket, call.sessionId, now()).exhausted) {
      // Out of time: end the paid session here instead of trusting the client to close it.
      await upstream(ticket, { method: 'DELETE', path: `/session/${encodeURIComponent(call.sessionId)}`, body: undefined }).catch(() => undefined);
      book.close(ticket, call.sessionId, now());
      return fail(402, 'TIME_EXHAUSTED', '时长用完了');
    }
    return { status, body: parsed ?? { success: ok, code: status } };
  };
}
