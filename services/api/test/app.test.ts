import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createAccount } from '../src/accounts.ts';
import { buildApp } from '../src/app.ts';
import { STALE_MS } from '../src/book.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';

const PERMANENT = 'uk-permanent-test-key';
const TEMPORARY = 'tk-temporary-test-key';
const TEST_TICKET_KEY = 's'.repeat(32);
const UPSTREAM = 'https://up.example/v1';
const config = loadConfig({
  TICKET_SECRET: TEST_TICKET_KEY, XMAX_API_KEY: PERMANENT, XMAX_API_BASE: 'https://up.example/v1',
  ALLOWED_ORIGINS: 'https://app.avtryon', GARMENTS: '外套|https://cdn.example/g1.jpg',
});

// Fastify warns (level 40) on mistakes a client never sees, such as sending a reply twice; any warning fails the test.
const warnings: string[] = [];
const warnLog = { level: 'warn', stream: { write: (line: string) => void warnings.push(line) } };
afterEach(() => assert.deepEqual(warnings.splice(0), []));

function setup(balanceMs = 3_600_000) {
  const db = openDb(':memory:');
  let now = 1_800_000_000_000;
  let sessions = 0;
  const calls: { method: string; url: string; key: string }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    calls.push({ method: init.method!, url, key: headers['X-Api-Key']! });
    const body = url.endsWith('/temporary-api-key')
      ? { data: { temporaryApiKey: TEMPORARY, expireTimestamp: Math.floor(now / 1000) + 900 } }
      : url.endsWith('/session') ? { success: true, data: { sessionUid: `sess-${++sessions}`, modelUid: `model-${sessions}` } } : { success: true };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  const app = buildApp({ config, db, fetchImpl, now: () => now, logger: warnLog });
  const account = createAccount(db, 'owner', balanceMs, now);
  const balance = () => (db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(account.id) as { balance_ms: number }).balance_ms;
  return { app, db, calls, account, balance, tick: (ms: number) => (now += ms) };
}

async function signIn(app: ReturnType<typeof buildApp>, code: string) {
  const res = await app.inject({ method: 'POST', url: '/api/login', payload: { code } });
  return `Bearer ${res.json().token}`;
}

async function ticketFor(app: ReturnType<typeof buildApp>, auth: string) {
  const res = await app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: auth } });
  return { res, ticket: res.statusCode === 200 ? (res.json().ticket as string) : '' };
}

const rt = (app: ReturnType<typeof buildApp>, ticket: string, method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, headers: { 'x-api-key': ticket, 'content-type': 'application/json' }, payload: payload ? JSON.stringify(payload) : '' });

test('CORS: listed page gets the preflight with private network access; anyone else is refused', async () => {
  const { app } = setup();
  const ok = await app.inject({ method: 'OPTIONS', url: '/api/ticket', headers: { origin: 'https://app.avtryon', 'access-control-request-private-network': 'true' } });
  assert.equal(ok.statusCode, 204);
  assert.equal(ok.headers['access-control-allow-origin'], 'https://app.avtryon');
  assert.equal(ok.headers['access-control-allow-private-network'], 'true');
  const evil = await app.inject({ method: 'OPTIONS', url: '/api/ticket', headers: { origin: 'https://evil.example' } });
  assert.equal(evil.statusCode, 403);
  assert.equal(evil.headers['access-control-allow-origin'], undefined);
});

test('invite code signs in; a wrong code does not', async () => {
  const { app, account } = setup();
  assert.equal((await app.inject({ method: 'POST', url: '/api/login', payload: { code: 'wrong-code-123' } })).statusCode, 401);
  const auth = await signIn(app, account.inviteCode);
  const me = await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: auth } });
  assert.deepEqual(me.json(), { name: 'owner', balanceMs: 3_600_000 });
  assert.equal((await app.inject({ method: 'GET', url: '/api/me' })).statusCode, 401);
});

test('a ticket hides both keys; the permanent key is only used for the temporary key', async () => {
  const { app, account, calls } = setup();
  const auth = await signIn(app, account.inviteCode);
  const { res, ticket } = await ticketFor(app, auth);
  assert.equal(res.statusCode, 200);
  assert.ok(ticket.startsWith('av1.'));
  assert.ok(!res.body.includes(PERMANENT) && !res.body.includes(TEMPORARY) && !res.body.includes('uk-'));
  await rt(app, ticket, 'POST', '/api/rt/session', { model: 'x2.1' });
  assert.deepEqual(calls.map((c) => `${c.method} ${c.url.slice(UPSTREAM.length)} ${c.key}`), [
    `POST /temporary-api-key ${PERMANENT}`,
    `POST /session ${TEMPORARY}`,
  ]);
});

test('heartbeats and close charge exactly the session time', async () => {
  const { app, account, balance, tick } = setup();
  const { ticket } = await ticketFor(app, await signIn(app, account.inviteCode));
  assert.equal((await rt(app, ticket, 'POST', '/api/rt/session', { model: 'x2.1' })).statusCode, 200);
  tick(30_000);
  assert.equal((await rt(app, ticket, 'PUT', '/api/rt/session/sess-1/heartbeat')).statusCode, 200);
  tick(12_500);
  assert.equal((await rt(app, ticket, 'DELETE', '/api/rt/session/sess-1')).statusCode, 200);
  assert.equal(balance(), 3_600_000 - 42_500);
  assert.equal((await rt(app, ticket, 'POST', '/api/rt/session', { model: 'x2.1' })).statusCode, 409, 'a ticket never opens a second session');
});

test('one live session per account: paid sessions never overlap', async () => {
  const { app, account } = setup();
  const auth = await signIn(app, account.inviteCode);
  const first = (await ticketFor(app, auth)).ticket;
  const second = (await ticketFor(app, auth)).ticket;
  assert.equal((await rt(app, first, 'POST', '/api/rt/session', { model: 'x2.1' })).statusCode, 200);
  assert.equal((await rt(app, second, 'POST', '/api/rt/session', { model: 'x2.1' })).statusCode, 409);
  await rt(app, first, 'DELETE', '/api/rt/session/sess-1');
  assert.equal((await rt(app, second, 'POST', '/api/rt/session', { model: 'x2.1' })).statusCode, 200);
});

test('relay passes on the model instance Xmax gave the session, not on the model name', async () => {
  const { app, account } = setup();
  const { ticket } = await ticketFor(app, await signIn(app, account.inviteCode));
  await rt(app, ticket, 'POST', '/api/rt/session', { model: 'x2.1' });
  const relay = (modelId: string) => rt(app, ticket, 'POST', '/api/rt/client-event/relay', { sessionId: 'sess-1', modelId, data: { event: 'ping' } });
  assert.equal((await relay('model-1')).statusCode, 200);
  assert.equal((await relay('x2.1')).statusCode, 400);
  assert.equal((await relay('model-2')).statusCode, 403);
});

test('a killed window costs only up to its last heartbeat', async () => {
  const { app, account, balance, tick } = setup();
  const auth = await signIn(app, account.inviteCode);
  const { ticket } = await ticketFor(app, auth);
  await rt(app, ticket, 'POST', '/api/rt/session', { model: 'x2.1' });
  tick(20_000);
  await rt(app, ticket, 'PUT', '/api/rt/session/sess-1/heartbeat');
  tick(STALE_MS + 1);
  const next = (await ticketFor(app, auth)).ticket;
  assert.equal((await rt(app, next, 'POST', '/api/rt/session', { model: 'x2.1' })).statusCode, 200, 'the stale session no longer blocks');
  assert.equal(balance(), 3_600_000 - 20_000);
  assert.equal((await rt(app, ticket, 'PUT', '/api/rt/session/sess-1/heartbeat')).statusCode, 403, 'the stale session is over');
});

test('out of time: no ticket, and a running session ends at the heartbeat that empties it', async () => {
  const { app, account, calls, tick } = setup(10_000);
  const auth = await signIn(app, account.inviteCode);
  const { ticket } = await ticketFor(app, auth);
  await rt(app, ticket, 'POST', '/api/rt/session', { model: 'x2.1' });
  tick(15_000);
  assert.equal((await rt(app, ticket, 'PUT', '/api/rt/session/sess-1/heartbeat')).statusCode, 402);
  assert.equal(`${calls.at(-1)!.method} ${calls.at(-1)!.url.slice(UPSTREAM.length)}`, 'DELETE /session/sess-1');
  assert.equal((await ticketFor(app, auth)).res.statusCode, 402);
});

test('behind a trusted proxy, login limits count each forwarded client; untrusted headers are ignored', async () => {
  const tries = async (trustProxy: string) => {
    const app = buildApp({
      config: loadConfig({ TICKET_SECRET: TEST_TICKET_KEY, XMAX_API_BASE: UPSTREAM, TRUST_PROXY: trustProxy }),
      db: openDb(':memory:'), fetchImpl: (async () => new Response('{}')) as typeof fetch, now: () => 1_800_000_000_000, logger: warnLog,
    });
    const login = (client: string) =>
      app.inject({ method: 'POST', url: '/api/login', headers: { 'x-forwarded-for': client }, payload: { code: 'wrong-code-1' } });
    for (let i = 0; i < 10; i += 1) await login('203.0.113.1');
    return [(await login('203.0.113.1')).statusCode, (await login('203.0.113.2')).statusCode];
  };
  assert.deepEqual(await tries('127.0.0.1'), [429, 401], 'another client still gets to try');
  assert.deepEqual(await tries(''), [429, 429], 'without a trusted proxy the header changes nothing');
});

test('tickets are rate limited per account', async () => {
  const { app, account } = setup();
  const auth = await signIn(app, account.inviteCode);
  const codes = [];
  for (let i = 0; i < 7; i += 1) codes.push((await ticketFor(app, auth)).res.statusCode);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 200, 429]);
});

test('garments only for a signed-in account', async () => {
  const { app, account } = setup();
  assert.equal((await app.inject({ method: 'GET', url: '/api/garments' })).statusCode, 401);
  const res = await app.inject({ method: 'GET', url: '/api/garments', headers: { authorization: await signIn(app, account.inviteCode) } });
  assert.deepEqual(res.json(), [{ id: 'c1', name: '外套', url: 'https://cdn.example/g1.jpg', kind: 'top' }]);
});

test('GARMENTS must be name|https-url', () => {
  const base = { TICKET_SECRET: TEST_TICKET_KEY };
  assert.throws(() => loadConfig({ ...base, GARMENTS: 'https://cdn.example/a.jpg' }), /GARMENTS item 1/);
  assert.throws(() => loadConfig({ ...base, GARMENTS: '外套|http://cdn.example/a.jpg' }), /GARMENTS item 1/);
  assert.equal(loadConfig({ ...base, GARMENTS: '甲|https://a.example/1.jpg,乙|https://a.example/2.jpg' }).garments[1]?.id, 'g2');
});
