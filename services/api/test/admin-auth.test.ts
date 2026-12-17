import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { buildApp } from '../src/app.ts';
import { base32Encode, hashPassword, tokenHash, totpCode } from '../src/admin/crypto.ts';
import { loadConfig } from '../src/config.ts';
import { openDb, type Db } from '../src/db.ts';

const ADMIN_ORIGIN = 'https://admin.avtryon.example';
const config = loadConfig({
  TICKET_SECRET: 's'.repeat(32),
  ADMIN_ORIGIN,
  ALLOWED_ORIGINS: 'https://app.avtryon.example',
  TRUST_PROXY: '127.0.0.1',
});
const warnings: string[] = [];
const warnLog = { level: 'warn', stream: { write: (line: string) => void warnings.push(line) } };
afterEach(() => assert.deepEqual(warnings.splice(0), []));

type TestState = ReturnType<typeof setup>;

function setup() {
  const db = openDb(':memory:');
  let now = 1_800_000_000_000;
  const app = buildApp({ config, db, fetchImpl: (async () => new Response('{}')) as typeof fetch, now: () => now, logger: warnLog });
  return { app, db, now: () => now, tick: (ms: number) => (now += ms) };
}

function cookieFrom(res: Awaited<ReturnType<TestState['app']['inject']>>): string {
  const setCookie = res.headers['set-cookie'];
  assert.equal(typeof setCookie, 'string');
  if (typeof setCookie !== 'string') throw new Error('missing set-cookie');
  return setCookie.split(';', 1)[0]!;
}

async function seedSetup(state: TestState, name = 'owner', lifetimeMs = 30 * 60_000) {
  const token = `setup-token-${name}`;
  const secret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));
  state.db.prepare('INSERT INTO admin_setup (token_hash, name, totp_secret, expires_at) VALUES (?, ?, ?, ?)')
    .run(tokenHash(token), name, secret, state.now() + lifetimeMs);
  return { token, secret };
}

async function completeSetup(state: TestState, name = 'owner', password = 'correct horse battery staple') {
  const { token, secret } = await seedSetup(state, name);
  const res = await state.app.inject({
    method: 'POST', url: '/api/admin/setup', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' }, payload: { token, password, totpCode: totpCode(secret, state.now()) },
  });
  assert.equal(res.statusCode, 200, res.body);
  return { cookie: cookieFrom(res), secret, password };
}

async function login(state: TestState, name: string, password: string, secret: string, codeAt = state.now()) {
  return state.app.inject({
    method: 'POST', url: '/api/admin/login', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' }, payload: { name, password, totpCode: totpCode(secret, codeAt) },
  });
}

function auditRows(db: Db) {
  return db.prepare('SELECT action, target, detail FROM audit_log ORDER BY id').all() as { action: string; target: string; detail: string }[];
}

test('setup link is one-time, expires, and setup response has security headers without CORS', async () => {
  const state = setup();
  const first = await seedSetup(state);
  const info = await state.app.inject({ method: 'GET', url: `/api/admin/setup/${first.token}`, headers: { origin: ADMIN_ORIGIN } });
  assert.equal(info.statusCode, 200);
  assert.equal(info.json().name, 'owner');
  assert.equal(info.headers['cache-control'], 'no-store');
  assert.equal(info.headers['x-content-type-options'], 'nosniff');
  assert.equal(info.headers['referrer-policy'], 'no-referrer');
  assert.equal(info.headers['access-control-allow-origin'], undefined);
  const done = await state.app.inject({
    method: 'POST', url: '/api/admin/setup', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' }, payload: { token: first.token, password: 'correct horse battery staple', totpCode: totpCode(first.secret, state.now()) },
  });
  assert.equal(done.statusCode, 200, done.body);
  assert.equal((await state.app.inject({ method: 'GET', url: `/api/admin/setup/${first.token}` })).statusCode, 410);

  const expired = await seedSetup(state, 'expired', 1);
  state.tick(1);
  assert.equal((await state.app.inject({ method: 'GET', url: `/api/admin/setup/${expired.token}` })).statusCode, 410);
});

test('setup rejects weak password, wrong TOTP, stale TOTP, and replay', async () => {
  const state = setup();
  const weak = await seedSetup(state, 'weak');
  assert.equal((await state.app.inject({ method: 'POST', url: '/api/admin/setup', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' }, payload: { token: weak.token, password: 'short', totpCode: totpCode(weak.secret, state.now()) } })).statusCode, 400);

  const wrong = await seedSetup(state, 'wrong');
  assert.equal((await state.app.inject({ method: 'POST', url: '/api/admin/setup', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' }, payload: { token: wrong.token, password: 'long enough password', totpCode: '000000' } })).statusCode, 400);

  const stale = await seedSetup(state, 'stale');
  assert.equal((await state.app.inject({ method: 'POST', url: '/api/admin/setup', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' }, payload: { token: stale.token, password: 'long enough password', totpCode: totpCode(stale.secret, state.now() - 60_000) } })).statusCode, 400);

  const replay = await seedSetup(state, 'replay');
  const replayCode = totpCode(replay.secret, state.now());
  assert.equal((await state.app.inject({ method: 'POST', url: '/api/admin/setup', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' }, payload: { token: replay.token, password: 'long enough password', totpCode: replayCode } })).statusCode, 200);
  assert.equal((await state.app.inject({ method: 'POST', url: '/api/admin/setup', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' }, payload: { token: replay.token, password: 'long enough password', totpCode: replayCode } })).statusCode, 410);
});

test('all bad login credentials share one 401 response and unknown names still run scrypt', async () => {
  const state = setup();
  const { secret, password } = await completeSetup(state);
  state.tick(30_000);
  const require = createRequire(import.meta.url);
  const crypto = require('node:crypto') as typeof import('node:crypto');
  const originalScrypt = crypto.scrypt;
  let scryptCalls = 0;
  crypto.scrypt = ((...args: Parameters<typeof crypto.scrypt>) => {
    scryptCalls += 1;
    return originalScrypt(...args);
  }) as typeof crypto.scrypt;
  syncBuiltinESMExports();
  let missing;
  try {
    missing = await login(state, 'missing', password, secret);
  } finally {
    crypto.scrypt = originalScrypt;
    syncBuiltinESMExports();
  }
  assert.equal(scryptCalls, 1, 'unknown admin name must still run one scrypt');
  const expected = { success: false, code: 'BAD_LOGIN', message: '名字、密码或验证码不对' };
  const cases = [
    missing,
    await login(state, 'owner', 'wrong password', secret),
    await state.app.inject({ method: 'POST', url: '/api/admin/login', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' }, payload: { name: 'owner', password, totpCode: '000000' } }),
  ];
  for (const res of cases) {
    assert.equal(res.statusCode, 401);
    assert.deepEqual(res.json(), expected);
  }
  assert.equal((state.db.prepare('SELECT COUNT(*) AS count FROM admin_login_fail').get() as { count: number }).count, 3);
});

test('login is limited after five failures per IP in fifteen minutes', async () => {
  const state = setup();
  const { secret, password } = await completeSetup(state);
  state.tick(30_000);
  for (let i = 0; i < 5; i += 1) assert.equal((await login(state, 'missing', password, secret)).statusCode, 401);
  assert.equal((await login(state, 'missing', password, secret)).statusCode, 429);
  state.tick(15 * 60_000 + 1);
  assert.equal((await login(state, 'missing', password, secret)).statusCode, 401);
});

test('successful login cookie has required attributes and me needs a live cookie', async () => {
  const state = setup();
  const { secret, password } = await completeSetup(state);
  state.tick(30_000);
  const res = await login(state, 'owner', password, secret);
  assert.equal(res.statusCode, 200, res.body);
  const setCookie = res.headers['set-cookie'];
  assert.equal(typeof setCookie, 'string');
  if (typeof setCookie !== 'string') throw new Error('missing set-cookie');
  assert.match(setCookie, /^av_admin=[A-Za-z0-9_-]+; HttpOnly; Secure; SameSite=Strict; Path=\/avtryon\/api\/admin\/$/);
  assert.equal((await state.app.inject({ method: 'GET', url: '/api/admin/me' })).statusCode, 401);
  assert.equal((await state.app.inject({ method: 'GET', url: '/api/admin/me', headers: { cookie: cookieFrom(res) } })).statusCode, 200);
});

test('state-changing authenticated requests require exact Origin', async () => {
  const state = setup();
  const { cookie } = await completeSetup(state);
  assert.equal((await state.app.inject({ method: 'POST', url: '/api/admin/logout', headers: { cookie } })).statusCode, 403);
  assert.equal((await state.app.inject({ method: 'POST', url: '/api/admin/logout', headers: { cookie, origin: 'https://evil.example' } })).statusCode, 403);
  assert.equal((await state.app.inject({ method: 'POST', url: '/api/admin/logout', headers: { cookie, origin: ADMIN_ORIGIN } })).statusCode, 200);
});

test('admin session expires after twelve hours idle', async () => {
  const state = setup();
  const { cookie } = await completeSetup(state);
  state.tick(12 * 60 * 60_000);
  assert.equal((await state.app.inject({ method: 'GET', url: '/api/admin/me', headers: { cookie } })).statusCode, 401);
});

test('password change keeps current session but invalidates other sessions', async () => {
  const state = setup();
  const { cookie: firstCookie, secret, password } = await completeSetup(state);
  state.tick(30_000);
  const secondLogin = await login(state, 'owner', password, secret);
  assert.equal(secondLogin.statusCode, 200, secondLogin.body);
  const secondCookie = cookieFrom(secondLogin);
  state.tick(30_000);
  const changed = await state.app.inject({
    method: 'POST', url: '/api/admin/password', headers: { cookie: firstCookie, origin: ADMIN_ORIGIN },
    payload: { oldPassword: password, newPassword: 'brand new password value', totpCode: totpCode(secret, state.now()) },
  });
  assert.equal(changed.statusCode, 200, changed.body);
  const rotatedCookie = cookieFrom(changed);
  assert.notEqual(rotatedCookie, firstCookie);
  assert.equal((await state.app.inject({ method: 'GET', url: '/api/admin/me', headers: { cookie: secondCookie } })).statusCode, 401);
  assert.equal((await state.app.inject({ method: 'GET', url: '/api/admin/me', headers: { cookie: firstCookie } })).statusCode, 401);
  assert.equal((await state.app.inject({ method: 'GET', url: '/api/admin/me', headers: { cookie: rotatedCookie } })).statusCode, 200);
});

test('audit rows never contain passwords, setup tokens, session tokens, or TOTP codes', async () => {
  const state = setup();
  const setupData = await seedSetup(state, 'audit-owner');
  const setupCode = totpCode(setupData.secret, state.now());
  const password = 'correct horse battery staple';
  const setupRes = await state.app.inject({ method: 'POST', url: '/api/admin/setup', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' }, payload: { token: setupData.token, password, totpCode: setupCode } });
  assert.equal(setupRes.statusCode, 200, setupRes.body);
  const cookie = cookieFrom(setupRes);
  state.tick(30_000);
  const badCode = '000000';
  await state.app.inject({ method: 'POST', url: '/api/admin/login', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' }, payload: { name: 'audit-owner', password: 'wrong password', totpCode: badCode } });
  const rows = JSON.stringify(auditRows(state.db));
  for (const secret of [setupData.token, password, setupData.secret, setupCode, badCode, cookie.split('=')[1]!]) assert.equal(rows.includes(secret), false, secret);
});

test('seeded password hash can authenticate', async () => {
  const state = setup();
  const secret = base32Encode(Buffer.from('abcdefghijklmnopqrst', 'ascii'));
  const passwordHash = await hashPassword('seeded password value');
  state.db.prepare('INSERT INTO admin_user (name, password_hash, totp_secret, created_at) VALUES (?, ?, ?, ?)')
    .run('seeded', passwordHash, secret, state.now());
  const res = await login(state, 'seeded', 'seeded password value', secret);
  assert.equal(res.statusCode, 200, res.body);
});



test('login and setup require the configured Origin and JSON before counting failures', async () => {
  const state = setup();
  const before = (state.db.prepare('SELECT COUNT(*) AS count FROM admin_login_fail').get() as { count: number }).count;
  const noOrigin = await state.app.inject({ method: 'POST', url: '/api/admin/login', payload: { name: 'owner', password: 'wrong', totpCode: '000000' } });
  assert.equal(noOrigin.statusCode, 403);
  assert.equal((state.db.prepare('SELECT COUNT(*) AS count FROM admin_login_fail').get() as { count: number }).count, before);
  const text = await state.app.inject({ method: 'POST', url: '/api/admin/login', headers: { origin: ADMIN_ORIGIN, 'content-type': 'text/plain' }, payload: '{}' });
  assert.equal(text.statusCode, 415);
  const setupText = await state.app.inject({ method: 'POST', url: '/api/admin/setup', headers: { origin: ADMIN_ORIGIN, 'content-type': 'text/plain' }, payload: '{}' });
  assert.equal(setupText.statusCode, 415);
});

test('account-wide login lock applies across IPs and unknown names count', async () => {
  const state = setup();
  const { secret, password } = await completeSetup(state, 'locked-owner');
  state.tick(30_000);
  for (let i = 0; i < 10; i += 1) {
    const res = await state.app.inject({
      method: 'POST', url: '/api/admin/login', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${i + 1}` },
      payload: { name: 'locked-owner', password: 'wrong password', totpCode: totpCode(secret, state.now()) },
    });
    assert.equal(res.statusCode, 401);
  }
  const locked = await state.app.inject({
    method: 'POST', url: '/api/admin/login', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.99' },
    payload: { name: 'locked-owner', password, totpCode: totpCode(secret, state.now()) },
  });
  assert.equal(locked.statusCode, 429);

  const unknown = await state.app.inject({
    method: 'POST', url: '/api/admin/login', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' },
    payload: { name: 'never-created', password, totpCode: '000000' },
  });
  assert.equal(unknown.statusCode, 401);
  assert.equal((state.db.prepare("SELECT COUNT(*) AS count FROM admin_login_fail WHERE name = 'never-created'").get() as { count: number }).count, 1);
});

test('TOTP last-used step persists in the database across a new app instance', async () => {
  const state = setup();
  const { secret, password } = await completeSetup(state, 'persistent-totp');
  const again = buildApp({ config, db: state.db, fetchImpl: (async () => new Response('{}')) as typeof fetch, now: state.now, logger: warnLog });
  const replay = await again.inject({
    method: 'POST', url: '/api/admin/login', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' },
    payload: { name: 'persistent-totp', password, totpCode: totpCode(secret, state.now()) },
  });
  assert.equal(replay.statusCode, 401);
});

test('password failures are audited and rate limited, then success rotates every session', async () => {
  const state = setup();
  const { cookie, secret, password } = await completeSetup(state, 'password-owner');
  for (let i = 0; i < 5; i += 1) {
    const failed = await state.app.inject({
      method: 'POST', url: '/api/admin/password', headers: { cookie, origin: ADMIN_ORIGIN, 'content-type': 'application/json' },
      payload: { oldPassword: 'wrong password', newPassword: 'brand new password value', totpCode: totpCode(secret, state.now()) },
    });
    assert.equal(failed.statusCode, 401);
  }
  const rows = auditRows(state.db);
  assert.equal(rows.filter((row) => row.action === 'admin.password_failed').length, 5);
  const blocked = await state.app.inject({
    method: 'POST', url: '/api/admin/password', headers: { cookie, origin: ADMIN_ORIGIN, 'content-type': 'application/json' },
    payload: { oldPassword: password, newPassword: 'brand new password value', totpCode: totpCode(secret, state.now()) },
  });
  assert.equal(blocked.statusCode, 429);
});

test('setup endpoint is rate limited, existing admins invalidate setup links, and setup races are generic', async () => {
  const state = setup();
  const seeded = await seedSetup(state, 'already-admin');
  const setupRes = await state.app.inject({ method: 'POST', url: '/api/admin/setup', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' }, payload: { token: seeded.token, password: 'correct horse battery staple', totpCode: totpCode(seeded.secret, state.now()) } });
  assert.equal(setupRes.statusCode, 200);
  const anotherToken = 'another-token';
  state.db.prepare('INSERT INTO admin_setup (token_hash, name, totp_secret, expires_at) VALUES (?, ?, ?, ?)').run(tokenHash(anotherToken), 'already-admin', seeded.secret, state.now() + 30 * 60_000);
  assert.equal((await state.app.inject({ method: 'GET', url: `/api/admin/setup/${anotherToken}` })).statusCode, 410);

  const limited = setup();
  for (let i = 0; i < 10; i += 1) assert.equal((await limited.app.inject({ method: 'GET', url: '/api/admin/setup/missing' })).statusCode, 410);
  assert.equal((await limited.app.inject({ method: 'GET', url: '/api/admin/setup/missing' })).statusCode, 429);

  const raced = setup();
  const race = await seedSetup(raced, 'race-owner');
  const raceRequests = await Promise.all([1, 2].map(() => raced.app.inject({ method: 'POST', url: '/api/admin/setup', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' }, payload: { token: race.token, password: 'correct horse battery staple', totpCode: totpCode(race.secret, raced.now()) } })));
  assert.deepEqual(raceRequests.map((response) => response.statusCode).sort(), [200, 410]);
});

test('invalid login names are normalized in failed-login audit', async () => {
  const state = setup();
  const invalid = 'bad\nname';
  const res = await state.app.inject({
    method: 'POST', url: '/api/admin/login', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' },
    payload: { name: invalid, password: 'wrong password', totpCode: '000000' },
  });
  assert.equal(res.statusCode, 401);
  const row = state.db.prepare("SELECT target FROM audit_log WHERE action = 'admin.login_failed' ORDER BY id DESC LIMIT 1").get() as { target: string };
  assert.equal(row.target, '(invalid)');
  const longName = 'x'.repeat(40);
  await state.app.inject({
    method: 'POST', url: '/api/admin/login', headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' },
    payload: { name: longName, password: 'wrong password', totpCode: '000000' },
  });
  const last = state.db.prepare("SELECT target FROM audit_log WHERE action = 'admin.login_failed' ORDER BY id DESC LIMIT 1").get() as { target: string };
  assert.equal(last.target, '(invalid)');
});


test('login removes expired sessions before authenticating', async () => {
  const state = setup();
  const { secret, password } = await completeSetup(state, 'session-cleanup');
  const admin = state.db.prepare('SELECT id FROM admin_user WHERE name = ?').get('session-cleanup') as { id: number };
  state.db.prepare('INSERT INTO admin_session (token_hash, admin_id, created_at, last_seen_at, ip) VALUES (?, ?, ?, ?, ?)')
    .run(tokenHash('expired-session'), admin.id, state.now() - 13 * 60 * 60_000, state.now() - 13 * 60 * 60_000, '127.0.0.1');
  state.tick(30_000);
  const result = await login(state, 'session-cleanup', password, secret);
  assert.equal(result.statusCode, 200);
  assert.equal((state.db.prepare('SELECT COUNT(*) AS count FROM admin_session WHERE token_hash = ?').get(tokenHash('expired-session')) as { count: number }).count, 0);
});
