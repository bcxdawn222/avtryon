import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { sha256Hex } from '../src/character.ts';
import { createCleanups, createForwarder, XMAX_SESSION_NOT_FOUND_CODE, type ProxyRequest, type SessionBook } from '../src/proxy.ts';
import { newTicketId, sealTicket, type Ticket } from '../src/ticket.ts';

const SECRET = 's'.repeat(32);
const GARMENT = 'https://cdn.example/g1.jpg';
const config = loadConfig({ TICKET_SECRET: SECRET, XMAX_API_BASE: 'https://up.example/v1', GARMENTS: `外套|${GARMENT}` });
const NOW = 1_000_000;

function memoryBook(exhaustAfter = Infinity) {
  const sessions = new Map<string, { id: string | null; model?: string | null; beats: number; closedAt?: number; revoked?: boolean }>();
  const book: SessionBook = {
    authorize: () => 'ok',
    claim: (t) => (sessions.has(t.id) ? false : (sessions.set(t.id, { id: null, beats: 0 }), true)),
    stopped: () => {},
    pending: () => false,
    firstGrace: () => 2,
    unclaim: (t) => void sessions.delete(t.id),
    bind: (t, id, model) => {
      const s = sessions.get(t.id);
      if (!s || s.closedAt !== undefined || s.revoked) return false;
      Object.assign(s, { id, model });
      return true;
    },
    owns: (t, id, model) => {
      const s = sessions.get(t.id);
      return Boolean(s && !s.revoked && s.closedAt === undefined && s.id === id && (model === undefined || s.model === model));
    },
    revoked: (t, id, model) => {
      const s = sessions.get(t.id);
      return Boolean(s && s.revoked && s.id === id && (model === undefined || s.model === model));
    },
    heartbeat: (t) => ({ exhausted: ++sessions.get(t.id)!.beats > exhaustAfter }),
    close: (t, _id, now) => {
      const s = sessions.get(t.id);
      if (s && s.closedAt === undefined) s.closedAt = now;
    },
  };
  return { book, sessions };
}

type Seen = { url: string; method: string; headers: Record<string, string>; body: unknown };

function upstream(reply: (call: Seen) => { status: number; body: unknown } | Error | Response = () => ({ status: 200, body: { success: true, data: { sessionUid: 'sess-1', modelUid: 'model-1' } } })) {
  const calls: Seen[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const call = { url, method: init.method!, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(init.body as string) : undefined };
    calls.push(call);
    const r = reply(call);
    if (r instanceof Error) throw r;
    if (r instanceof Response) return r;
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function setup(options: {
  exhaustAfter?: number;
  reply?: Parameters<typeof upstream>[0];
  expiresAt?: number;
  refHash?: string;
  accountId?: number;
  garmentAllowed?: (accountId: number, url: string) => boolean;
  sleep?: (ms: number) => Promise<void>;
  warn?: (msg: string) => void;
} = {}) {
  const { book, sessions } = memoryBook(options.exhaustAfter);
  const up = upstream(options.reply);
  let now = NOW;
  const forward = createForwarder({
    config,
    book,
    fetchImpl: up.fetchImpl,
    now: () => now,
    garmentAllowed: options.garmentAllowed ?? ((_accountId, url) => url === GARMENT),
    sleep: options.sleep,
    warn: options.warn,
  });
  const ticket: Ticket = {
    key: 'tk-raw-temporary', accountId: options.accountId ?? 1, expiresAt: options.expiresAt ?? NOW + 60_000, model: 'x2.1', id: newTicketId(),
    scope: options.refHash ? 'character' : 'tryon', refHash: options.refHash ?? null,
  };
  const token = sealTicket(SECRET, ticket);
  const send = (req: Omit<ProxyRequest, 'token'>, t: unknown = token) => forward({ ...req, token: t });
  return { send, idle: forward.idle, calls: up.calls, sessions, ticket, setNow: (t: number) => (now = t) };
}

const openSession = { endpoint: 'session', body: { model: 'x2.1' } } as const;

test('session goes upstream with the sealed temporary key, never the ticket', async () => {
  const { send, calls } = setup();
  const res = await send(openSession);
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, 'https://up.example/v1/session');
  assert.equal(calls[0]!.headers['X-Api-Key'], 'tk-raw-temporary');
  assert.equal(calls[0]!.headers['X-SDK-Version'], '1.1.4');
  assert.ok(!JSON.stringify(res.body).includes('tk-raw-temporary'));
});

test('one ticket opens one session', async () => {
  const { send, calls } = setup();
  await send(openSession);
  assert.equal((await send(openSession)).status, 409);
  assert.equal(calls.length, 1);
});

test('an explicit upstream rejection gives the slot back', async () => {
  let down = true;
  const { send } = setup({ reply: () => (down ? { status: 400, body: { success: false } } : { status: 200, body: { data: { sessionUid: 'sess-2' } } }) });
  assert.equal((await send(openSession)).status, 400);
  down = false;
  assert.equal((await send(openSession)).status, 200);
});

test('forged, expired, wrong model or extra fields never reach upstream', async () => {
  const { send, calls, setNow } = setup();
  assert.equal((await send(openSession, 'av1.forged')).status, 401);
  assert.equal((await send({ endpoint: 'session', body: { model: 'x9' } })).status, 400);
  assert.equal((await send({ endpoint: 'session', body: { model: 'x2.1', extra: 1 } })).status, 400);
  setNow(NOW + 60_001);
  assert.equal((await send(openSession)).status, 401);
  assert.equal(calls.length, 0);
});

test('heartbeat, relay and close only for the session this ticket opened', async () => {
  const { send, calls } = setup();
  await send(openSession);
  assert.equal((await send({ endpoint: 'heartbeat', sessionId: 'someone-else', body: undefined })).status, 403);
  assert.equal((await send({ endpoint: 'heartbeat', sessionId: 'sess-1', body: { firstHeartbeatGraceSeconds: 30 } })).status, 200);
  assert.equal(calls.at(-1)!.method, 'PUT');
  assert.equal(calls.at(-1)!.url, 'https://up.example/v1/session/sess-1/heartbeat');
  assert.equal((await send({ endpoint: 'heartbeat', sessionId: 'sess-1', body: { firstHeartbeatGraceSeconds: 601 } })).status, 400);
});

test('relay only tries on listed garments, on the model instance Xmax gave this session', async () => {
  const { send, calls } = setup();
  await send(openSession);
  const relay = (ref: string, modelId = 'model-1') =>
    send({ endpoint: 'relay', body: { sessionId: 'sess-1', modelId, data: { params: { ref_image_path: ref } } } });
  assert.equal((await relay('https://evil.example/x.jpg')).status, 400);
  assert.equal((await relay(GARMENT)).status, 200);
  assert.equal(calls.at(-1)!.url, 'https://up.example/v1/client-event/relay');
  assert.equal((await relay(GARMENT, 'x2.1')).status, 400, 'the model name is not an instance id');
  assert.equal((await relay(GARMENT, 'model-2')).status, 403);
  assert.equal(calls.length, 2);
});

test('a character ticket relays only its own picture, not a garment or another picture', async () => {
  const PICTURE = 'https://b.cos.ap-shanghai.myqcloud.com/u/mine.png';
  const { send, calls } = setup({ refHash: sha256Hex(PICTURE) });
  await send(openSession);
  const relay = (ref: string) => send({ endpoint: 'relay', body: { sessionId: 'sess-1', modelId: 'model-1', data: { params: { ref_image_path: ref } } } });
  assert.equal((await relay(PICTURE)).status, 200);
  assert.equal((await relay(GARMENT)).status, 400);
  assert.equal((await relay('https://b.cos.ap-shanghai.myqcloud.com/u/other.png')).status, 400);
  assert.equal(calls.length, 2);
});

test('a try-on ticket cannot relay a character picture', async () => {
  const { send } = setup();
  await send(openSession);
  const res = await send({ endpoint: 'relay', body: { sessionId: 'sess-1', modelId: 'model-1', data: { params: { ref_image_path: 'https://b.cos.ap-shanghai.myqcloud.com/u/mine.png' } } } });
  assert.equal(res.status, 400);
});

test('a try-on ticket relays garments approved by garmentAllowed for its own account only', async () => {
  const OWN = 'https://b.cos.ap-shanghai.myqcloud.com/u/own-garment.jpg';
  const OTHER = 'https://b.cos.ap-shanghai.myqcloud.com/u/other-garment.jpg';
  const checked: Array<[number, string]> = [];
  const garmentAllowed = (accountId: number, url: string) => {
    checked.push([accountId, url]);
    return url === GARMENT || (accountId === 42 && url === OWN);
  };
  const { send, calls } = setup({ accountId: 42, garmentAllowed });
  await send(openSession);
  const relay = (ref: string) => send({ endpoint: 'relay', body: { sessionId: 'sess-1', modelId: 'model-1', data: { params: { ref_image_path: ref } } } });
  assert.equal((await relay(OWN)).status, 200);
  assert.equal((await relay(OTHER)).status, 400);
  assert.equal((await relay(GARMENT)).status, 200);
  assert.deepEqual(checked, [[42, OWN], [42, OTHER], [42, GARMENT]]);
  assert.equal(calls.length, 3);

  const wrongAccount = setup({ accountId: 7, garmentAllowed });
  await wrongAccount.send(openSession);
  const denied = await wrongAccount.send({ endpoint: 'relay', body: { sessionId: 'sess-1', modelId: 'model-1', data: { params: { ref_image_path: OWN } } } });
  assert.equal(denied.status, 400);

  const charCtx = setup({ accountId: 42, refHash: sha256Hex('https://b.cos.ap-shanghai.myqcloud.com/u/char.png'), garmentAllowed: () => true });
  await charCtx.send(openSession);
  const charRelay = await charCtx.send({ endpoint: 'relay', body: { sessionId: 'sess-1', modelId: 'model-1', data: { params: { ref_image_path: OWN } } } });
  assert.equal(charRelay.status, 400);
});

test('close is recorded even when upstream fails, and works in the grace after expiry', async () => {
  const { send, sessions, ticket, setNow } = setup({ expiresAt: NOW + 1000 });
  await send(openSession);
  setNow(NOW + 30_000);
  assert.equal((await send({ endpoint: 'close', sessionId: 'sess-1', body: undefined })).status, 200);
  assert.equal(sessions.get(ticket.id)!.closedAt, NOW + 30_000);
});

test('out of time: 402, and the proxy closes the paid session itself', async () => {
  const { send, calls, sessions, ticket } = setup({ exhaustAfter: 1 });
  await send(openSession);
  assert.equal((await send({ endpoint: 'heartbeat', sessionId: 'sess-1', body: undefined })).status, 200);
  assert.equal((await send({ endpoint: 'heartbeat', sessionId: 'sess-1', body: undefined })).status, 402);
  assert.deepEqual(calls.at(-1)!.method + ' ' + calls.at(-1)!.url, 'DELETE https://up.example/v1/session/sess-1');
  assert.equal(typeof sessions.get(ticket.id)!.closedAt, 'number');
});

test('config refuses keys above the plan cap', () => {
  assert.throws(() => loadConfig({ TICKET_SECRET: SECRET, XMAX_KEY_EXPIRE_SECONDS: '901' }), /above 900/);
  assert.throws(() => loadConfig({ TICKET_SECRET: SECRET, XMAX_KEY_POINTS_LIMIT: '601' }), /above 600/);
  assert.throws(() => loadConfig({ TICKET_SECRET: 'short' }), /TICKET_SECRET/);
});

test('revoked cleanup: 200/404/46012 cleaned immediately; 503->204 retries autonomously; 3 failures warn without key; non-owner sends 0 calls', async () => {
  const sleeps: number[] = [];
  const warns: string[] = [];
  const instantSleep = async (ms: number) => void sleeps.push(ms);

  // 1) Non-owner sends 0 calls; owner 200 success marks cleaned and stops further DELETEs
  const s200 = setup({
    sleep: instantSleep,
    warn: (m) => warns.push(m),
    reply: (c) => (c.method === 'DELETE'
      ? { status: 200, body: { success: true } }
      : { status: 200, body: { success: true, data: { sessionUid: 'sess-1', modelUid: 'model-1' } } }),
  });
  await s200.send(openSession);
  s200.sessions.get(s200.ticket.id)!.revoked = true;
  const otherToken = sealTicket(SECRET, { ...s200.ticket, id: newTicketId(), accountId: 99 });
  assert.equal((await s200.send({ endpoint: 'heartbeat', sessionId: 'sess-1', body: undefined }, otherToken)).status, 403);
  assert.equal(s200.calls.filter((c) => c.method === 'DELETE').length, 0);
  assert.equal((await s200.send({ endpoint: 'heartbeat', sessionId: 'sess-1', body: undefined })).status, 403);
  assert.equal((await s200.send({ endpoint: 'relay', body: { sessionId: 'sess-1', modelId: 'model-1', data: { event: 'ping' } } })).status, 403);
  await s200.idle();
  assert.equal(s200.calls.filter((c) => c.method === 'DELETE').length, 1);
  assert.deepEqual(sleeps, []);
  assert.equal(warns.length, 0);

  // 2) 404 and HTTP 200 { success: false, code: 46012 } both count as cleaned with zero retries
  for (const [sid, deleteReply] of [
    ['sess-404', { status: 404, body: {} }],
    ['sess-46012', { status: 200, body: { success: false, data: null, code: XMAX_SESSION_NOT_FOUND_CODE, message: 'session not found' } }],
  ] as const) {
    const sx = setup({
      sleep: instantSleep,
      warn: (m) => warns.push(m),
      reply: (c) => (c.method === 'DELETE' ? deleteReply : { status: 200, body: { success: true, data: { sessionUid: sid, modelUid: 'model-1' } } }),
    });
    await sx.send(openSession);
    sx.sessions.get(sx.ticket.id)!.revoked = true;
    assert.equal((await sx.send({ endpoint: 'heartbeat', sessionId: sid, body: undefined })).status, 403);
    assert.equal((await sx.send({ endpoint: 'heartbeat', sessionId: sid, body: undefined })).status, 403);
    await sx.idle();
    assert.equal(sx.calls.filter((c) => c.method === 'DELETE').length, 1);
  }
  assert.deepEqual(sleeps, []);
  assert.equal(warns.length, 0);

  // 3) First DELETE 503 then 204 with NO further client requests: task retries autonomously after 1s and stops
  let retryCount = 0;
  const sRetry = setup({
    sleep: instantSleep,
    warn: (m) => warns.push(m),
    reply: (c) => {
      if (c.method !== 'DELETE') return { status: 200, body: { success: true, data: { sessionUid: 'sess-retry', modelUid: 'model-1' } } };
      retryCount += 1;
      return retryCount === 1 ? { status: 503, body: {} } : { status: 204, body: undefined };
    },
  });
  await sRetry.send(openSession);
  sRetry.sessions.get(sRetry.ticket.id)!.revoked = true;
  assert.equal((await sRetry.send({ endpoint: 'heartbeat', sessionId: 'sess-retry', body: undefined })).status, 403);
  await sRetry.idle();
  assert.equal(sRetry.calls.filter((c) => c.method === 'DELETE').length, 2);
  assert.deepEqual(sleeps.splice(0), [1000]);
  assert.equal(warns.length, 0);

  // 4) HTTP 200 with { success: false, code: <other> } fails and retries; 3 failures log 1 warning without key
  let failAttempt = 0;
  const sFail = setup({
    sleep: instantSleep,
    warn: (m) => warns.push(m),
    reply: (c) => {
      if (c.method !== 'DELETE') return { status: 200, body: { success: true, data: { sessionUid: 'sess-fail', modelUid: 'model-1' } } };
      failAttempt += 1;
      if (failAttempt === 1) return { status: 200, body: { success: false, code: 40029, message: 'rate limit' } };
      if (failAttempt === 2) return new Error('timeout');
      return { status: 503, body: {} };
    },
  });
  await sFail.send(openSession);
  sFail.sessions.get(sFail.ticket.id)!.revoked = true;
  assert.equal((await sFail.send({ endpoint: 'heartbeat', sessionId: 'sess-fail', body: undefined })).status, 403);
  await sFail.idle();
  assert.equal(sFail.calls.filter((c) => c.method === 'DELETE').length, 3);
  assert.deepEqual(sleeps.splice(0), [1000, 3000]);
  assert.equal(warns.length, 1);
  assert.ok(warns[0]!.includes('sess-fail') && !warns[0]!.includes(sFail.ticket.key));
  // Later heartbeat sends no more DELETEs
  assert.equal((await sFail.send({ endpoint: 'heartbeat', sessionId: 'sess-fail', body: undefined })).status, 403);
  assert.equal(sFail.calls.filter((c) => c.method === 'DELETE').length, 3);
});

test('concurrent revoked heartbeats share a single cleanup task', async () => {
  const { book, sessions } = memoryBook();
  const calls: string[] = [];
  let releaseDelete!: () => void;
  const deleteGate = new Promise<void>((r) => (releaseDelete = r));
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    if (init.method === 'DELETE') {
      await deleteGate;
      return Response.json({ success: true });
    }
    return new Response(JSON.stringify({ success: true, data: { sessionUid: 'sess-c', modelUid: 'model-c' } }), { status: 200 });
  }) as typeof fetch;
  const forward = createForwarder({ config, book, fetchImpl, now: () => NOW, garmentAllowed: () => false, sleep: async () => undefined });
  const ticket: Ticket = { key: 'tk-raw', accountId: 1, expiresAt: NOW + 60_000, model: 'x2.1', id: newTicketId(), scope: 'tryon', refHash: null };
  const token = sealTicket(SECRET, ticket);
  await forward({ endpoint: 'session', token, body: { model: 'x2.1' } });
  sessions.get(ticket.id)!.revoked = true;

  const p1 = forward({ endpoint: 'heartbeat', token, sessionId: 'sess-c', body: undefined });
  const p2 = forward({ endpoint: 'heartbeat', token, sessionId: 'sess-c', body: undefined });
  const p3 = forward({ endpoint: 'relay', token, body: { sessionId: 'sess-c', modelId: 'model-c', data: { event: 'ping' } } });
  releaseDelete();
  const results = await Promise.all([p1, p2, p3]);
  await forward.idle();
  assert.deepEqual(results.map((r) => r.status), [403, 403, 403]);
  assert.equal(calls.filter((c) => c.startsWith('DELETE ')).length, 1);
});

test('a 404 whose body breaks off counts as cleaned: one DELETE, no retry, no warning', async () => {
  const sleeps: number[] = [];
  const warns: string[] = [];
  const broken = () => new Response(new ReadableStream({ start(c) { c.error(new Error('connection reset')); } }), { status: 404 });
  const s = setup({
    sleep: async (ms) => void sleeps.push(ms),
    warn: (m) => warns.push(m),
    reply: (c) => (c.method === 'DELETE' ? broken() : { status: 200, body: { success: true, data: { sessionUid: 'sess-1', modelUid: 'model-1' } } }),
  });
  await s.send(openSession);
  s.sessions.get(s.ticket.id)!.revoked = true;
  assert.equal((await s.send({ endpoint: 'heartbeat', sessionId: 'sess-1', body: undefined })).status, 403);
  await s.idle();
  assert.equal(s.calls.filter((c) => c.method === 'DELETE').length, 1);
  assert.deepEqual(sleeps, []);
  assert.deepEqual(warns, []);
});

test('at capacity the cleanup registry evicts finished tasks and never a running one', async () => {
  const cleanups = createCleanups({ sleep: async () => undefined, max: 2 });
  let release!: (ok: boolean) => void;
  let tries = 0;
  const slow = () => { tries += 1; return new Promise<boolean>((r) => (release = r)); };
  const running = cleanups.start('a', slow);
  for (let i = 0; i < 5; i += 1) await cleanups.start(`done-${i}`, async () => true).done;
  assert.equal(cleanups.start('a', slow), running, 'the running task is still the one for this session');
  assert.equal(tries, 1);
  assert.ok(cleanups.size <= 2);
  release(true);
  await running.done;
  assert.equal(tries, 1);
});

test('only the fixed SDK preset is accepted by the HTTP relay', async () => {
  const { send, calls } = setup();
  await send(openSession);
  const params = { model: 'default', face_replace: false, size: [720, 1280], min_bitrate: 100, max_bitrate: 3000,
    ref_image_path: GARMENT, mirror: false, prompt: 'coat' };
  const relay = (changes: object) => send({ endpoint: 'relay', body: { sessionId: 'sess-1', modelId: 'model-1',
    data: { event: 'start', xid: 'x', uid: 'task1', user_id: 'test', runtime: { platform: 'web' }, params: { ...params, ...changes } } } });
  assert.equal((await relay({})).status, 200);
  for (const change of [{ model: 'other' }, { size: [1920, 1080] }, { face_replace: true }, { target_size: [720, 1440] }, { tier: 2 }]) {
    assert.equal((await relay(change)).status, 400);
  }
  assert.equal(calls.length, 2);
});

test('first heartbeat allowance never exceeds observed server time; accepted is not a final stop', async () => {
  const { send, calls } = setup({ reply: call => call.method === 'DELETE' ? { status: 202, body: { success: true } }
    : { status: 200, body: { success: true, data: { sessionUid: 'sess-1' } } }, sleep: async () => {} });
  await send(openSession);
  await send({ endpoint: 'heartbeat', sessionId: 'sess-1', body: { firstHeartbeatGraceSeconds: 30 } });
  assert.deepEqual(calls.at(-1)?.body, { firstHeartbeatGraceSeconds: 2 });
  assert.equal((await send({ endpoint: 'close', sessionId: 'sess-1', body: undefined })).status, 502);
});

test('a terminal heartbeat stops local billing even with a successful transport envelope', async () => {
  const { send, sessions, ticket, setNow } = setup({ reply: c => ({ status: 200, body: { success: true,
    data: { sessionUid: 'sess-1', status: c.method === 'PUT' ? 'CLOSED' : 'ACTIVE' } } }) });
  await send(openSession);
  setNow(NOW + 3200);
  const response = await send({ endpoint: 'heartbeat', sessionId: 'sess-1', body: undefined });
  assert.equal(response.status, 409);
  assert.equal(sessions.get(ticket.id)?.closedAt, NOW + 3200);
});

test('an active or mismatched session acknowledgement cannot release the reservation', async () => {
  for (const data of [{ sessionUid: 'sess-1', status: 'ACTIVE' }, { sessionUid: 'other', status: 'CLOSED' }]) {
    const { send, idle } = setup({ reply: c => ({ status: 200, body: { success: true,
      data: c.method === 'DELETE' ? data : { sessionUid: 'sess-1' } } }), sleep: async () => {} });
    await send(openSession);
    assert.equal((await send({ endpoint: 'close', sessionId: 'sess-1', body: undefined })).status, 502);
    await idle();
  }
});

test('after exhausted DELETE retries, disable the temporary key but keep the reservation and redact failures', async () => {
  const { book } = memoryBook();
  let released = false;
  book.stopped = () => { released = true; };
  const warnings: string[] = [];
  const ticket: Ticket = { key: 'tk-mock-only', accountId: 1, expiresAt: NOW + 60000, model: 'x2.1', id: newTicketId(), scope: 'tryon', refHash: null };
  const up = upstream(call => {
    if (call.method === 'POST') return Response.json({ success: true, data: { sessionUid: 'session-1' } });
    if (call.method === 'PUT') return new Error(call.url);
    return new Response(null, { status: 503 });
  });
  const forward = createForwarder({ config: { ...config, xmax: { ...config.xmax, apiKey: 'uk-mock-only' } },
    book, fetchImpl: up.fetchImpl, now: () => NOW, garmentAllowed: () => false, sleep: async () => {}, warn: m => warnings.push(m) });
  const token = sealTicket(SECRET, ticket);
  await forward({ ...openSession, token });
  const result = await forward({ endpoint: 'close', sessionId: 'session-1', token, body: undefined });
  await forward.idle();
  assert.equal(result.status, 503);
  assert.deepEqual(up.calls.map(c => c.method), ['POST', 'DELETE', 'DELETE', 'DELETE', 'DELETE', 'PUT']);
  assert.equal(released, false);
  assert.ok(warnings.length > 0);
  assert.doesNotMatch(JSON.stringify([warnings, result]), /tk-mock|uk-mock|temporary-api-key/);
});

test('an interrupted or mismatched heartbeat stops only the current session', async () => {
  for (const beat of [new Error('transport interrupted'), Response.json({ success: true, data: { sessionUid: 'different', status: 'ACTIVE' } })]) {
    const { send, calls, idle } = setup({ reply: c => c.method === 'PUT' ? beat
      : Response.json({ success: true, data: { sessionUid: 'sess-1' } }) });
    await send(openSession);
    const result = await send({ endpoint: 'heartbeat', sessionId: 'sess-1', body: undefined });
    await idle();
    assert.equal(result.status, 502);
    assert.deepEqual(calls.map(c => c.method), ['POST', 'PUT', 'DELETE']);
    assert.equal(calls.at(-1)?.url, 'https://up.example/v1/session/sess-1');
  }
});
