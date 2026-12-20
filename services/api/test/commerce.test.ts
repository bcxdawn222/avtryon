import { inviteLogin, puzzle } from './login-fixture.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, test } from 'node:test';
import { createAccount, topUp } from '../src/accounts.ts';
import { adminFail, type AdminContext, type AdminIdentity, type AuditDetail } from '../src/admin/context.ts';
import type { AuditAction } from '../src/admin/contract.ts';
import { registerManage } from '../src/admin/manage.ts';
import { buildApp } from '../src/app.ts';
import { markUploaded, recordImage, sha256Hex } from '../src/character.ts';
import { loadConfig, type Config } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import type { FastifyInstance } from 'fastify';

// Redeem codes, wallet ledger, plans/orders, catalog characters and user session cleanup. Xmax and COS are faked.

const PERMANENT = 'uk-permanent-secret-9876';
const TICKET_SECRET = 's'.repeat(32);
const UPSTREAM = 'https://up.example/v1';
const COS_HOST = 'bkt-1.cos.ap-shanghai.myqcloud.com';

const warnings: string[] = [];
const warnLog = { level: 'warn', stream: { write: (line: string) => void warnings.push(line) } };
afterEach(() => assert.deepEqual(warnings.splice(0), []));

type AuditRecord = { readonly admin: AdminIdentity | null; readonly action: AuditAction; readonly target: string; readonly detail: AuditDetail };

const makeConfig = (overrides: Record<string, string | undefined> = {}): Config => loadConfig({
  TICKET_SECRET,
  XMAX_API_KEY: PERMANENT,
  XMAX_API_BASE: UPSTREAM,
  ALLOWED_ORIGINS: 'https://app.avtryon',
  GARMENTS: '外套|https://cdn.example/coat.jpg',
  CHARACTERS: '官方女主|https://cdn.example/cat-1.jpg|800|1200|12345|正面半身像，保持微笑',
  PRESET_SEED: '0',
  ...overrides,
});

function setup(options: { balanceMs?: number; config?: Config } = {}) {
  const config = options.config ?? makeConfig();
  const db = openDb(':memory:');
  let now = 1_800_000_000_000;
  let sessions = 0;
  const calls: { method: string; url: string }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ method: init.method ?? 'GET', url });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.endsWith('/cos/sts')) {
      return json({ data: { credentials: { accessKeyId: 'AKID', secretAccessKey: 'SECRET', sessionToken: 'STS' }, bucket: 'bkt-1', region: 'ap-shanghai', prefix: 'upload/admin/' } });
    }
    if (url.startsWith(`https://${COS_HOST}/`)) return new Response(null, { status: 200 });
    if (url.endsWith('/temporary-api-key')) return json({ success: true, code: 200, data: { status: 'active', pointsLimit: 600, remainingPoints: 600, temporaryApiKey: 'tk-temp', expireTimestamp: Math.floor(now / 1000) + 900 } });
    if (url.endsWith('/session')) return json({ success: true, data: { sessionUid: `sess-${++sessions}`, modelUid: `model-${sessions}` } });
    if (url.endsWith('/points/balance')) return json({ success: true, data: { currentBalance: '100' } });
    return json({ success: true });
  }) as typeof fetch;

  const app = buildApp({ puzzle, config, db, fetchImpl, now: () => now, sleep: async () => undefined, logger: warnLog });
  const account = createAccount(db, 'owner', options.balanceMs ?? 3_600_000, now);
  const admin: AdminIdentity = { id: 1, name: 'boss' };
  db.prepare(`INSERT INTO admin_user (id, name, password_hash, totp_secret, created_at) VALUES (1, 'boss', 'h', 's', ?)`).run(now);
  const audits: AuditRecord[] = [];
  const ctx: AdminContext = {
    config,
    db,
    fetchImpl,
    now: () => now,
    async requireAdmin() {},
    adminOf: () => admin,
    audit(req, who, action, target, detail = {}) {
      audits.push({ admin: who, action, target, detail });
      db.prepare('INSERT INTO audit_log (at, admin_id, action, target, detail, ip) VALUES (?, ?, ?, ?, ?, ?)')
        .run(now, who?.id ?? null, action, target, JSON.stringify(detail), req.ip);
    },
  };
  registerManage(app, ctx);
  return { app, db, config, account, admin, audits, calls, now: () => now, tick: (ms: number) => (now += ms) };
}

const signIn = async (app: FastifyInstance, code: string) => {
  const res = await inviteLogin(app, code);
  assert.equal(res.statusCode, 200, 'login');
  return `Bearer ${res.json().token}`;
};

const rt = (app: FastifyInstance, ticket: string, method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, headers: { 'x-api-key': ticket, 'content-type': 'application/json' }, payload: payload ? JSON.stringify(payload) : '' });

const ledgerSum = (db: ReturnType<typeof openDb>, accountId: number) =>
  (db.prepare('SELECT COALESCE(SUM(delta_ms), 0) AS total FROM wallet_ledger WHERE account_id = ?').get(accountId) as { total: number }).total;

test('catalog characters: seeded once, public list is enabled/sorted, ticket accepts cN and uploaded numeric ids', async () => {
  const { app, db, account, audits, now } = setup();
  assert.equal((await app.inject({ method: 'GET', url: '/api/catalog/characters' })).statusCode, 401);
  const auth = await signIn(app, account.inviteCode);
  const h = { authorization: auth };

  const initial = (await app.inject({ method: 'GET', url: '/api/catalog/characters', headers: h })).json();
  assert.deepEqual(initial, [{
    id: 'c1', name: '官方女主', prompt: '正面半身像，保持微笑', url: 'https://cdn.example/cat-1.jpg',
    width: 800, height: 1200, bytes: 12345, sort: 0,
  }]);

  // Re-opening the app does not seed a second time.
  buildApp({ config: makeConfig(), db, fetchImpl: (async () => new Response('{}')) as typeof fetch, now: () => now() });
  const adminList = (await app.inject({ method: 'GET', url: '/api/admin/characters' })).json();
  assert.equal(adminList.length, 1);
  assert.equal(adminList[0].enabled, true);

  // JSON create with a hosted URL, validation errors.
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/characters', payload: { name: '无链接' } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/characters', payload: { name: 'http', url: 'http://cdn.example/a.jpg' } })).statusCode, 400);
  const createdRes = await app.inject({
    method: 'POST', url: '/api/admin/characters',
    payload: { name: '官方男主', prompt: '都市男生', url: 'https://cdn.example/cat-2.jpg', width: 640, height: 960, bytes: 22222 },
  });
  assert.equal(createdRes.statusCode, 200);
  const created = createdRes.json();
  assert.equal(created.id, 2);
  assert.equal(created.enabled, true);
  assert.equal(created.sort, 1);

  // Raw image upload fills width/height/bytes from the file header.
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0, 0, 0, 13]), Buffer.from('IHDR'),
    Buffer.from([0, 0, 0x02, 0x00, 0, 0, 0x03, 0x00]), Buffer.from([8, 6, 0, 0, 0]),
  ]);
  const uploadedRes = await app.inject({
    method: 'POST', url: `/api/admin/characters?name=${encodeURIComponent('官方女主二')}&prompt=${encodeURIComponent('棚拍')}&sort=7`,
    headers: { 'content-type': 'image/png' }, payload: png,
  });
  assert.equal(uploadedRes.statusCode, 200);
  const uploaded = uploadedRes.json();
  assert.equal(uploaded.width, 512);
  assert.equal(uploaded.height, 768);
  assert.equal(uploaded.bytes, png.length);
  assert.equal(uploaded.sort, 7);
  assert.match(uploaded.url, new RegExp(`^https://${COS_HOST.replace(/\./g, '\\.')}/upload/admin/`));

  // Disable removes it from the public list and refuses tickets; numeric "1" still resolves only uploaded pictures.
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/admin/characters/1', payload: { enabled: false } })).json().enabled, false);
  assert.deepEqual(((await app.inject({ method: 'GET', url: '/api/catalog/characters', headers: h })).json()).map((c: { id: string }) => c.id), ['c2', 'c3']);
  const ticket = (payload?: object) => app.inject({
    method: 'POST', url: '/api/ticket', headers: { ...h, 'content-type': 'application/json' }, payload: payload ? JSON.stringify(payload) : '',
  });
  assert.equal((await ticket({ character: 'c1' })).statusCode, 404);
  assert.equal((await ticket({ character: 1 })).statusCode, 404, 'numeric id does not fall back to catalog id 1');
  assert.equal((await ticket({ character: 'one' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/admin/characters/1', payload: { enabled: true, prompt: '新提示词', sort: -2 } })).statusCode, 200);
  const publicNow = (await app.inject({ method: 'GET', url: '/api/catalog/characters', headers: h })).json();
  assert.equal(publicNow[0].id, 'c1');
  assert.equal(publicNow[0].prompt, '新提示词');

  // Official character ticket: refHash is sha256 of the catalog URL and the relay accepts only that URL.
  const catTicket = (await ticket({ character: 'c1' })).json();
  assert.equal(catTicket.scope, 'character');
  await rt(app, catTicket.ticket, 'POST', '/api/rt/session', { model: 'x2.1' });
  const relay = (url: string) => rt(app, catTicket.ticket, 'POST', '/api/rt/client-event/relay', {
    sessionId: 'sess-1', modelId: 'model-1', data: { params: { ref_image_path: url } },
  });
  assert.equal((await relay('https://cdn.example/cat-1.jpg')).statusCode, 200);
  assert.equal((await relay('https://cdn.example/cat-2.jpg')).statusCode, 400);
  assert.equal((await relay('https://cdn.example/coat.jpg')).statusCode, 400);
  assert.equal((await rt(app, catTicket.ticket, 'DELETE', '/api/rt/session/sess-1')).statusCode, 200);

  // A user-uploaded character with the same numeric id 1 still works, and the two id spaces never collide.
  const userCharId = recordImage(db, account.id, 'hash', now());
  markUploaded(db, userCharId, 'https://cos.example/mine-1.png', now());
  const userTicket = (await ticket({ character: 1 })).json();
  assert.equal(userTicket.scope, 'character');
  assert.equal((await rt(app, userTicket.ticket, 'POST', '/api/rt/session', { model: 'x2.1' })).statusCode, 200);
  const userRelay = (url: string) => rt(app, userTicket.ticket, 'POST', '/api/rt/client-event/relay', {
    sessionId: 'sess-2', modelId: 'model-2', data: { params: { ref_image_path: url } },
  });
  assert.equal((await userRelay('https://cos.example/mine-1.png')).statusCode, 200);
  assert.equal((await userRelay('https://cdn.example/cat-1.jpg')).statusCode, 400, 'user id 1 does not resolve to catalog id 1');
  assert.equal((await rt(app, userTicket.ticket, 'DELETE', '/api/rt/session/sess-2')).statusCode, 200);

  // Soft delete.
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/admin/characters/2' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/admin/characters/2' })).statusCode, 404);
  assert.equal((await ticket({ character: 'c2' })).statusCode, 404);
  assert.deepEqual(((await app.inject({ method: 'GET', url: '/api/admin/characters' })).json()).map((c: { id: number }) => c.id), [1, 3]);
  assert.ok(['character.create', 'character.update', 'character.delete'].every((a) => audits.some((x) => x.action === a)));
});

test('CHARACTERS config is validated and parsed', () => {
  const base = { TICKET_SECRET };
  assert.throws(() => loadConfig({ ...base, CHARACTERS: 'bad' }), /CHARACTERS item 1/);
  assert.throws(() => loadConfig({ ...base, CHARACTERS: 'x|http://a.example/1.jpg|1|2|3|p' }), /CHARACTERS item 1/);
  const parsed = loadConfig({ ...base, CHARACTERS: '甲|https://a.example/1.jpg|10|20|30|提示|带竖线' });
  assert.deepEqual(parsed.characters, [{ name: '甲', prompt: '提示|带竖线', url: 'https://a.example/1.jpg', width: 10, height: 20, bytes: 30 }]);
});

test('redeem codes and wallet ledger: generation, atomic redeem, errors, void, adjust, CLI top-up, consume, pagination', async () => {
  const { app, db, account, audits, now, tick } = setup({ balanceMs: 3_600_000 });
  const auth = await signIn(app, account.inviteCode);
  const h = { authorization: auth };

  // Opening balance is mirrored into the ledger.
  const initial = (await app.inject({ method: 'GET', url: '/api/me/ledger', headers: h })).json();
  assert.equal(initial.total, 1);
  assert.deepEqual(
    { kind: initial.items[0].kind, deltaMs: initial.items[0].deltaMs, balanceAfterMs: initial.items[0].balanceAfterMs, ref: initial.items[0].ref },
    { kind: 'adjust', deltaMs: 3_600_000, balanceAfterMs: 3_600_000, ref: 'account' },
  );

  // Validation.
  for (const bad of [
    {}, { hours: 1, minutes: 1 }, { amount_ms: 0 }, { hours: -1 }, { hours: 1, count: 0 }, { hours: 1, count: 501 },
    { hours: 1, extra: 1 }, { hours: 1, batch: 'b'.repeat(65) }, { hours: 1, note: 'n'.repeat(201) },
  ]) {
    assert.equal((await app.inject({ method: 'POST', url: '/api/admin/codes', payload: bad })).statusCode, 400, JSON.stringify(bad).slice(0, 60));
  }

  const genRes = await app.inject({ method: 'POST', url: '/api/admin/codes', payload: { hours: 1, count: 2, batch: 'VIP', note: '活动赠送' } });
  assert.equal(genRes.statusCode, 200);
  const gen = genRes.json();
  assert.equal(gen.count, 2);
  assert.equal(gen.amountMs, 3_600_000);
  assert.equal(gen.batch, 'VIP');
  assert.equal(gen.codes.length, 2);
  assert.equal(gen.items.length, 2);
  assert.equal(gen.items[0].code, gen.codes[0]);

  // Only hashes are stored; list responses never carry the plaintext.
  const stored = db.prepare('SELECT code_hash FROM redeem_code ORDER BY id ASC').all() as { code_hash: string }[];
  assert.equal(stored.length, 2);
  for (let i = 0; i < 2; i += 1) {
    assert.equal(stored[i]!.code_hash, createHash('sha256').update(gen.codes[i] as string).digest('hex'));
    assert.notEqual(stored[i]!.code_hash, gen.codes[i]);
  }
  const listRes = await app.inject({ method: 'GET', url: '/api/admin/codes' });
  assert.equal(listRes.statusCode, 200);
  assert.equal(listRes.json().length, 2);
  assert.ok(!listRes.body.includes(gen.codes[0]));
  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/codes?status=bogus' })).statusCode, 400);
  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/codes?status=unused&batch=VIP' })).json().length, 2);

  // Redeem once: credits balance, writes a redeem ledger row.
  assert.equal((await app.inject({ method: 'POST', url: '/api/redeem', payload: { code: gen.codes[0] } })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/redeem', headers: h, payload: { code: '' } })).statusCode, 400);
  const unknown = await app.inject({ method: 'POST', url: '/api/redeem', headers: h, payload: { code: 'avrc_does_not_exist' } });
  assert.equal(unknown.statusCode, 404);
  assert.equal(unknown.json().code, 'CODE_NOT_FOUND');
  assert.match(unknown.json().message, /不存在/);

  const redeemed = await app.inject({ method: 'POST', url: '/api/redeem', headers: h, payload: { code: `  ${gen.codes[0]}  ` } });
  assert.equal(redeemed.statusCode, 200);
  assert.deepEqual(redeemed.json(), { creditedMs: 3_600_000, balanceMs: 7_200_000, codeId: gen.items[0].id });
  assert.equal((db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(account.id) as { balance_ms: number }).balance_ms, 7_200_000);

  const again = await app.inject({ method: 'POST', url: '/api/redeem', headers: h, payload: { code: gen.codes[0] } });
  assert.equal(again.statusCode, 409);
  assert.equal(again.json().code, 'CODE_USED');
  assert.match(again.json().message, /已被使用/);

  // Void an unused code, then redeem refused; voiding twice or voiding a used code is a conflict.
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/codes/void', payload: { id: 999 } })).statusCode, 404);
  const voided = await app.inject({ method: 'POST', url: '/api/admin/codes/void', payload: { id: gen.items[1].id } });
  assert.equal(voided.statusCode, 200);
  assert.equal(voided.json().status, 'void');
  assert.equal(voided.json().voidedAt, now());
  const voidTry = await app.inject({ method: 'POST', url: '/api/redeem', headers: h, payload: { code: gen.codes[1] } });
  assert.equal(voidTry.statusCode, 409);
  assert.equal(voidTry.json().code, 'CODE_VOID');
  assert.match(voidTry.json().message, /已作废/);
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/codes/void', payload: { id: gen.items[1].id } })).statusCode, 409);
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/codes/void', payload: { id: gen.items[0].id } })).json().code, 'CODE_REDEEMED');

  // Ledger newest first: redeem then opening balance.
  const afterRedeem = (await app.inject({ method: 'GET', url: '/api/me/ledger', headers: h })).json();
  assert.equal(afterRedeem.total, 2);
  assert.deepEqual(
    { kind: afterRedeem.items[0].kind, deltaMs: afterRedeem.items[0].deltaMs, balanceAfterMs: afterRedeem.items[0].balanceAfterMs, ref: afterRedeem.items[0].ref },
    { kind: 'redeem', deltaMs: 3_600_000, balanceAfterMs: 7_200_000, ref: `code:${gen.items[0].id}` },
  );

  // Pagination and query validation.
  const page1 = (await app.inject({ method: 'GET', url: '/api/me/ledger?page=1&pageSize=1', headers: h })).json();
  assert.equal(page1.items.length, 1);
  assert.equal(page1.total, 2);
  assert.equal(page1.page, 1);
  assert.equal(page1.pageSize, 1);
  const page2 = (await app.inject({ method: 'GET', url: '/api/me/ledger?page=2&pageSize=1', headers: h })).json();
  assert.equal(page2.items[0].kind, 'adjust');
  assert.equal((await app.inject({ method: 'GET', url: '/api/me/ledger?page=0', headers: h })).statusCode, 400);
  assert.equal((await app.inject({ method: 'GET', url: '/api/me/ledger?pageSize=abc', headers: h })).statusCode, 400);
  assert.equal((await app.inject({ method: 'GET', url: '/api/me/ledger?pageSize=999', headers: h })).json().pageSize, 100);

  // Admin adjust (positive and clamped negative) writes `adjust` rows with the actual delta.
  const adjusted = await app.inject({ method: 'POST', url: `/api/admin/accounts/${account.id}/adjust`, payload: { hours: 1, reason: '补偿' } });
  assert.equal(adjusted.statusCode, 200);
  assert.equal(adjusted.json().balanceMs, 10_800_000);
  let ledger = (await app.inject({ method: 'GET', url: '/api/me/ledger', headers: h })).json();
  assert.deepEqual(
    { kind: ledger.items[0].kind, deltaMs: ledger.items[0].deltaMs, balanceAfterMs: ledger.items[0].balanceAfterMs, note: ledger.items[0].note, ref: ledger.items[0].ref },
    { kind: 'adjust', deltaMs: 3_600_000, balanceAfterMs: 10_800_000, note: '补偿', ref: 'admin' },
  );
  const floored = await app.inject({ method: 'POST', url: `/api/admin/accounts/${account.id}/adjust`, payload: { hours: -10, reason: '清零' } });
  assert.equal(floored.json().balanceMs, 0);
  ledger = (await app.inject({ method: 'GET', url: '/api/me/ledger', headers: h })).json();
  assert.equal(ledger.items[0].deltaMs, -10_800_000, 'clamped adjustment records the actual balance change');
  assert.equal(ledger.items[0].balanceAfterMs, 0);

  // CLI top-up goes through the same ledger (kind adjust, ref topup).
  topUp(db, account.id, 1_800_000, now(), '命令行充值');
  ledger = (await app.inject({ method: 'GET', url: '/api/me/ledger', headers: h })).json();
  assert.equal(ledger.items[0].kind, 'adjust');
  assert.equal(ledger.items[0].ref, 'topup');
  assert.equal(ledger.items[0].deltaMs, 1_800_000);
  assert.equal(ledger.items[0].balanceAfterMs, 1_800_000);

  // Heartbeat and close write consume rows and keep charging semantics unchanged.
  const ticket = (await app.inject({ method: 'POST', url: '/api/ticket', headers: h })).json().ticket as string;
  assert.equal((await rt(app, ticket, 'POST', '/api/rt/session', { model: 'x2.1' })).statusCode, 200);
  tick(30_000);
  assert.equal((await rt(app, ticket, 'PUT', '/api/rt/session/sess-1/heartbeat')).statusCode, 200);
  tick(20_000);
  assert.equal((await rt(app, ticket, 'DELETE', '/api/rt/session/sess-1')).statusCode, 200);
  const finalBalance = (db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(account.id) as { balance_ms: number }).balance_ms;
  assert.equal(finalBalance, 1_750_000);
  ledger = (await app.inject({ method: 'GET', url: '/api/me/ledger', headers: h })).json();
  const consumes = ledger.items.filter((i: { kind: string }) => i.kind === 'consume');
  assert.deepEqual(consumes.map((i: { deltaMs: number }) => i.deltaMs), [-20_000, -30_000]);
  assert.equal(consumes[0].balanceAfterMs, 1_750_000);
  assert.equal(ledger.items[0].kind, 'consume');
  assert.ok(consumes.every((i: { ref: string }) => i.ref.length > 0));
  assert.equal(ledgerSum(db, account.id), finalBalance, 'sum of ledger deltas equals the authoritative balance');
  assert.ok(['code.create', 'code.void', 'account.adjust'].every((a) => audits.some((x) => x.action === a)));
});

test('plans and orders: seeds, own-only visibility, cancel, admin confirm credits once and writes recharge ledger', async () => {
  const { app, db, account, audits } = setup({ balanceMs: 3_600_000 });
  const auth = await signIn(app, account.inviteCode);
  const h = { authorization: auth };

  assert.equal((await app.inject({ method: 'GET', url: '/api/plans' })).statusCode, 401);
  const plans = (await app.inject({ method: 'GET', url: '/api/plans', headers: h })).json();
  assert.equal(plans.length, 3);
  assert.deepEqual(plans.map((p: { name: string }) => p.name), ['1 小时体验版', '10 小时畅享版', '30 小时超值版']);
  assert.deepEqual(plans.map((p: { priceCents: number; baseMs: number; bonusMs: number; creditsMs: number }) =>
    [p.priceCents, p.baseMs, p.bonusMs, p.creditsMs]), [
    [990, 3_600_000, 0, 3_600_000],
    [8900, 36_000_000, 3_600_000, 39_600_000],
    [23900, 108_000_000, 10_800_000, 118_800_000],
  ]);
  assert.ok(plans.every((p: { enabled: boolean }) => p.enabled === true));

  // Admin plan CRUD: disabled plans disappear from the user list.
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/plans', payload: { name: '加班包', priceCents: 1990, baseMs: 7_200_000, bonusMs: 1_800_000 } })).statusCode, 200);
  const newPlan = (await app.inject({ method: 'POST', url: '/api/admin/plans', payload: { name: '临时包', priceCents: 100, baseMs: 3_600_000 } })).json();
  assert.equal(newPlan.creditsMs, 3_600_000);
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/admin/plans/${newPlan.id}`, payload: { enabled: false } })).json().enabled, false);
  assert.ok(!(await app.inject({ method: 'GET', url: '/api/plans', headers: h })).json().some((p: { id: number }) => p.id === newPlan.id));
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/admin/plans/${newPlan.id}`, payload: { name: '' } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/admin/plans/${newPlan.id}`, payload: { baseMs: 0, bonusMs: 0 } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/admin/plans/${newPlan.id}` })).statusCode, 200);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/admin/plans/${newPlan.id}` })).statusCode, 404);
  assert.ok(!(await app.inject({ method: 'GET', url: '/api/admin/plans' })).json().some((p: { id: number }) => p.id === newPlan.id));

  // Create pending order: exactly the documented response fields.
  assert.equal((await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: {} })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { planId: 99999 } })).json().code, 'NO_SUCH_PLAN');
  const createdRes = await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { planId: plans[1].id } });
  assert.equal(createdRes.statusCode, 200);
  const created = createdRes.json();
  assert.deepEqual(Object.keys(created).sort(), ['amountCents', 'creditsMs', 'orderNo', 'status']);
  assert.equal(created.amountCents, 8900);
  assert.equal(created.creditsMs, 39_600_000);
  assert.equal(created.status, 'pending');
  assert.match(created.orderNo, /^AV\d{14}[0-9A-F]{8}$/);
  const orderNo = created.orderNo as string;

  // Own-only listing and lookup.
  const ownList = (await app.inject({ method: 'GET', url: '/api/orders?page=1&pageSize=10', headers: h })).json();
  assert.equal(ownList.total, 1);
  assert.equal(ownList.items[0].orderNo, orderNo);
  assert.equal(ownList.items[0].planName, '10 小时畅享版');
  assert.equal((await app.inject({ method: 'GET', url: `/api/orders/${orderNo}`, headers: h })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/api/orders?page=0', headers: h })).statusCode, 400);

  const other = createAccount(db, 'other', 3_600_000, 1_800_000_000_000);
  const otherAuth = await signIn(app, other.inviteCode);
  const oh = { authorization: otherAuth };
  assert.equal((await app.inject({ method: 'GET', url: '/api/orders', headers: oh })).json().total, 0);
  assert.equal((await app.inject({ method: 'GET', url: `/api/orders/${orderNo}`, headers: oh })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: `/api/orders/${orderNo}/cancel`, headers: oh })).statusCode, 404);

  // Admin list shows the pending order; confirm credits, marks paid and writes recharge ledger.
  const adminOrders = (await app.inject({ method: 'GET', url: '/api/admin/orders?status=pending' })).json();
  assert.equal(adminOrders.length, 1);
  assert.equal(adminOrders[0].orderNo, orderNo);
  assert.equal(adminOrders[0].accountName, 'owner');
  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/orders?status=bogus' })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/orders/no-such/confirm', payload: {} })).statusCode, 404);
  const confirmedRes = await app.inject({ method: 'POST', url: `/api/admin/orders/${orderNo}/confirm`, payload: { note: '微信收款' } });
  assert.equal(confirmedRes.statusCode, 200);
  const confirmed = confirmedRes.json();
  assert.equal(confirmed.status, 'paid');
  assert.equal(confirmed.paidBy, 'boss');
  assert.equal(confirmed.note, '微信收款');
  assert.equal(typeof confirmed.paidAt, 'number');

  const ownerBalance = (db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(account.id) as { balance_ms: number }).balance_ms;
  assert.equal(ownerBalance, 3_600_000 + 39_600_000);
  const ownerAuth = h;
  let ledger = (await app.inject({ method: 'GET', url: '/api/me/ledger', headers: ownerAuth })).json();
  assert.deepEqual(
    { kind: ledger.items[0].kind, deltaMs: ledger.items[0].deltaMs, balanceAfterMs: ledger.items[0].balanceAfterMs, note: ledger.items[0].note, ref: ledger.items[0].ref },
    { kind: 'recharge', deltaMs: 39_600_000, balanceAfterMs: ownerBalance, note: '微信收款', ref: `order:${orderNo}` },
  );
  assert.equal(ledgerSum(db, account.id), ownerBalance);

  // Second confirm is refused and never credits twice; paid order cannot be cancelled.
  const second = await app.inject({ method: 'POST', url: `/api/admin/orders/${orderNo}/confirm` });
  assert.equal(second.statusCode, 409);
  assert.equal(second.json().code, 'ORDER_PAID');
  assert.equal((db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(account.id) as { balance_ms: number }).balance_ms, ownerBalance);
  assert.equal((await app.inject({ method: 'POST', url: `/api/orders/${orderNo}/cancel`, headers: h })).json().code, 'ORDER_PAID');
  assert.equal(((await app.inject({ method: 'GET', url: '/api/admin/orders' })).json() as { orderNo: string; status: string }[])
    .find((o) => o.orderNo === orderNo)!.status, 'paid');

  // Cancel a pending order; it can no longer be confirmed; cancelling twice is a conflict.
  const secondOrder = (await app.inject({ method: 'POST', url: '/api/orders', headers: h, payload: { planId: plans[0].id } })).json();
  const cancelledRes = await app.inject({ method: 'POST', url: `/api/orders/${secondOrder.orderNo}/cancel`, headers: h });
  assert.equal(cancelledRes.statusCode, 200);
  assert.equal(cancelledRes.json().status, 'cancelled');
  assert.equal((await app.inject({ method: 'POST', url: `/api/admin/orders/${secondOrder.orderNo}/confirm` })).json().code, 'ORDER_CANCELLED');
  assert.equal((await app.inject({ method: 'POST', url: `/api/orders/${secondOrder.orderNo}/cancel`, headers: h })).json().code, 'ORDER_CANCELLED');
  assert.equal((db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(account.id) as { balance_ms: number }).balance_ms, ownerBalance, 'cancelled order credits nothing');
  assert.ok(['plan.create', 'plan.update', 'plan.delete', 'order.confirm'].every((a) => audits.some((x) => x.action === a)));
});

test('rt sessions: list own unsettled sessions, close-stale settles only current account and returns closed count', async () => {
  const { app, db, account, tick } = setup({ balanceMs: 3_600_000 });
  const auth = await signIn(app, account.inviteCode);
  const h = { authorization: auth };
  assert.equal((await app.inject({ method: 'GET', url: '/api/rt/sessions' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/api/rt/sessions?status=open', headers: h })).json().length, 0);
  assert.equal((await app.inject({ method: 'GET', url: '/api/rt/sessions?status=bogus', headers: h })).statusCode, 400);

  const ticket = (await app.inject({ method: 'POST', url: '/api/ticket', headers: h })).json().ticket as string;
  assert.equal((await rt(app, ticket, 'POST', '/api/rt/session', { model: 'x2.1' })).statusCode, 200);
  tick(30_000);
  assert.equal((await rt(app, ticket, 'PUT', '/api/rt/session/sess-1/heartbeat')).statusCode, 200);

  const listed = (await app.inject({ method: 'GET', url: '/api/rt/sessions?status=open', headers: h })).json();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, 'sess-1');
  assert.equal(listed[0].state, 'open');
  assert.equal(listed[0].modelId, 'model-1');
  assert.equal(listed[0].chargedMs, 30_000);
  assert.equal(typeof listed[0].startedAt, 'number');
  assert.equal(typeof listed[0].lastHeartbeatAt, 'number');
  assert.equal(typeof listed[0].ticketId, 'string');
  // status=claimed excludes open sessions
  assert.equal((await app.inject({ method: 'GET', url: '/api/rt/sessions?status=claimed', headers: h })).json().length, 0);

  const other = createAccount(db, 'other', 3_600_000, 1_800_000_000_000);
  const otherAuth = await signIn(app, other.inviteCode);
  const oh = { authorization: otherAuth };
  assert.equal((await app.inject({ method: 'GET', url: '/api/rt/sessions?status=open', headers: oh })).json().length, 0);
  assert.equal((await app.inject({ method: 'POST', url: '/api/rt/sessions/close-stale', headers: oh })).json().closed, 0);
  assert.equal((db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(other.id) as { balance_ms: number }).balance_ms, 3_600_000);

  tick(20_000);
  const closed = await app.inject({ method: 'POST', url: '/api/rt/sessions/close-stale', headers: h });
  assert.equal(closed.statusCode, 200);
  assert.deepEqual(closed.json(), { closed: 1 });
  const balance = (db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(account.id) as { balance_ms: number }).balance_ms;
  assert.equal(balance, 3_600_000 - 50_000);
  assert.equal((await app.inject({ method: 'POST', url: '/api/rt/sessions/close-stale', headers: h })).json().closed, 0);
  assert.equal((await app.inject({ method: 'GET', url: '/api/rt/sessions?status=open', headers: h })).json().length, 0);

  // The closed session was settled through the existing revoke path: heartbeat now returns SESSION_REVOKED.
  const beat = await rt(app, ticket, 'PUT', '/api/rt/session/sess-1/heartbeat');
  assert.equal(beat.statusCode, 403);
  assert.equal(beat.json().code, 'SESSION_REVOKED');

  const ledger = (await app.inject({ method: 'GET', url: '/api/me/ledger', headers: h })).json();
  assert.deepEqual(ledger.items.filter((i: { kind: string }) => i.kind === 'consume').map((i: { deltaMs: number }) => i.deltaMs), [-20_000, -30_000]);
  assert.equal(ledgerSum(db, account.id), balance);
  assert.equal(sha256Hex('x').length, 64);
});
