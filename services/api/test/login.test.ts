import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { accountFor, createAccount, resetInvite } from '../src/accounts.ts';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { makePuzzle } from '../src/puzzle.ts';

function setup(t: TestContext) {
  const db = openDb(':memory:');
  let time = Date.now();
  const now = () => time;
  const config = loadConfig({ XMAX_API_KEY: 'test-only', TICKET_SECRET: 't'.repeat(32) });
  const app = buildApp({ config, db, now, fetchImpl: async () => { throw new Error('unexpected upstream'); },
    puzzle: () => ({ offset: 146, image: 'test', piece: 'test' }),
  });
  t.after(async () => { await app.close(); db.close(); });
  const { id, inviteCode: code } = createAccount(db, '原账号', 123456, time);
  const credentials = { username: 'Test_User', password: randomBytes(18).toString('hex') };
  const login = (payload: object, remoteAddress = '127.0.0.1') => app.inject({ method: 'POST', url: '/api/login', payload, remoteAddress });
  async function form(mode: string) {
    const res = await app.inject({ method: 'POST', url: '/api/login/puzzle', payload: { mode } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.deepEqual(Object.keys(res.json()).sort(), ['id', 'image', 'piece']);
    return { mode, id: res.json().id, offset: 146 };
  }
  const bind = async () => login({ ...await form('bind'), ...credentials, code });
  return { id, code, db, now, credentials, login, form, bind, tick: (ms: number) => { time += ms; } };
}

test('a real puzzle has two PNGs; a challenge is scoped, expires and is consumed even on a miss', async (t) => {
  const puzzle = makePuzzle();
  for (const image of [puzzle.image, puzzle.piece]) assert.match(image, /^data:image\/png;base64,iVBORw0KGgo/);
  const { login, form, tick, code, credentials } = setup(t);
  const payload = { ...await form('bind'), code, ...credentials };
  assert.equal((await login({ ...payload, offset: 141 })).json().code, 'BAD_PUZZLE');
  assert.equal((await login(payload)).json().code, 'BAD_PUZZLE');
  assert.equal((await login({ ...await form('password'), mode: 'invite', code })).json().code, 'BAD_PUZZLE');
  assert.equal((await login({ ...await form('invite'), code }, '127.0.0.2')).json().code, 'BAD_PUZZLE');
  const expired = { ...await form('invite'), code };
  tick(120_000);
  assert.equal((await login(expired)).json().code, 'BAD_PUZZLE');
  assert.equal((await login({ ...credentials, code })).json().code, 'BAD_PUZZLE');
  assert.equal((await login({ ...credentials, mode: 'password' })).json().code, 'BAD_PUZZLE');
});

test('binding preserves the account, retires the original invite and issues ordinary expiring sessions', async (t) => {
  const { db, code, id, now, bind, form, credentials, login, tick } = setup(t);
  const previous = await login({ code, ...await form('invite') });
  const session = await bind();
  assert.equal(accountFor(db, `Bearer ${previous.json().token}`, now()), null);
  assert.equal(session.statusCode, 200);
  const account = { id, name: '原账号', balanceMs: 123456, expiresAt: now() + 30 * 86400000 };
  assert.deepEqual(accountFor(db, `Bearer ${session.json().token}`, now()), account);
  const row = db.prepare('SELECT password_hash FROM account_credentials WHERE account_id = ?').get(id);
  assert.match(String(row?.password_hash), /^scrypt\$/);
  assert.equal((await login({ code })).json().code, 'UPDATE_REQUIRED');
  assert.equal((await login({ code, ...await form('invite'), offset: 150 })).statusCode, 401);
  const passwordForm = { ...await form('password'), ...credentials, username: 'TEST_USER' };
  const result = await login(passwordForm);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(accountFor(db, `Bearer ${result.json().token}`, now()), account);
  assert.equal((await login(passwordForm)).json().code, 'BAD_PUZZLE');
  tick(30 * 86400000 + 1);
  assert.equal(accountFor(db, `Bearer ${result.json().token}`, now()), null);
});

test('no duplicate name or second binding, including concurrent claims; old invite cannot bind after reset', async (t) => {
  const { db, code, id, now, bind, form, credentials, login } = setup(t);
  const second = createAccount(db, '另一个', 1, now());
  const attempts = await Promise.all([bind(), bind()]);
  assert.deepEqual(attempts.map((r) => r.statusCode).sort(), [200, 409]);
  const claim = async (username: string, invite: string) => login({ ...await form('bind'), ...credentials, username, code: invite });
  assert.equal((await claim('test_user', second.inviteCode)).statusCode, 409);
  assert.equal((await claim('another', code)).statusCode, 409);
  resetInvite(db, second.id);
  assert.equal((await claim('another', second.inviteCode)).statusCode, 409);
  assert.equal(db.prepare('SELECT account_id FROM account_credentials').get()?.account_id, id);
  assert.equal(db.prepare('SELECT count(*) AS n FROM login').get()?.n, 1);
});

test('wrong password, unknown name and disabled account fail alike; disabling revokes access', async (t) => {
  const { db, id, now, bind, form, credentials, login, code } = setup(t);
  const session = await bind();
  const attempt = async (changes: object) => login({ ...await form('password'), ...credentials, ...changes });
  const wrong = await attempt({ password: 'not the password' });
  assert.equal(wrong.statusCode, 401);
  assert.deepEqual((await attempt({ username: 'nobody' })).json(), wrong.json());
  db.prepare('UPDATE account SET disabled_at = ? WHERE id = ?').run(now(), id);
  assert.deepEqual((await attempt({})).json(), wrong.json());
  assert.equal(accountFor(db, `Bearer ${session.json().token}`, now()), null);
  assert.equal((await login({ ...await form('invite'), code })).statusCode, 401);
});

test('bad input cannot bind, username throttling counts case variants and resets after a minute', async (t) => {
  const { login, form, credentials, code, tick } = setup(t);
  assert.equal((await login({ ...await form('bind'), ...credentials, code, password: 'short' })).json().code, 'BAD_PASSWORD');
  assert.equal((await login({ ...await form('bind'), ...credentials, code, username: 'a b c' })).json().code, 'BAD_USERNAME');
  tick(60_000);
  for (let i = 0; i < 8; i++) assert.equal((await login({ ...await form('password'), ...credentials })).statusCode, 401);
  assert.equal((await login({ ...await form('password'), ...credentials, username: 'test_user' })).statusCode, 429);
  tick(60_000);
  assert.equal((await login({ ...await form('bind'), ...credentials, code })).statusCode, 200);
});
