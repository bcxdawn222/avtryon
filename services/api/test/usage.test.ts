import { inviteLogin, puzzle } from './login-fixture.ts';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createAccount } from '../src/accounts.ts';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { MAX_USAGE_SESSIONS } from '../src/usage.ts';

const config = loadConfig({
  TICKET_SECRET: 's'.repeat(32),
  XMAX_API_KEY: 'uk-permanent-test-key',
  XMAX_API_BASE: 'https://up.example/v1',
  ALLOWED_ORIGINS: 'https://app.avtryon',
});

const warnings: string[] = [];
const warnLog = { level: 'warn', stream: { write: (line: string) => void warnings.push(line) } };
afterEach(() => assert.deepEqual(warnings.splice(0), []));

function setup() {
  const db = openDb(':memory:');
  let now = 1_800_000_000_000;
  let sessions = 0;
  const fetchImpl = (async (url: string) => {
    const body = url.endsWith('/temporary-api-key')
      ? { success: true, code: 200, data: { status: 'active', pointsLimit: 600, remainingPoints: 600, temporaryApiKey: 'tk-temp', expireTimestamp: Math.floor(now / 1000) + 900 } }
      : url.endsWith('/session')
        ? { success: true, data: { sessionUid: `sess-${++sessions}`, modelUid: `model-${sessions}` } }
        : { success: true };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  const app = buildApp({ puzzle, config, db, fetchImpl, now: () => now, logger: warnLog });
  return { app, db, now: () => now, tick: (ms: number) => (now += ms) };
}

async function signIn(app: ReturnType<typeof buildApp>, code: string) {
  const res = await inviteLogin(app, code);
  return `Bearer ${res.json().token}`;
}

const rt = (app: ReturnType<typeof buildApp>, ticket: string, method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, headers: { 'x-api-key': ticket, 'content-type': 'application/json' }, payload: payload ? JSON.stringify(payload) : '' });

test('GET /api/me/usage requires sign-in', async () => {
  const { app } = setup();
  assert.equal((await app.inject({ method: 'GET', url: '/api/me/usage' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/api/me/usage', headers: { authorization: 'Bearer invalid-token-1234567890' } })).statusCode, 401);
});

test('each account sees only its own started sessions with no internal fields', async () => {
  const { app, db, now, tick } = setup();
  const alice = createAccount(db, 'alice', 3_600_000, now());
  const bob = createAccount(db, 'bob', 7_200_000, now());
  const aliceAuth = await signIn(app, alice.inviteCode);
  const bobAuth = await signIn(app, bob.inviteCode);

  // Alice runs a closed session (10s) and then an open session (5s so far).
  const t1 = (await app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: aliceAuth } })).json().ticket as string;
  const firstStart = now();
  await rt(app, t1, 'POST', '/api/rt/session', { model: 'x2.1' });
  tick(10_000);
  await rt(app, t1, 'DELETE', '/api/rt/session/sess-1');

  tick(5_000);
  const t2 = (await app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: aliceAuth } })).json().ticket as string;
  const secondStart = now();
  await rt(app, t2, 'POST', '/api/rt/session', { model: 'x2.1' });
  tick(5_000);
  await rt(app, t2, 'PUT', '/api/rt/session/sess-2/heartbeat');

  // Bob runs his own session, plus an unstarted claimed row that must not appear.
  tick(1_000);
  const tb = (await app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: bobAuth } })).json().ticket as string;
  const bobStart = now();
  await rt(app, tb, 'POST', '/api/rt/session', { model: 'x2.1' });
  tick(20_000);
  await rt(app, tb, 'DELETE', '/api/rt/session/sess-3');
  db.prepare(`INSERT INTO session (ticket_id, account_id, state, claimed_at) VALUES (?, ?, 'claimed', ?)`)
    .run('t-claimed-only', bob.id, now());

  const aliceRes = await app.inject({ method: 'GET', url: '/api/me/usage', headers: { authorization: aliceAuth } });
  assert.equal(aliceRes.statusCode, 200);
  const aliceBody = aliceRes.json() as { balanceMs: number; sessions: Record<string, unknown>[] };
  assert.deepEqual(Object.keys(aliceBody).sort(), ['balanceMs', 'sessions']);
  assert.equal(aliceBody.balanceMs, 3_600_000 - 15_000);
  assert.deepEqual(aliceBody.sessions, [
    { startedAt: secondStart, chargedMs: 5_000, state: 'open' },
    { startedAt: firstStart, chargedMs: 10_000, state: 'closed' },
  ]);
  for (const s of aliceBody.sessions) assert.deepEqual(Object.keys(s).sort(), ['chargedMs', 'startedAt', 'state']);
  assert.ok(!aliceRes.body.includes('ticket_id') && !aliceRes.body.includes('xmax_session_id') && !aliceRes.body.includes('xmax_model_id'));
  assert.ok(!aliceRes.body.includes('sess-') && !aliceRes.body.includes('model-'));

  const bobRes = await app.inject({ method: 'GET', url: '/api/me/usage', headers: { authorization: bobAuth } });
  assert.equal(bobRes.statusCode, 200);
  assert.deepEqual(bobRes.json(), {
    balanceMs: 7_200_000 - 20_000,
    sessions: [{ startedAt: bobStart, chargedMs: 20_000, state: 'closed' }],
  });
});

test('returns at most 20 started sessions in reverse chronological order', async () => {
  const { app, db, now } = setup();
  const account = createAccount(db, 'heavy', 10_000_000, now());
  const auth = await signIn(app, account.inviteCode);
  const insert = db.prepare(`INSERT INTO session (ticket_id, account_id, state, xmax_session_id, xmax_model_id, claimed_at, started_at, last_beat_at, closed_at, charged_ms)
    VALUES (?, ?, 'closed', ?, ?, ?, ?, ?, ?, ?)`);
  for (let i = 1; i <= 25; i += 1) {
    const start = now() + i * 60_000;
    insert.run(`ticket-${i}`, account.id, `x-sess-${i}`, `x-model-${i}`, start - 1000, start, start + i * 1000, start + i * 1000, i * 1000);
  }
  db.prepare(`INSERT INTO session (ticket_id, account_id, state, claimed_at) VALUES (?, ?, 'claimed', ?)`)
    .run('ticket-unstarted', account.id, now() + 99 * 60_000);

  const res = await app.inject({ method: 'GET', url: '/api/me/usage', headers: { authorization: auth } });
  assert.equal(res.statusCode, 200);
  const body = res.json() as { balanceMs: number; sessions: { startedAt: number; chargedMs: number; state: string }[] };
  assert.equal(body.sessions.length, MAX_USAGE_SESSIONS);
  assert.equal(body.sessions[0]!.chargedMs, 25_000);
  assert.equal(body.sessions[19]!.chargedMs, 6_000);
  for (let i = 1; i < body.sessions.length; i += 1) {
    assert.ok(body.sessions[i - 1]!.startedAt > body.sessions[i]!.startedAt);
  }
});
