import { sha256Hex } from './character.ts';
import type { Config } from './config.ts';
import { deactivateTemporaryKey } from './xmax.ts';
import { openTicket, type Ticket } from './ticket.ts';

// Same-origin proxy for the four Xmax calls the Web SDK makes (session, heartbeat, close, relay), after shanshang
// apps/server/src/lib/rtProxy.js. The client sends its ticket where the SDK puts the API key; the proxy checks it,
// checks the body, and calls Xmax with the temporary key sealed inside.

export type Endpoint = 'session' | 'heartbeat' | 'close' | 'relay';

export type ProxyRequest = {
  readonly endpoint: Endpoint;
  /** The X-Api-Key header the SDK sends: our ticket. */
  readonly token: unknown;
  readonly login?: string;
  /** Path parameter of heartbeat and close. */
  readonly sessionId?: string;
  readonly body: unknown;
};

export type ProxyResponse = { readonly status: number; readonly body: unknown };

/** Which Xmax session belongs to which ticket, and the time ledger. One ticket opens one session. */
export interface SessionBook {
  authorize(ticket: Ticket, login: string | undefined, now: number): 'ok' | 'denied' | 'expired' | 'empty';
  /** Takes the ticket's single session slot; false when it is taken or being taken. */
  claim(ticket: Ticket, now: number): boolean;
  /** Gives the slot back when creating the session failed. */
  unclaim(ticket: Ticket): void;
  /** Release the reservation only after an upstream stop acknowledgement. */
  stopped(ticket: Ticket, sessionId: string): void;
  pending(ticket: Ticket, sessionId: string): boolean;
  firstGrace(ticket: Ticket, now: number): number;
  /** The session Xmax opened for this ticket, and its model instance. Returns false if the slot is no longer claimed. */
  bind(ticket: Ticket, sessionId: string, modelId: string | null, now: number): boolean;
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
  /** Backoff sleep for background cleanup retries; injectable so tests never wait. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Receives one warning when all cleanup retries fail; must never be given keys. */
  readonly warn?: (message: string) => void;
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
export const CLEANUP_TIMEOUT_MS = 3_000;
export const CLEANUP_BACKOFF_MS = [1_000, 3_000] as const;
export const MAX_CLEANUP_TRIES = CLEANUP_BACKOFF_MS.length + 1;
/** Live Xmax (2026-12-17) answers DELETE /session/<missing> with HTTP 200 and { success: false, code: 46012 }. */
export const XMAX_SESSION_NOT_FOUND_CODE = 46012;
const MAX_CLEANUP_ENTRIES = 1000;

export type CleanupTask = { readonly firstAttempt: Promise<void>; readonly done: Promise<void> };

/**
 * One self-retrying upstream cleanup per Xmax session id. Finished tasks stay, so a cleaned session is never deleted
 * again. At `max` entries the oldest finished ones go; a task still running is never evicted (it ends within about
 * 3 x 3 s + 4 s plus at most 3 s to deactivate the key), so a session never gets a second task and never more than MAX_CLEANUP_TRIES attempts.
 */
export function createCleanups(deps: { readonly sleep: (ms: number) => Promise<void>; readonly warn?: (message: string) => void; readonly max?: number }) {
  const max = deps.max ?? MAX_CLEANUP_ENTRIES;
  const entries = new Map<string, { task?: CleanupTask; settled: boolean }>();
  function evictSettled(): void {
    for (const [id, entry] of entries) {
      if (entries.size < max) return;
      if (entry.settled) entries.delete(id);
    }
  }
  return {
    start(sessionId: string, attempt: () => Promise<boolean>, onExhausted?: () => Promise<boolean>): CleanupTask {
      const existing = entries.get(sessionId)?.task;
      if (existing) return existing;
      if (entries.size >= max) evictSettled();
      const entry: { task?: CleanupTask; settled: boolean } = { settled: false };
      let resolveFirst!: () => void;
      const firstAttempt = new Promise<void>((r) => (resolveFirst = r));
      const done = (async () => {
        try {
          const firstOk = await attempt();
          resolveFirst();
          if (firstOk) return;
          for (const delayMs of CLEANUP_BACKOFF_MS) {
            await deps.sleep(delayMs);
            if (await attempt()) return;
          }
          const disabled = await onExhausted?.();
          const result = disabled === undefined ? '' : disabled ? '; temporary key deactivated' : '; key deactivation not confirmed';
          deps.warn?.(`failed to clean up upstream session ${sessionId} after ${MAX_CLEANUP_TRIES} attempts${result}`);
        } catch {
          // Never allow background cleanup to surface an unhandled rejection.
        } finally {
          resolveFirst();
          entry.settled = true;
        }
      })();
      entry.task = { firstAttempt, done };
      entries.set(sessionId, entry);
      return entry.task;
    },
    async idle(): Promise<void> {
      await Promise.all([...entries.values()].map((e) => e.task?.done));
    },
    get size(): number {
      return entries.size;
    },
  };
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref();
  });

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasOnly = (v: unknown, keys: readonly string[]) => isObject(v) && Object.keys(v).every((k) => keys.includes(k));
const fail = (status: number, code: string, message: string): ProxyResponse => ({ status, body: { success: false, code, message } });

const BAD_REQUEST = fail(400, 'BAD_REQUEST', '参数不正确');

// SDK 1.1.4, fixed x2.1 time tariff. No adaptive quality or paid model extensions.
function standardSize(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 2) return false;
  const [w, h] = value;
  return value.every(n => Number.isInteger(n) && n >= 2 && n % 2 === 0) && Math.max(w, h) <= 1280 && Math.min(w, h) <= 720;
}

function standardEvent(data: Record<string, unknown>): boolean {
  if (!hasOnly(data, ['event', 'xid', 'user_id', 'uid', 'runtime', 'params'])) return false;
  if (![data.xid, data.user_id, data.uid].every(v => v === undefined || typeof v === 'string' || Number.isSafeInteger(v))) return false;
  if (data.runtime !== undefined && (!isObject(data.runtime) || !hasOnly(data.runtime, ['platform', 'os_version', 'sdk_version', 'device_model'])
    || !Object.values(data.runtime).every(v => typeof v === 'string'))) return false;
  const p = data.params;
  if (data.event === 'ping' || data.event === 'heartbeat' || data.event === 'stop') return p === undefined;
  if (!isObject(p) || typeof p.ref_image_path !== 'string') return false;
  if (data.event === undefined) return hasOnly(p, ['ref_image_path']);
  if (data.event !== 'start' && data.event !== 'change_condition') return false;
  return hasOnly(p, ['model', 'face_replace', 'size', 'padding', 'target_size', 'prompt', 'ref_image_path', 'min_bitrate', 'max_bitrate', 'mirror'])
    && p.model === 'default' && p.face_replace === false && standardSize(p.size)
    && (p.target_size === undefined || standardSize(p.target_size)) && (p.padding === undefined || p.padding === 'contain')
    && (p.prompt === undefined || typeof p.prompt === 'string') && (p.mirror === undefined || p.mirror === false)
    && (p.min_bitrate === undefined || p.min_bitrate === 100)
    && (p.max_bitrate === undefined || (typeof p.max_bitrate === 'number' && Number.isInteger(p.max_bitrate) && p.max_bitrate >= 100 && p.max_bitrate <= 10_000));
}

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
      if (!standardEvent(data)) return BAD_REQUEST;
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

function ended(data: Record<string, unknown>): boolean {
  return data.status === 'CLOSED' || data.status === 'TIMEOUT';
}

function confirmedStop(status: number, body: unknown, sessionId: string): boolean {
  if (status === 404 || status === 204) return true;
  if (status !== 200) return false;
  if (!isObject(body)) return false;
  if (body.code === XMAX_SESSION_NOT_FOUND_CODE) return true;
  if (body.success !== true || (body.code !== undefined && body.code !== 200)) return false;
  const data = body.data;
  return data == null || (isObject(data) && (data.sessionUid === undefined || data.sessionUid === sessionId)
    && (data.status === undefined || ended(data)));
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

export function createForwarder({ config, book, fetchImpl, now, garmentAllowed, sleep = defaultSleep, warn }: ForwarderDeps) {
  // One self-retrying cleanup task per Xmax session id.
  const cleanups = createCleanups({ sleep, warn });

  async function upstream(ticket: Ticket, call: Pick<Call, 'method' | 'path' | 'body'>, timeoutMs = UPSTREAM_TIMEOUT_MS): Promise<Response> {
    return fetchImpl(`${config.xmax.apiBase}${call.path}`, {
      method: call.method,
      redirect: 'error',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Api-Key': ticket.key,
        'X-Platform': 'web', 'X-SDK-Version': config.xmax.sdkVersion },
      body: call.body === undefined ? undefined : JSON.stringify(call.body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  async function tryDelete(key: string, sessionId: string): Promise<boolean> {
    try {
      const res = await fetchImpl(`${config.xmax.apiBase}/session/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE',
        redirect: 'error',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Api-Key': key,
          'X-Platform': 'web', 'X-SDK-Version': config.xmax.sdkVersion },
        signal: AbortSignal.timeout(CLEANUP_TIMEOUT_MS),
      });
      // Decide on the status first: a 404 is cleaned even when its body breaks off, and the body is not needed.
      if (res.status === 404 || res.status < 200 || res.status >= 300) {
        await res.body?.cancel().catch(() => undefined);
        return res.status === 404;
      }
      const text = await res.text();
      return confirmedStop(res.status, text.trim() ? JSON.parse(text) : null, sessionId);
    } catch {
      return false;
    }
  }

  async function uncertainStart(ticket: Ticket): Promise<void> {
    book.close(ticket, '', now());
    if (!await deactivateTemporaryKey(config, fetchImpl, ticket.key)) warn?.('temporary key deactivation not confirmed');
  }

  function startCleanup(ticket: Ticket, sessionId: string): CleanupTask {
    return cleanups.start(sessionId, async () => {
      if (!await tryDelete(ticket.key, sessionId)) return false;
      book.stopped(ticket, sessionId);
      return true;
    }, () => deactivateTemporaryKey(config, fetchImpl, ticket.key));
  }

  // Keep the upstream handle only in memory. An abandoned browser must not keep consuming after revocation.
  const live = new Map<string, { ticket: Ticket; login?: string }>();
  const closing = new Set<string>();
  function stopAfterFailedBeat(ticket: Ticket, id: string): void {
    if (closing.has(id) || !book.owns(ticket, id)) return;
    live.delete(id);
    book.close(ticket, id, now());
    startCleanup(ticket, id);
  }

  function enforce(shutdown = false, accountId?: number): Promise<void> | undefined {
    const t = now();
    for (const [id, { ticket, login }] of live) {
      if (accountId !== undefined && ticket.accountId !== accountId) continue;
      if (!shutdown && book.owns(ticket, id) && book.authorize(ticket, login, t) === 'ok') continue;
      live.delete(id);
      book.close(ticket, id, t);
      const task = startCleanup(ticket, id);
      if (accountId !== undefined) return task.firstAttempt;
    }
  }

  async function forward(req: ProxyRequest): Promise<ProxyResponse> {
    if (!config.xmax.apiBase) return fail(503, 'ENGINE_NOT_CONFIGURED', '换装服务还没配置');
    const grace = req.endpoint === 'close' ? END_GRACE_MS : 0;
    const opened = openTicket(config.ticketSecret, req.token, now(), grace);
    if (!opened.ok) return fail(401, 'INVALID_TICKET', '试穿凭证无效或已过期');
    const ticket = opened.ticket;
    if (req.endpoint !== 'close' && (ticket.model !== 'x2.1' || ticket.model !== config.xmax.model)) return BAD_REQUEST;
    const call = plan(req, ticket, garmentAllowed);
    if ('status' in call) return call;
    const access = book.authorize(ticket, req.login, now());
    if (access === 'denied') return fail(403, 'NOT_YOUR_SESSION', '没有权限');
    if (req.endpoint === 'session') {
      if (access === 'expired') return fail(401, 'NOT_SIGNED_IN', '请重新登录');
      if (access === 'empty') return fail(402, 'TIME_EXHAUSTED', '时长用完了');
      if (!book.claim(ticket, now())) return fail(409, 'SESSION_BOUND', '账号已有试穿、关停待确认或凭证已建过会话');
    } else if ((req.endpoint === 'heartbeat' || req.endpoint === 'relay') && book.revoked?.(ticket, call.sessionId, call.modelId)) {
      live.delete(call.sessionId);
      book.close(ticket, call.sessionId, now());
      await startCleanup(ticket, call.sessionId).firstAttempt;
      return fail(403, 'SESSION_REVOKED', '管理员已停止这次实时生成');
    } else if (!book.owns(ticket, call.sessionId, call.modelId) && !(req.endpoint === 'close' && book.pending(ticket, call.sessionId))) {
      return fail(403, 'NOT_YOUR_SESSION', '没有权限');
    }

    if (req.endpoint !== 'close' && access !== 'ok') {
      live.delete(call.sessionId);
      book.close(ticket, call.sessionId, now());
      await startCleanup(ticket, call.sessionId).firstAttempt;
      return access === 'empty' ? fail(402, 'TIME_EXHAUSTED', '时长用完了') : fail(401, 'NOT_SIGNED_IN', '请重新登录');
    }

    if (closing.has(call.sessionId)) return fail(409, 'SESSION_CLOSING', '本次实时生成正在结束');
    const closeAt = now();
    if (req.endpoint === 'close') {
      closing.add(call.sessionId);
      live.delete(call.sessionId);
    }
    let status: number;
    let parsed: unknown;
    try {
      const graceSeconds = req.endpoint === 'heartbeat' && isObject(call.body) ? call.body.firstHeartbeatGraceSeconds : undefined;
      const res = await upstream(ticket, typeof graceSeconds === 'number'
        ? { ...call, body: { firstHeartbeatGraceSeconds: Math.min(20, graceSeconds, book.firstGrace(ticket, now())) } } : call);
      const text = await res.text();
      status = res.status;
      parsed = text ? JSON.parse(text) : null;
      const decoded = JSON.stringify(parsed);
      if (decoded.includes(ticket.key) || (config.xmax.apiKey && decoded.includes(config.xmax.apiKey))) {
        const id = req.endpoint === 'session' && sessionIdOf(parsed);
        if (id) {
          book.close(ticket, id, now());
          startCleanup(ticket, id);
          return fail(502, 'ENGINE_UNAVAILABLE', '换装服务暂时不可用');
        }
        throw new Error('unsafe upstream response');
      }
    } catch {
      // Network failure does not prove that the provider rejected creation.
      if (req.endpoint === 'session') await uncertainStart(ticket);
      if (req.endpoint === 'heartbeat') stopAfterFailedBeat(ticket, call.sessionId);
      if (req.endpoint === 'close') startCleanup(ticket, call.sessionId);
      return fail(502, 'ENGINE_UNAVAILABLE', '换装服务暂时不可用');
    } finally {
      if (req.endpoint === 'close') {
        closing.delete(call.sessionId);
        book.close(ticket, call.sessionId, closeAt);
      }
    }
    const ok = status >= 200 && status < 300 && !(isObject(parsed)
      && (parsed.success === false || (parsed.code !== undefined && parsed.code !== 200)));

    if (closing.has(call.sessionId)) return fail(409, 'SESSION_CLOSING', '本次实时生成正在结束');
    const current = book.authorize(ticket, req.login, now());
    const data = isObject(parsed) && isObject(parsed.data) ? parsed.data : undefined;
    if (req.endpoint === 'heartbeat' && (!ok || !isObject(parsed) || (data?.sessionUid !== undefined && data.sessionUid !== call.sessionId)
      || (data?.status !== undefined && data.status !== 'ACTIVE' && !ended(data)))) {
      stopAfterFailedBeat(ticket, call.sessionId);
      return fail(status >= 400 ? status : 502, 'ENGINE_UNAVAILABLE', '换装服务暂时不可用');
    }
    if (req.endpoint === 'heartbeat' && data && ended(data)) {
      live.delete(call.sessionId);
      book.close(ticket, call.sessionId, now());
      if (data.sessionUid === call.sessionId) book.stopped(ticket, call.sessionId);
      else startCleanup(ticket, call.sessionId);
      return fail(409, 'SESSION_ENDED', '上游已结束实时生成');
    }
    if (req.endpoint === 'session') {
      const id = ok ? sessionIdOf(parsed) : null;
      if (id) {
        if (data && ended(data)) {
          book.close(ticket, id, now());
          book.stopped(ticket, id);
          return fail(409, 'SESSION_ENDED', '上游已结束实时生成');
        }
        if (current !== 'ok' || !book.bind(ticket, id, modelIdOf(parsed), now())) {
          book.close(ticket, id, now());
          await startCleanup(ticket, id).firstAttempt;
          return fail(403, 'SESSION_REVOKED', '管理员已停止这次实时生成');
        }
        live.set(id, { ticket, login: req.login });
      } else {
        const possibleId = sessionIdOf(parsed);
        if (!possibleId && !ok && status < 500 && isObject(parsed) && parsed.success === false) book.unclaim(ticket);
        else if (possibleId) {
          book.close(ticket, possibleId, now());
          startCleanup(ticket, possibleId);
        } else await uncertainStart(ticket);
        if (ok) return fail(502, 'ENGINE_UNAVAILABLE', '换装服务暂时不可用');
      }
    } else if (req.endpoint === 'close') {
      if (!confirmedStop(status, parsed, call.sessionId)) {
        startCleanup(ticket, call.sessionId);
        return fail(status >= 400 ? status : 502, 'STOP_PENDING', '关停待确认，请稍后查看使用记录');
      }
      book.stopped(ticket, call.sessionId);
    } else if (current !== 'ok' || !book.owns(ticket, call.sessionId, call.modelId)) {
      const exhausted = current === 'empty';
      live.delete(call.sessionId);
      book.close(ticket, call.sessionId, now());
      await startCleanup(ticket, call.sessionId).firstAttempt;
      return exhausted ? fail(402, 'TIME_EXHAUSTED', '时长用完了') : fail(403, 'SESSION_REVOKED', '本次实时生成已停止');
    } else if (req.endpoint === 'heartbeat' && ok && book.heartbeat(ticket, call.sessionId, now()).exhausted) {
      // Out of time: end the paid session here instead of trusting the client to close it.
      live.delete(call.sessionId);
      book.close(ticket, call.sessionId, now());
      await startCleanup(ticket, call.sessionId).firstAttempt;
      return fail(402, 'TIME_EXHAUSTED', '时长用完了');
    }
    if (!ok) return fail(status >= 400 ? status : 502, 'ENGINE_UNAVAILABLE', '换装服务暂时不可用');
    return { status, body: parsed ?? { success: ok, code: status } };
  }

  return Object.assign(forward, {
    enforce,
    idle: () => cleanups.idle(),
  });
}
