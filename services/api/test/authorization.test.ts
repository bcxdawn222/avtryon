import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { createAccount, loginHash, resetInvite } from '../src/accounts.ts';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { initializeDb, openDb } from '../src/db.ts';
import { inviteLogin, puzzle } from './login-fixture.ts';

const origin = 'https://client.test';
const web = { origin, 'x-mira-web': '1', 'sec-fetch-site': 'same-origin' };
const picture = Buffer.from('89504e470d0a1a0a00000000', 'hex');

test('migrating the previous login table retires only old access, not the account or its balance', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE account (id INTEGER PRIMARY KEY, name TEXT NOT NULL, invite_hash TEXT NOT NULL UNIQUE,
    balance_ms INTEGER NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE login (token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES account(id), expires_at INTEGER NOT NULL);
    INSERT INTO account VALUES (7,'demo','sample',7321000,1)`);
  db.prepare('INSERT INTO login VALUES (?,7,?)').run(loginHash(`Bearer ${'a'.repeat(40)}`), Date.now() + 60_000);
  initializeDb(db);
  initializeDb(db);
  assert.equal(db.prepare('SELECT balance_ms FROM account WHERE id=7').get()?.balance_ms, 7321000);
  assert.equal(db.prepare('SELECT verified FROM login WHERE account_id=7').get()?.verified, 0);
});

function setup(t: TestContext, balance = 120_000) {
  const db = openDb(':memory:');
  let time = 1_800_000_000_000;
  const config = loadConfig({ TICKET_SECRET: 's'.repeat(32), XMAX_API_KEY: 'test-only', XMAX_API_BASE: 'https://up.example/v1',
    PUBLIC_BASE_URL: `${origin}/avtryon`, PRESET_SEED: '0' });
  const calls: string[] = [];
  const app = buildApp({ db, config, puzzle, now: () => time, fetchImpl: async (url, init) => {
    calls.push(`${init?.method} ${new URL(String(url)).pathname}`);
    if (String(url).endsWith('/temporary-api-key')) return Response.json({ success: true, code: 200, data: { status: 'active', pointsLimit: 600, remainingPoints: 600, temporaryApiKey: 'tk-mock', expireTimestamp: time + 900000 } });
    if (String(url).endsWith('/session')) return Response.json({ data: { sessionUid: 'a1', modelUid: 'm1' } });
    return Response.json({ success: true });
  } });
  t.after(async () => { await app.close(); db.close(); });
  const account = createAccount(db, 'one', balance, time);
  const login = async () => ({ authorization: `Bearer ${(await inviteLogin(app, account.inviteCode)).json().token}` });
  const post = (path: string, headers: Record<string, string>, payload?: object) =>
    app.inject({ method: 'POST', url: `/api/${path}`, headers, payload });
  const ticket = async (headers: Record<string, string>) => {
    const issued = await post('ticket', headers);
    assert.equal(issued.statusCode, 200);
    return { 'x-api-key': String(issued.json().ticket) };
  };
  const open = (h: Record<string, string>) => post('rt/session', h, { model: 'x2.1' });
  const beat = (headers: Record<string, string>) => app.inject({ method: 'PUT', url: '/api/rt/session/a1/heartbeat', headers });
  const close = (headers: Record<string, string>) => app.inject({ method: 'DELETE', url: '/api/rt/session/a1', headers });
  const left = () => db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(account.id)?.balance_ms;
  const spent = () => db.prepare("SELECT COUNT(*) AS n FROM wallet_ledger WHERE kind = 'consume'").get()?.n;
  return { db, app, account, login, post, ticket, open, beat, close, left, spent, calls, tick: (ms: number) => time += ms };
}

test('web login is cookie-only; reject cross-site writes, mixed credentials and another login on every RTC method', async t => {
  const { app, account, post, ticket, open, beat, close, calls, left } = setup(t);
  const first = await inviteLogin(app, account.inviteCode, web);
  assert.deepEqual(first.json(), { signedIn: true });
  const setCookie = String(first.headers['set-cookie']);
  assert.match(setCookie, /Path=\/avtryon\/api\/; Secure; HttpOnly; SameSite=Strict$/);
  const cookie = setCookie.split(';')[0];
  const page = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie, origin } });
  const h = { cookie, origin, 'x-mira-page': page.json().pageSession };
  for (const headers of [{ cookie }, { ...h, origin: 'https://other.test' }, { ...h, 'sec-fetch-site': 'cross-site' },
    { ...h, authorization: 'Bearer different' }]) {
    assert.equal((await post('ticket', headers)).statusCode, 403);
  }
  assert.equal(calls.length, 0);
  const key = await ticket(h);
  assert.equal((await open(key)).statusCode, 403);
  const peer = await inviteLogin(app, account.inviteCode, web);
  const other = { ...key, origin, cookie: String(peer.headers['set-cookie']).split(';')[0] };
  assert.equal((await open(other)).statusCode, 403);
  assert.equal((await open({ ...key, ...h })).statusCode, 200);
  assert.equal((await beat(other)).statusCode, 403);
  assert.equal((await close(other)).statusCode, 403);
  assert.equal((await post('rt/client-event/relay', other, { sessionId: 'a1', modelId: 'm1', data: { event: 'ping' } })).statusCode, 403);
  assert.equal((await post('rt/sessions/close-stale', other)).json().closed, 0);
  assert.equal(calls.length, 2);
  const out = await post('logout', h);
  assert.match(String(out.headers['set-cookie']), /Max-Age=0/);
  assert.equal((await post('ticket', h)).statusCode, 401);
  assert.equal(left(), 120_000);
});

for (const mode of ['anonymous', 'expired', 'legacy', 'disabled', 'logout', 'reset']) {
  test(`${mode}: account APIs, new expenses and prior tickets cannot spend or call the vendor`, async t => {
    const { db, account, app, login, post, ticket, open, calls, left, spent } = setup(t);
    const headers: Record<string, string> = mode === 'anonymous' ? {} : await login();
    const key = mode === 'anonymous' ? undefined : await ticket(headers);
    if (mode === 'legacy') db.exec('UPDATE login SET verified = 0');
    if (mode === 'expired') db.exec('UPDATE login SET expires_at = 1800000000000');
    if (mode === 'disabled') db.exec('UPDATE account SET disabled_at = 1800000000000');
    if (mode === 'logout') assert.equal((await post('logout', headers)).statusCode, 200);
    if (mode === 'reset') resetInvite(db, account.id);
    calls.length = 0;
    for (const name of ['me', 'me/usage', 'me/ledger', 'garments', 'characters', 'catalog/characters', 'plans', 'orders', 'rt/sessions']) {
      assert.equal((await app.inject({ method: 'GET', url: `/api/${name}`, headers })).statusCode, 401);
    }
    for (const path of ['ticket', 'orders', 'orders/no/cancel', 'redeem', 'rt/sessions/close-stale']) {
      assert.equal((await post(path, headers)).statusCode, 401);
    }
    for (const path of ['characters', 'garments?name=a&kind=top']) {
      assert.equal((await post(path, { ...headers, 'content-type': 'image/png' }, picture)).statusCode, 401);
    }
    assert.equal((await open(key ?? {})).statusCode, 401);
    assert.deepEqual(calls, []);
    assert.equal(left(), 120_000);
    assert.equal(spent(), 0);
  });
}

test('positive balance and upload entitlement are checked before vendor work; existing tickets are rechecked', async t => {
  const { db, login, post, ticket, open, calls, spent } = setup(t);
  const h = await login();
  const key = await ticket(h);
  db.exec('UPDATE account SET balance_ms = 59999');
  assert.equal((await post('ticket', h)).statusCode, 200);
  db.exec('UPDATE account SET balance_ms = 0');
  assert.equal((await post('ticket', h)).statusCode, 402);
  assert.equal((await open(key)).statusCode, 402);
  for (const path of ['characters', 'garments?name=a&kind=top']) {
    assert.equal((await post(path, { ...h, 'content-type': 'image/png' }, picture)).statusCode, 402);
  }
  assert.equal(calls.length, 2);
  assert.equal(spent(), 0);
});

test('concurrent starts reserve one slot; concurrent beats/close bill only elapsed time and never overdraw', async t => {
  const { login, ticket, open, beat, close, calls, left, spent, tick } = setup(t, 60_000);
  const h = await login();
  const keys = await Promise.all([ticket(h), ticket(h)]);
  const starts = await Promise.all(keys.map(open));
  assert.deepEqual(starts.map(r => r.statusCode).sort(), [200, 409]);
  const key = keys[starts.findIndex(r => r.statusCode === 200)];
  tick(10_000);
  await Promise.all([beat(key), beat(key)]);
  assert.equal(left(), 50_000);
  assert.equal(spent(), 1);
  tick(60_000);
  assert.equal((await beat(key)).statusCode, 402);
  await Promise.all([close(key), close(key)]);
  assert.equal(left(), 0);
  assert.equal(spent(), 2);
  assert.equal(calls.filter(c => c.startsWith('DELETE')).length, 1);
  assert.equal(calls.filter(c => c === 'POST /v1/session').length, 1);
});

test('without any client heartbeat the server stops an expired login and bills only until expiry', async t => {
  const { db, login, ticket, open, calls, left, spent, tick } = setup(t);
  const h = await login();
  db.exec('UPDATE login SET expires_at = 1800000002000');
  assert.equal((await open(await ticket(h))).statusCode, 200);
  tick(5000);
  await new Promise(resolve => setTimeout(resolve, 1200));
  assert.equal(left(), 118_000);
  assert.equal(spent(), 1);
  assert.deepEqual(calls.slice(2), ['DELETE /v1/session/a1']);
});

test('a fresh web session can authorize an old desktop once, then revoke it without touching the web session', async t => {
  const { app, account, post, calls, tick, left } = setup(t);
  const desktop = { origin: 'https://app.avtryon' };
  const first = await inviteLogin(app, account.inviteCode, web);
  const h = { ...web, cookie: String(first.headers['set-cookie']).split(';')[0] };
  const claim = (code: string) => post('login', desktop, { code });
  const issue = () => post('me/desktop-code', h);
  assert.equal((await post('me/desktop-code', web)).statusCode, 401);
  assert.equal((await post('me/desktop-code', { ...h, origin: 'https://other.test' })).statusCode, 403);
  assert.equal((await claim(account.inviteCode)).json().code, 'UPDATE_REQUIRED');
  const old = await issue();
  const fresh = await issue();
  assert.equal((await claim(old.json().code)).statusCode, 400);
  assert.equal((await post('login', {}, fresh.json())).statusCode, 400);
  const exchanges = await Promise.all([claim(fresh.json().code), claim(fresh.json().code)]);
  assert.deepEqual(exchanges.map(r => r.statusCode).sort(), [200, 400]);
  const auth = { authorization: `Bearer ${exchanges.find(r => r.statusCode === 200)?.json().token}` };
  const getMe = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/api/me', headers });
  assert.equal((await getMe(auth)).statusCode, 200);
  assert.equal((await post('me/desktop-code', auth)).statusCode, 401);
  const pending = await issue();
  assert.equal((await issue()).statusCode, 429);
  assert.equal((await post('me/revoke-desktop', h)).statusCode, 200);
  assert.equal((await claim(pending.json().code)).statusCode, 400);
  assert.equal((await getMe(auth)).statusCode, 401);
  assert.equal((await getMe(h)).statusCode, 200);
  tick(300_001);
  assert.equal((await issue()).statusCode, 403);
  assert.equal(left(), 120_000);
  assert.deepEqual(calls, []);
});

for (const reason of ['expiry', 'logout', 'disabled', 'desktop expiry']) {
  test(`old desktop authorization respects ${reason}`, async t => {
    const { app, account, post, tick, db, calls } = setup(t);
    const first = await inviteLogin(app, account.inviteCode, web);
    const h = { ...web, cookie: String(first.headers['set-cookie']).split(';')[0] };
    const issued = await post('me/desktop-code', h);
    assert.equal(issued.statusCode, 200);
    if (reason === 'logout') await post('logout', h);
    if (reason === 'disabled') db.prepare('UPDATE account SET disabled_at=1 WHERE id=?').run(account.id);
    if (reason === 'expiry') tick(120_000);
    const result = await post('login', { origin: 'https://app.avtryon' }, issued.json());
    if (reason === 'desktop expiry') {
      assert.equal(result.statusCode, 200);
      tick(12 * 60 * 60_000);
      assert.equal((await post('ticket', { authorization: `Bearer ${result.json().token}` })).statusCode, 401);
    } else assert.equal(result.statusCode, 400);
    assert.deepEqual(calls, []);
  });
}

test('web page account must match current login before reading private data, uploading or spending', async t => {
  const { app, db, account, post, calls, left } = setup(t);
  const second = createAccount(db, 'second', 72000, Date.now());
  const session = async (invite: string) => {
    const login = await inviteLogin(app, invite, web);
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { ...web, cookie } });
    assert.equal(me.statusCode, 200);
    return { ...web, cookie, 'x-mira-page': me.json().pageSession };
  };
  const first = await session(account.inviteCode);
  const other = await session(second.inviteCode);
  const stale = { ...first, cookie: other.cookie };
  assert.notEqual(first['x-mira-page'], other['x-mira-page']);
  for (const url of ['/api/me', '/api/me/ledger', '/api/characters']) {
    assert.equal((await app.inject({ method: 'GET', url, headers: stale })).statusCode, 401);
  }
  for (const path of ['ticket', 'logout', 'characters', 'garments', 'orders', 'me/revoke-desktop']) {
    assert.equal((await post(path, stale)).json().code, 'SESSION_CHANGED');
  }
  assert.equal((await post('ticket', { ...web, cookie: other.cookie })).statusCode, 401);
  assert.equal((await post('ticket', other, { tier: 2 })).statusCode, 400);
  assert.deepEqual(calls, []);
  assert.equal((await post('ticket', other)).statusCode, 200);
  assert.equal(left(), 120000);
});

test('the server closes an unattended session at balance exhaustion and repeat settlement cannot debit it', async t => {
  const { login, ticket, open, tick, left, calls, close, spent, post } = setup(t, 2500);
  const h = await login();
  const key = await ticket(h);
  assert.equal((await open(key)).statusCode, 200);
  tick(3100);
  await new Promise(resolve => setTimeout(resolve, 1250));
  assert.equal(left(), 0);
  assert.equal(spent(), 1);
  assert.deepEqual(calls.slice(2), ['DELETE /v1/session/a1']);
  await close(key);
  assert.equal((await post('ticket', h)).statusCode, 402);
  assert.equal(spent(), 1);
  assert.equal(calls.length, 3);
});
