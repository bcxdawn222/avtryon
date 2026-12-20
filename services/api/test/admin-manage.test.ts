import { inviteLogin, puzzle } from './login-fixture.ts';
import { AUDIT_ACTIONS } from '../src/admin/contract.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import Fastify, { type FastifyInstance } from 'fastify';
import { createAccount } from '../src/accounts.ts';
import { adminFail, type AdminContext, type AdminIdentity, type AuditDetail } from '../src/admin/context.ts';
import type {
  AccountRow, AuditAction, AuditEntry, CatalogGarment, CreatedAccount, Overview, ResetInvite, SessionList, SessionRow,
  Settings, UploadRow,
} from '../src/admin/contract.ts';
import { registerManage } from '../src/admin/manage.ts';
import { computePointsRate, samplePoints } from '../src/admin/points.ts';
import { buildApp } from '../src/app.ts';
import { STALE_MS } from '../src/book.ts';
import { markUploaded, recordImage } from '../src/character.ts';
import { loadConfig, type Config } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { addGarment } from '../src/garments.ts';

// W11 admin management routes + user-side disabled/revoked/catalog behaviors. Xmax and COS are faked.

const PERMANENT = 'uk-permanent-secret-9876';
const TEMPORARY = 'tk-temporary-test-key';
const TICKET_SECRET = 's'.repeat(32);
const UPSTREAM = 'https://up.example/v1';
const COS_HOST = 'bkt-1.cos.ap-shanghai.myqcloud.com';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('catalog garment png')]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('catalog garment jpg')]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x20, 0x00, 0x00, 0x00]), Buffer.from('WEBP'), Buffer.from('img')]);

const warnings: string[] = [];
const warnLog = { level: 'warn', stream: { write: (line: string) => void warnings.push(line) } };
afterEach(() => assert.deepEqual(warnings.splice(0), []));

type AuditRecord = { readonly admin: AdminIdentity | null; readonly action: AuditAction; readonly target: string; readonly detail: AuditDetail };
type UpstreamCall = { method: string; url: string; headers: Record<string, string>; body: unknown };

const makeConfig = (overrides: Record<string, string | undefined> = {}): Config => loadConfig({
  TICKET_SECRET,
  XMAX_API_KEY: PERMANENT,
  XMAX_API_BASE: UPSTREAM,
  ALLOWED_ORIGINS: 'https://app.avtryon',
  GARMENTS: '外套|https://cdn.example/coat.jpg,碎花连衣裙|https://cdn.example/dress.jpg,牛仔裤子|https://cdn.example/jeans.jpg',
  ...overrides,
});

function setup(options: {
  config?: Config;
  cosDown?: boolean;
  pointsBalance?: number | string | null;
  pointsStatus?: number;
  rejectAdmin?: boolean;
  onSessionCreate?: () => Promise<void>;
  onKey?: () => Response;
  onDelete?: (attempt: number) => Response;
  onStatus?: () => Response;
  onDeactivate?: () => Response;
  onBeat?: () => Response;
  sleep?: (ms: number) => Promise<void>;
} = {}) {
  const config = options.config ?? makeConfig();
  const db = openDb(':memory:');
  let now = new Date(2026, 11, 17, 14, 0, 0).getTime();
  let sessions = 0;
  let deleteAttempts = 0;
  const calls: UpstreamCall[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ method: init.method!, url, headers: (init.headers ?? {}) as Record<string, string>, body: init.body });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (init.method === 'DELETE' && options.onDelete) return options.onDelete(++deleteAttempts);
    if (url.endsWith('/inactive') && options.onDeactivate) return options.onDeactivate();
    if (url.endsWith('/heartbeat') && options.onBeat) return options.onBeat();
    if (url.endsWith('/status') && options.onStatus) return options.onStatus();
    if (url.endsWith('/points/balance')) {
      if (options.pointsBalance === null) return new Response('boom', { status: options.pointsStatus ?? 502 });
      return json({ success: true, data: { currentBalance: options.pointsBalance ?? '1200.5' } });
    }
    if (url.endsWith('/cos/sts')) {
      return json({ data: { credentials: { accessKeyId: 'AKID', secretAccessKey: 'SECRET', sessionToken: 'STS' }, bucket: 'bkt-1', region: 'ap-shanghai', prefix: 'upload/admin/' } });
    }
    if (url.startsWith(`https://${COS_HOST}/`)) return new Response(null, { status: options.cosDown ? 403 : 200 });
    if (url.endsWith('/temporary-api-key') && options.onKey) return options.onKey();
    if (url.endsWith('/temporary-api-key')) return json({ success: true, code: 200, data: { status: 'active', pointsLimit: 600, remainingPoints: 600, temporaryApiKey: TEMPORARY, expireTimestamp: Math.floor(now / 1000) + 900 } });
    if (url.endsWith('/session')) {
      if (options.onSessionCreate) await options.onSessionCreate();
      return json({ success: true, data: { sessionUid: `sess-${++sessions}`, modelUid: `model-${sessions}` } });
    }
    return json({ success: true });
  }) as typeof fetch;

  const app = buildApp({ puzzle, config, db, fetchImpl, now: () => now, sleep: options.sleep, logger: warnLog });
  const admin: AdminIdentity = { id: 1, name: 'boss' };
  db.prepare(`INSERT INTO admin_user (id, name, password_hash, totp_secret, created_at) VALUES (1, 'boss', 'h', 's', ?)`).run(now);
  const audits: AuditRecord[] = [];
  const ctx: AdminContext = {
    config,
    db,
    fetchImpl,
    now: () => now,
    async requireAdmin(_req, reply) {
      if (options.rejectAdmin) return adminFail(reply, 401, 'NOT_SIGNED_IN', '请先登录后台');
    },
    adminOf: () => admin,
    audit(req, who, action, target, detail = {}) {
      audits.push({ admin: who, action, target, detail });
      db.prepare('INSERT INTO audit_log (at, admin_id, action, target, detail, ip) VALUES (?, ?, ?, ?, ?, ?)')
        .run(now, who?.id ?? null, action, target, JSON.stringify(detail), req.ip);
    },
  };
  registerManage(app, ctx);
  return { app, db, ctx, calls, audits, now: () => now, setNow: (t: number) => (now = t), tick: (ms: number) => (now += ms) };
}

const signIn = async (app: FastifyInstance, code: string) => {
  const res = await inviteLogin(app, code);
  return { res, auth: res.statusCode === 200 ? `Bearer ${res.json().token}` : '' };
};

const rt = (app: FastifyInstance, ticket: string, method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, headers: { 'x-api-key': ticket, 'content-type': 'application/json' }, payload: payload ? JSON.stringify(payload) : '' });

test('every manage route enforces requireAdmin preHandler', async () => {
  const { app, audits } = setup({ rejectAdmin: true });
  const routes: Array<{ method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; url: string; payload?: object | Buffer; headers?: Record<string, string> }> = [
    { method: 'GET', url: '/api/admin/overview' },
    { method: 'GET', url: '/api/admin/accounts' },
    { method: 'POST', url: '/api/admin/accounts', payload: { name: 'a', hours: 1 } },
    { method: 'PATCH', url: '/api/admin/accounts/1', payload: { name: 'b' } },
    { method: 'POST', url: '/api/admin/accounts/1/adjust', payload: { hours: 1 } },
    { method: 'POST', url: '/api/admin/accounts/1/reset-invite' },
    { method: 'GET', url: '/api/admin/accounts/1/sessions' },
    { method: 'GET', url: '/api/admin/sessions' },
    { method: 'POST', url: '/api/admin/sessions/t1/revoke' },
    { method: 'GET', url: '/api/admin/garments' },
    { method: 'POST', url: '/api/admin/garments?name=x&kind=top', payload: PNG, headers: { 'content-type': 'image/png' } },
    { method: 'PATCH', url: '/api/admin/garments/1', payload: { name: 'y' } },
    { method: 'DELETE', url: '/api/admin/garments/1' },
    { method: 'GET', url: '/api/admin/characters' },
    { method: 'POST', url: '/api/admin/characters', payload: { name: 'a', url: 'https://a.example/1.jpg' } },
    { method: 'PATCH', url: '/api/admin/characters/1', payload: { name: 'b' } },
    { method: 'DELETE', url: '/api/admin/characters/1' },
    { method: 'GET', url: '/api/admin/plans' },
    { method: 'POST', url: '/api/admin/plans', payload: { name: 'p', priceCents: 1, baseMs: 1 } },
    { method: 'PATCH', url: '/api/admin/plans/1', payload: { name: 'q' } },
    { method: 'DELETE', url: '/api/admin/plans/1' },
    { method: 'GET', url: '/api/admin/orders' },
    { method: 'POST', url: '/api/admin/orders/AV1/confirm', payload: {} },
    { method: 'GET', url: '/api/admin/codes' },
    { method: 'POST', url: '/api/admin/codes', payload: { hours: 1 } },
    { method: 'POST', url: '/api/admin/codes/void', payload: { id: 1 } },
    { method: 'GET', url: '/api/admin/uploads' },
    { method: 'DELETE', url: '/api/admin/uploads/garment/1' },
    { method: 'GET', url: '/api/admin/audit' },
    { method: 'GET', url: '/api/admin/settings' },
  ];
  for (const r of routes) {
    const res = await app.inject(r);
    assert.equal(res.statusCode, 401, `${r.method} ${r.url} must reject when requireAdmin denies`);
    assert.equal(res.json().code, 'NOT_SIGNED_IN');
  }
  assert.equal(audits.length, 0);
});

test('accounts: create, list, update, adjust (floor 0), reset-invite, sessions, validation, and secret hygiene', async () => {
  const { app, audits } = setup();
  for (const bad of [
    { name: '', hours: 1 }, { name: '人'.repeat(31), hours: 1 }, { name: 'a', hours: 0 },
    { name: 'a', hours: 1001 }, { name: 'a', hours: 1, note: '注'.repeat(201) }, { name: 'a', hours: 1, extra: 1 },
  ]) {
    assert.equal((await app.inject({ method: 'POST', url: '/api/admin/accounts', payload: bad })).statusCode, 400);
  }

  const createdRes = await app.inject({ method: 'POST', url: '/api/admin/accounts', payload: { name: ' 小明 ', hours: 2, note: ' 试用账号 ' } });
  assert.equal(createdRes.statusCode, 200);
  const created = createdRes.json() as CreatedAccount;
  assert.equal(created.account.name, '小明');
  assert.equal(created.account.note, '试用账号');
  assert.equal(created.account.balanceMs, 7_200_000);
  assert.equal(created.account.disabled, false);
  assert.equal(created.account.live, false);
  assert.equal(created.account.lastUsedAt, null);
  assert.ok(created.inviteCode.length >= 8 && !createdRes.body.includes('invite_hash'));

  const listRes = await app.inject({ method: 'GET', url: '/api/admin/accounts' });
  assert.equal((listRes.json() as AccountRow[]).length, 1);
  assert.ok(!listRes.body.includes(created.inviteCode) && !listRes.body.includes('invite_hash'));

  assert.equal((await app.inject({ method: 'PATCH', url: '/api/admin/accounts/999', payload: { name: '新名' } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/admin/accounts/abc', payload: { name: '新名' } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/admin/accounts/${created.account.id}`, payload: {} })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/admin/accounts/${created.account.id}`, payload: { name: '' } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/admin/accounts/${created.account.id}`, payload: { disabled: 'yes' } })).statusCode, 400);
  const patched = (await app.inject({ method: 'PATCH', url: `/api/admin/accounts/${created.account.id}`, payload: { name: '大明', note: 'VIP' } })).json() as AccountRow;
  assert.equal(patched.name, '大明');
  assert.equal(patched.note, 'VIP');

  assert.equal((await app.inject({ method: 'POST', url: `/api/admin/accounts/${created.account.id}/adjust`, payload: { hours: 0 } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: `/api/admin/accounts/${created.account.id}/adjust`, payload: { hours: -1001 } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/accounts/999/adjust', payload: { hours: 1 } })).statusCode, 404);
  assert.equal(((await app.inject({ method: 'POST', url: `/api/admin/accounts/${created.account.id}/adjust`, payload: { hours: 1, reason: '加时' } })).json() as AccountRow).balanceMs, 10_800_000);
  assert.equal(((await app.inject({ method: 'POST', url: `/api/admin/accounts/${created.account.id}/adjust`, payload: { hours: -10, reason: '清零' } })).json() as AccountRow).balanceMs, 0);

  const firstLogin = await signIn(app, created.inviteCode);
  assert.equal((await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: firstLogin.auth } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/accounts/999/reset-invite' })).statusCode, 404);
  const { inviteCode: newCode } = (await app.inject({ method: 'POST', url: `/api/admin/accounts/${created.account.id}/reset-invite` })).json() as ResetInvite;
  assert.notEqual(newCode, created.inviteCode);
  assert.equal((await signIn(app, created.inviteCode)).res.statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: firstLogin.auth } })).statusCode, 401);
  assert.equal((await signIn(app, newCode)).res.statusCode, 200);

  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/accounts/999/sessions' })).statusCode, 404);
  assert.deepEqual((await app.inject({ method: 'GET', url: `/api/admin/accounts/${created.account.id}/sessions` })).json(), []);

  assert.deepEqual(audits.map((a) => a.action), ['account.create', 'account.update', 'account.adjust', 'account.adjust', 'account.reset_invite']);
  const auditBlob = JSON.stringify(audits);
  assert.ok(!auditBlob.includes(created.inviteCode) && !auditBlob.includes(newCode));
});

test('disabling an account blocks login (same 401), invalidates tokens/tickets, and revokes live sessions with upstream DELETE', async () => {
  const { app, calls, tick } = setup();
  const created = (await app.inject({ method: 'POST', url: '/api/admin/accounts', payload: { name: 'alice', hours: 1 } })).json() as CreatedAccount;
  const { auth } = await signIn(app, created.inviteCode);
  const ticket = (await app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: auth } })).json().ticket as string;
  assert.equal((await rt(app, ticket, 'POST', '/api/rt/session', { model: 'x2.1' })).statusCode, 200);
  tick(15_000);
  assert.equal(((await app.inject({ method: 'GET', url: '/api/admin/accounts' })).json() as AccountRow[])[0]!.live, true);

  const dis = (await app.inject({ method: 'PATCH', url: `/api/admin/accounts/${created.account.id}`, payload: { disabled: true } })).json() as AccountRow;
  assert.equal(dis.disabled, true);
  assert.equal(dis.live, false);
  assert.equal(dis.balanceMs, 3_600_000 - 15_000);

  const wrongLogin = await inviteLogin(app, 'wrong-code-1234');
  const disabledLogin = await inviteLogin(app, created.inviteCode);
  assert.equal(disabledLogin.statusCode, 401);
  assert.deepEqual(disabledLogin.json(), wrongLogin.json());

  for (const req of [
    { method: 'GET' as const, url: '/api/me' }, { method: 'GET' as const, url: '/api/me/usage' },
    { method: 'GET' as const, url: '/api/garments' }, { method: 'GET' as const, url: '/api/characters' },
    { method: 'POST' as const, url: '/api/ticket' },
  ]) {
    assert.equal((await app.inject({ ...req, headers: { authorization: auth } })).statusCode, 401);
  }

  const beat = await rt(app, ticket, 'PUT', '/api/rt/session/sess-1/heartbeat');
  assert.equal(beat.statusCode, 403);
  assert.deepEqual(beat.json(), { success: false, code: 'SESSION_REVOKED', message: '管理员已停止这次实时生成' });
  assert.equal(`${calls.at(-1)!.method} ${calls.at(-1)!.url} ${calls.at(-1)!.headers['X-Api-Key']}`, `DELETE ${UPSTREAM}/session/sess-1 ${TEMPORARY}`);

  assert.equal((await app.inject({ method: 'PATCH', url: `/api/admin/accounts/${created.account.id}`, payload: { disabled: false } })).statusCode, 200);
  assert.equal((await signIn(app, created.inviteCode)).res.statusCode, 200);
});

test('sessions: list live & recent, revoke settles time, next heartbeat and relay return 403 and send upstream DELETE', async () => {
  const { app, db, calls, audits, tick } = setup();
  const created = (await app.inject({ method: 'POST', url: '/api/admin/accounts', payload: { name: 'bob', hours: 1 } })).json() as CreatedAccount;
  const { auth } = await signIn(app, created.inviteCode);
  const ticket = (await app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: auth } })).json().ticket as string;
  assert.equal((await rt(app, ticket, 'POST', '/api/rt/session', { model: 'x2.1' })).statusCode, 200);
  tick(20_000);

  const list = (await app.inject({ method: 'GET', url: '/api/admin/sessions' })).json() as SessionList;
  assert.equal(list.live.length, 1);
  assert.equal(list.live[0]!.accountName, 'bob');
  const ticketId = list.live[0]!.ticketId;

  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/sessions/no-such/revoke' })).statusCode, 404);
  const revoked = (await app.inject({ method: 'POST', url: `/api/admin/sessions/${ticketId}/revoke` })).json() as SessionRow;
  assert.equal(revoked.state, 'closed');
  assert.equal(revoked.revoked, true);
  assert.equal(revoked.chargedMs, 20_000);
  assert.equal((db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(created.account.id) as { balance_ms: number }).balance_ms, 3_600_000 - 20_000);
  assert.equal((await app.inject({ method: 'POST', url: `/api/admin/sessions/${ticketId}/revoke` })).statusCode, 409);

  const beat = await rt(app, ticket, 'PUT', '/api/rt/session/sess-1/heartbeat');
  assert.equal(beat.statusCode, 403);
  assert.deepEqual(beat.json(), { success: false, code: 'SESSION_REVOKED', message: '管理员已停止这次实时生成' });
  assert.equal(`${calls.at(-1)!.method} ${calls.at(-1)!.url} ${calls.at(-1)!.headers['X-Api-Key']}`, `DELETE ${UPSTREAM}/session/sess-1 ${TEMPORARY}`);

  // Already confirmed cleaned on first 200 DELETE: subsequent relay gets 403 without another upstream DELETE
  const deleteCount = calls.filter((c) => c.method === 'DELETE').length;
  const relayRes = await rt(app, ticket, 'POST', '/api/rt/client-event/relay', { sessionId: 'sess-1', modelId: 'model-1', data: { event: 'ping' } });
  assert.equal(relayRes.statusCode, 403);
  assert.equal(relayRes.json().code, 'SESSION_REVOKED');
  assert.equal(calls.filter((c) => c.method === 'DELETE').length, deleteCount);

  const after = (await app.inject({ method: 'GET', url: '/api/admin/sessions' })).json() as SessionList;
  assert.equal(after.live.length, 0);
  assert.equal(after.recent[0]!.revoked, true);
  assert.equal(((await app.inject({ method: 'GET', url: `/api/admin/accounts/${created.account.id}/sessions` })).json() as SessionRow[])[0]!.ticketId, ticketId);
  assert.equal(audits.at(-1)!.action, 'session.revoke');
});

test('catalog garments: seeded once with guessed kind, admin CRUD, user list c<id>, and relay whitelist honors enabled/removed', async () => {
  const { app, db, audits } = setup();
  const initial = (await app.inject({ method: 'GET', url: '/api/admin/garments' })).json() as CatalogGarment[];
  assert.deepEqual(initial.map((g) => [g.name, g.kind, g.sort, g.enabled]), [
    ['外套', 'top', 0, true], ['碎花连衣裙', 'dress', 1, true], ['牛仔裤子', 'bottom', 2, true],
  ]);

  buildApp({ config: makeConfig(), db, fetchImpl: (async () => new Response('{}')) as typeof fetch, now: () => 1_800_000_000_000 });
  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/garments' })).json().length, 3);

  const user = createAccount(db, 'u1', 3_600_000, 1_800_000_000_000);
  const { auth } = await signIn(app, user.inviteCode);
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/garments', headers: { authorization: auth } })).json(), [
    { id: 'c1', name: '外套', url: 'https://cdn.example/coat.jpg', kind: 'top' },
    { id: 'c2', name: '碎花连衣裙', url: 'https://cdn.example/dress.jpg', kind: 'dress' },
    { id: 'c3', name: '牛仔裤子', url: 'https://cdn.example/jeans.jpg', kind: 'bottom' },
  ]);

  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/garments?name=&kind=top', headers: { 'content-type': 'image/png' }, payload: PNG })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/garments?name=西装&kind=hat', headers: { 'content-type': 'image/png' }, payload: PNG })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/garments?name=西装&kind=top', headers: { 'content-type': 'image/jpeg' }, payload: PNG })).statusCode, 415);

  const uploaded = (await app.inject({
    method: 'POST', url: `/api/admin/garments?name=${encodeURIComponent('黑西装')}&kind=top`,
    headers: { 'content-type': 'image/webp' }, payload: WEBP,
  })).json() as CatalogGarment;
  assert.match(uploaded.url, new RegExp(`^https://${COS_HOST.replace(/\./g, '\\.')}/upload/admin/`));
  assert.equal((await setup({ cosDown: true }).app.inject({
    method: 'POST', url: `/api/admin/garments?name=${encodeURIComponent('白衫')}&kind=top`, headers: { 'content-type': 'image/jpeg' }, payload: JPG,
  })).statusCode, 502);

  assert.equal((await app.inject({ method: 'PATCH', url: '/api/admin/garments/999', payload: { enabled: false } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/admin/garments/1', payload: {} })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/admin/garments/1', payload: { sort: 1.5 } })).statusCode, 400);
  assert.equal(((await app.inject({ method: 'PATCH', url: '/api/admin/garments/1', payload: { enabled: false } })).json() as CatalogGarment).enabled, false);
  await app.inject({ method: 'PATCH', url: `/api/admin/garments/${uploaded.id}`, payload: { name: '藏青西装', kind: 'dress', sort: -1 } });

  assert.deepEqual(((await app.inject({ method: 'GET', url: '/api/admin/garments' })).json() as CatalogGarment[]).map((g) => g.name), ['藏青西装', '外套', '碎花连衣裙', '牛仔裤子']);
  assert.deepEqual(((await app.inject({ method: 'GET', url: '/api/garments', headers: { authorization: auth } })).json() as Array<{ name: string }>).map((g) => g.name), ['藏青西装', '碎花连衣裙', '牛仔裤子']);

  const ticket = (await app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: auth } })).json().ticket as string;
  await rt(app, ticket, 'POST', '/api/rt/session', { model: 'x2.1' });
  const relayUrl = (url: string) => rt(app, ticket, 'POST', '/api/rt/client-event/relay', { sessionId: 'sess-1', modelId: 'model-1', data: { params: { ref_image_path: url } } });
  assert.equal((await relayUrl(uploaded.url)).statusCode, 200);
  assert.equal((await relayUrl('https://cdn.example/dress.jpg')).statusCode, 200);
  assert.equal((await relayUrl('https://cdn.example/coat.jpg')).statusCode, 400, 'disabled catalog garment rejected by relay');

  assert.equal((await app.inject({ method: 'DELETE', url: '/api/admin/garments/2' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/admin/garments/2' })).statusCode, 404);
  assert.equal((await relayUrl('https://cdn.example/dress.jpg')).statusCode, 400);

  for (const id of [1, 3, uploaded.id]) assert.equal((await app.inject({ method: 'DELETE', url: `/api/admin/garments/${id}` })).statusCode, 200);
  buildApp({ config: makeConfig(), db, fetchImpl: (async () => new Response('{}')) as typeof fetch, now: () => 1_800_000_000_000 });
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/admin/garments' })).json(), []);
  assert.ok(['garment.create', 'garment.update', 'garment.delete'].every((act) => audits.some((a) => a.action === act)));
});

test('user uploads: list with filters (accountId, kind, removed) and soft-delete', async () => {
  const { app, db, audits, now } = setup();
  const a1 = createAccount(db, 'alice', 3_600_000, now());
  const a2 = createAccount(db, 'bob', 3_600_000, now());
  addGarment(db, a1.id, { name: '白衬衫', kind: 'top', url: 'https://cos.example/g1.png', imageSha256: 'h1', now: now() + 100 });
  const c1 = recordImage(db, a1.id, 'ch1', now() + 200);
  markUploaded(db, c1, 'https://cos.example/c1.png', now() + 200);
  recordImage(db, a1.id, 'ch-fail', now() + 250);
  addGarment(db, a2.id, { name: '黑裙', kind: 'dress', url: 'https://cos.example/g2.png', imageSha256: 'h2', now: now() + 300 });

  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/uploads?accountId=abc' })).statusCode, 400);
  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/uploads?kind=other' })).statusCode, 400);
  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/uploads?removed=2' })).statusCode, 400);

  const all = (await app.inject({ method: 'GET', url: '/api/admin/uploads' })).json() as UploadRow[];
  assert.deepEqual(all.map((u) => [u.kind, u.accountName, u.name, u.removed]), [
    ['garment', 'bob', '黑裙', false], ['character', 'alice', `人物图 #${c1}`, false], ['garment', 'alice', '白衬衫', false],
  ]);
  const aliceChars = (await app.inject({ method: 'GET', url: `/api/admin/uploads?accountId=${a1.id}&kind=character` })).json() as UploadRow[];
  assert.deepEqual(aliceChars.map((u) => u.url), ['https://cos.example/c1.png']);

  assert.equal((await app.inject({ method: 'DELETE', url: '/api/admin/uploads/other/1' })).statusCode, 400);
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/admin/uploads/garment/999' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/admin/uploads/garment/1' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/admin/uploads/garment/1' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/admin/uploads/character/${c1}` })).statusCode, 200);

  assert.deepEqual(((await app.inject({ method: 'GET', url: '/api/admin/uploads?removed=0' })).json() as UploadRow[]).map((u) => u.name), ['黑裙']);
  assert.equal(((await app.inject({ method: 'GET', url: '/api/admin/uploads?removed=1' })).json() as UploadRow[]).length, 2);
  assert.deepEqual(audits.map((a) => a.action), ['upload.remove', 'upload.remove']);
});

test('points rate calculation skips recharge intervals and sampler prunes > 30d snapshots', async () => {
  const h = 3_600_000;
  assert.equal(computePointsRate([]), null);
  assert.equal(computePointsRate([{ at: 0, balance: 1000 }]), null);
  assert.equal(computePointsRate([{ at: 0, balance: 1000 }, { at: h, balance: 900 }, { at: 2 * h, balance: 800 }]), 100);
  assert.equal(computePointsRate([{ at: 0, balance: 500 }, { at: h, balance: 400 }, { at: 2 * h, balance: 1400 }, { at: 3 * h, balance: 1200 }]), 150);
  assert.equal(computePointsRate([{ at: 0, balance: 100 }, { at: h, balance: 600 }]), null);
  assert.equal(computePointsRate([{ at: 0, balance: 500 }, { at: 2 * h, balance: 500 }]), 0);

  const { db, ctx, calls, now } = setup({ pointsBalance: '987.5' });
  db.prepare('INSERT INTO points_snapshot (at, balance) VALUES (?, ?)').run(now() - 31 * 86_400_000, 5000);
  db.prepare('INSERT INTO points_snapshot (at, balance) VALUES (?, ?)').run(now() - 29 * 86_400_000, 4000);
  assert.equal(await samplePoints(ctx), 987.5);
  assert.equal(calls.at(-1)!.url, `${UPSTREAM}/points/balance`);
  assert.equal(calls.at(-1)!.headers['X-Api-Key'], PERMANENT);
  const rows = db.prepare('SELECT balance FROM points_snapshot ORDER BY at ASC').all() as { balance: number }[];
  assert.deepEqual(rows.map((r) => r.balance), [4000, 987.5]);
  assert.equal(await samplePoints(setup({ pointsBalance: null }).ctx), null);
});

test('overview, audit list, settings, and bare registerManage', async () => {
  const downOv = (await setup({ pointsBalance: null }).app.inject({ method: 'GET', url: '/api/admin/overview' })).json() as Overview;
  assert.equal(downOv.pointsBalance, null);
  assert.equal(downOv.hoursLeft, null);
  assert.equal(((await setup({ pointsBalance: 800 }).app.inject({ method: 'GET', url: '/api/admin/overview' })).json() as Overview).pointsBalance, 800);

  const { app, db, now } = setup();
  const t = now();
  const h = 3_600_000;
  for (const [at, bal] of [[t - 8 * 86_400_000, 9999], [t - 48 * h, 2000], [t - 3 * h, 500], [t - 2 * h, 400], [t - h, 800], [t, 600]] as const) {
    db.prepare('INSERT INTO points_snapshot (at, balance) VALUES (?, ?)').run(at, bal);
  }
  const a1 = createAccount(db, 'a1', 3_600_000, t);
  const a2 = createAccount(db, 'a2', 3_600_000, t);
  db.prepare('UPDATE account SET disabled_at = ? WHERE id = ?').run(t, a2.id);
  db.prepare(`INSERT INTO session (ticket_id, account_id, state, claimed_at, started_at, last_beat_at, charged_ms) VALUES ('s-today', ?, 'open', ?, ?, ?, 10000)`).run(a1.id, t - 60_000, t - 60_000, t - 50_000);
  db.prepare(`INSERT INTO session (ticket_id, account_id, state, claimed_at, started_at, last_beat_at, closed_at, charged_ms) VALUES ('s-yest', ?, 'closed', ?, ?, ?, ?, 30000)`).run(a1.id, t - 30 * h, t - 30 * h, t - 30 * h + 30_000, t - 30 * h + 30_000);
  db.prepare(`INSERT INTO session (ticket_id, account_id, state, claimed_at, started_at, last_beat_at, closed_at, charged_ms) VALUES ('s-old', ?, 'closed', ?, ?, ?, ?, 99000)`).run(a1.id, t - 10 * 86_400_000, t - 10 * 86_400_000, t - 10 * 86_400_000, t - 10 * 86_400_000);
  for (let i = 1; i <= 12; i += 1) {
    db.prepare('INSERT INTO audit_log (at, admin_id, action, target, detail, ip) VALUES (?, 1, ?, ?, ?, ?)').run(t + i, 'account.update', String(i), JSON.stringify({ step: i }), '127.0.0.1');
  }
  db.prepare('INSERT INTO audit_log (at, admin_id, action, target, detail, ip) VALUES (?, NULL, ?, ?, ?, ?)').run(t + 99, 'admin.login_failed', 'boss', '{}', '10.0.0.2');

  const ov = (await app.inject({ method: 'GET', url: '/api/admin/overview' })).json() as Overview;
  assert.equal(ov.pointsBalance, 600);
  assert.equal(ov.pointsPerHour, 150);
  assert.equal(ov.hoursLeft, 4);
  assert.equal(ov.pointsHistory.length, 5);
  assert.equal(ov.liveSessions, 1);
  assert.equal(ov.usedTodayMs, 10_000);
  assert.equal(ov.used7dMs, 40_000);
  assert.deepEqual(ov.accounts, { total: 2, disabled: 1 });
  assert.equal(ov.recentAudit.length, 10);
  assert.equal(ov.recentAudit[0]!.admin, null);

  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/audit?action=bogus' })).statusCode, 400);
  for (const action of AUDIT_ACTIONS) {
    assert.equal((await app.inject({ method: 'GET', url: `/api/admin/audit?action=${action}` })).statusCode, 200, `filter by ${action}`);
  }
  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/audit?limit=0' })).statusCode, 400);
  const filtered = (await app.inject({ method: 'GET', url: '/api/admin/audit?action=admin.login_failed&limit=999' })).json() as AuditEntry[];
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]!.action, 'admin.login_failed');

  const settingsRes = await app.inject({ method: 'GET', url: '/api/admin/settings' });
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  assert.deepEqual(settingsRes.json() as Settings, {
    model: 'x2.1', keyExpireSeconds: 900, keyPointsLimit: 600, xmaxHost: 'up.example', xmaxKeyLast4: '9876', version: pkg.version,
  });
  assert.ok(!settingsRes.body.includes(PERMANENT) && !settingsRes.body.includes(TICKET_SECRET));
  const noKey = (await setup({ config: makeConfig({ XMAX_API_KEY: '', XMAX_API_BASE: '' }) }).app.inject({ method: 'GET', url: '/api/admin/settings' })).json() as Settings;
  assert.equal(noKey.xmaxHost, '');
  assert.equal(noKey.xmaxKeyLast4, null);

  const bare = Fastify({ logger: warnLog });
  registerManage(bare, {
    config: makeConfig(), db: openDb(':memory:'), fetchImpl: (async () => new Response('{}')) as typeof fetch,
    now: () => t, async requireAdmin() {}, adminOf: () => ({ id: 1, name: 'boss' }), audit() {},
  });
  assert.equal((await bare.inject({ method: 'POST', url: '/api/admin/garments?name=x&kind=top', headers: { 'content-type': 'image/png' }, payload: Buffer.from('not-png') })).statusCode, 415);
});

test('revoke or disable during delayed upstream session create sends one upstream DELETE and returns 403', async () => {
  for (const mode of ['revoke', 'disable'] as const) {
    let enteredCreate!: () => void;
    let releaseCreate!: () => void;
    const createdStarted = new Promise<void>((r) => (enteredCreate = r));
    const createGate = new Promise<void>((r) => (releaseCreate = r));
    const { app, calls } = setup({
      onSessionCreate: async () => {
        enteredCreate();
        await createGate;
      },
    });
    const created = (await app.inject({ method: 'POST', url: '/api/admin/accounts', payload: { name: mode, hours: 1 } })).json() as CreatedAccount;
    const { auth } = await signIn(app, created.inviteCode);
    const ticket = (await app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: auth } })).json().ticket as string;

    const createPromise = rt(app, ticket, 'POST', '/api/rt/session', { model: 'x2.1' });
    await createdStarted;
    if (mode === 'revoke') {
      const live = ((await app.inject({ method: 'GET', url: '/api/admin/sessions' })).json() as SessionList).live;
      assert.equal(live.length, 1);
      assert.equal((await app.inject({ method: 'POST', url: `/api/admin/sessions/${live[0]!.ticketId}/revoke` })).statusCode, 200);
    } else {
      assert.equal((await app.inject({ method: 'PATCH', url: `/api/admin/accounts/${created.account.id}`, payload: { disabled: true } })).statusCode, 200);
    }
    releaseCreate();

    const createRes = await createPromise;
    assert.equal(createRes.statusCode, 403);
    assert.deepEqual(createRes.json(), { success: false, code: 'SESSION_REVOKED', message: '管理员已停止这次实时生成' });
    const deletes = calls.filter((c) => c.method === 'DELETE');
    assert.equal(deletes.length, 1);
    assert.equal(deletes[0]!.url, `${UPSTREAM}/session/sess-1`);
    assert.equal(deletes[0]!.headers['X-Api-Key'], TEMPORARY);
  }

  // Bind failure whose first DELETE returns 503 retries automatically (1s backoff -> 204) with no further client request
  let entered!: () => void;
  let release!: () => void;
  let cleaned!: () => void;
  const started = new Promise<void>((r) => (entered = r));
  const gate = new Promise<void>((r) => (release = r));
  const retryDone = new Promise<void>((r) => (cleaned = r));
  const sleeps: number[] = [];
  const retryCtx = setup({
    sleep: async (ms) => void sleeps.push(ms),
    onSessionCreate: async () => { entered(); await gate; },
    onDelete: (attempt) => {
      if (attempt === 1) return new Response('', { status: 503 });
      cleaned();
      return new Response(null, { status: 204 });
    },
  });
  const acc = (await retryCtx.app.inject({ method: 'POST', url: '/api/admin/accounts', payload: { name: 'retry', hours: 1 } })).json() as CreatedAccount;
  const auth = (await signIn(retryCtx.app, acc.inviteCode)).auth;
  const t = (await retryCtx.app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: auth } })).json().ticket as string;
  const p = rt(retryCtx.app, t, 'POST', '/api/rt/session', { model: 'x2.1' });
  await started;
  await retryCtx.app.inject({ method: 'PATCH', url: `/api/admin/accounts/${acc.account.id}`, payload: { disabled: true } });
  release();
  assert.equal((await p).statusCode, 403);
  await retryDone;
  assert.equal(retryCtx.calls.filter((c) => c.method === 'DELETE').length, 2);
  assert.deepEqual(sleeps, [1000]);
});

test('stale sessions (> 90s silent): admin list & overview show closed, revoke/disable charge nothing extra', async () => {
  // Case 1: list and overview sweep stale session, revoke returns 409 with no extra charge
  const s1 = setup();
  const a1 = (await s1.app.inject({ method: 'POST', url: '/api/admin/accounts', payload: { name: 'stale1', hours: 1 } })).json() as CreatedAccount;
  const auth1 = (await signIn(s1.app, a1.inviteCode)).auth;
  const t1 = (await s1.app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: auth1 } })).json().ticket as string;
  await rt(s1.app, t1, 'POST', '/api/rt/session', { model: 'x2.1' });
  s1.tick(10_000);
  await rt(s1.app, t1, 'PUT', '/api/rt/session/sess-1/heartbeat');
  const lastBeat = s1.now();
  s1.tick(STALE_MS + 1);

  const list = (await s1.app.inject({ method: 'GET', url: '/api/admin/sessions' })).json() as SessionList;
  assert.equal(list.live.length, 0);
  assert.equal(list.recent[0]!.state, 'closed');
  assert.equal(list.recent[0]!.closedAt, lastBeat);
  assert.equal(list.recent[0]!.chargedMs, 10_000);
  assert.equal(((await s1.app.inject({ method: 'GET', url: '/api/admin/overview' })).json() as Overview).liveSessions, 0);
  assert.equal((await s1.app.inject({ method: 'POST', url: `/api/admin/sessions/${list.recent[0]!.ticketId}/revoke` })).statusCode, 409);
  assert.equal((s1.db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(a1.account.id) as { balance_ms: number }).balance_ms, 3_600_000 - 10_000);

  // Case 2: direct revoke and direct disable without calling GET /sessions first also sweep and charge nothing extra
  for (const mode of ['revoke', 'disable'] as const) {
    const sx = setup();
    const ax = (await sx.app.inject({ method: 'POST', url: '/api/admin/accounts', payload: { name: mode, hours: 1 } })).json() as CreatedAccount;
    const authx = (await signIn(sx.app, ax.inviteCode)).auth;
    const tx = (await sx.app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: authx } })).json().ticket as string;
    await rt(sx.app, tx, 'POST', '/api/rt/session', { model: 'x2.1' });
    const tid = (sx.db.prepare('SELECT ticket_id FROM session').get() as { ticket_id: string }).ticket_id;
    sx.tick(5_000);
    await rt(sx.app, tx, 'PUT', '/api/rt/session/sess-1/heartbeat');
    sx.tick(STALE_MS + 1);
    if (mode === 'revoke') {
      assert.equal((await sx.app.inject({ method: 'POST', url: `/api/admin/sessions/${tid}/revoke` })).statusCode, 409);
    } else {
      assert.equal((await sx.app.inject({ method: 'PATCH', url: `/api/admin/accounts/${ax.account.id}`, payload: { disabled: true } })).statusCode, 200);
    }
    assert.equal((sx.db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(ax.account.id) as { balance_ms: number }).balance_ms, 3_600_000 - 5_000);
  }
});

test('overview pointsBalance is null when snapshot is stale (> 15 min) and Xmax returns 503', async () => {
  const { app, db, now } = setup({ pointsBalance: null, pointsStatus: 503 });
  const twoDaysAgo = now() - 2 * 86_400_000;
  db.prepare('INSERT INTO points_snapshot (at, balance) VALUES (?, ?)').run(twoDaysAgo, 1500);

  const ov = (await app.inject({ method: 'GET', url: '/api/admin/overview' })).json() as Overview;
  assert.equal(ov.pointsBalance, null, '2-day-old snapshot must not be shown as current balance');
  assert.equal(ov.hoursLeft, null);
  assert.deepEqual(ov.pointsHistory, [{ at: twoDaysAgo, balance: 1500 }]);

  // When a snapshot is < 15 min old, it is used directly without hitting Xmax
  db.prepare('INSERT INTO points_snapshot (at, balance) VALUES (?, ?)').run(now() - 5 * 60_000, 1450);
  const ovFresh = (await app.inject({ method: 'GET', url: '/api/admin/overview' })).json() as Overview;
  assert.equal(ovFresh.pointsBalance, 1450);
});

test('minute allocations reconcile with the user ledger, reject stale submissions and protect live time', async t => {
  const { app, db, audits, tick } = setup();
  t.after(async () => { await app.close(); db.close(); });
  const created = (await app.inject({ method: 'POST', url: '/api/admin/accounts', payload: { name: 'minutes', hours: 1 / 60 } })).json();
  const { auth } = await signIn(app, created.inviteCode);
  const headers = { authorization: auth };
  const adjust = (hours: number, expectedBalanceMs?: number) => app.inject({ method: 'POST',
    url: `/api/admin/accounts/${created.account.id}/adjust`, payload: { hours, expectedBalanceMs } });
  assert.equal((await adjust(0.00000001)).statusCode, 400);
  const pair = await Promise.all([adjust(7 / 60, 60000), adjust(7 / 60, 60000)]);
  assert.deepEqual(pair.map(r => r.statusCode).sort(), [200, 409]);
  assert.equal((await adjust(-2 / 60, 480000)).json().balanceMs, 360000);
  const key = (await app.inject({ method: 'POST', url: '/api/ticket', headers })).json().ticket;
  assert.equal((await rt(app, key, 'POST', '/api/rt/session', { model: 'x2.1' })).statusCode, 200);
  tick(1250);
  assert.equal((await adjust(-1)).json().code, 'TIME_RESERVED');
  assert.equal((await rt(app, key, 'DELETE', '/api/rt/session/sess-1')).statusCode, 200);
  assert.equal((await adjust(-1)).json().balanceMs, 0);
  assert.equal(audits.at(-1)?.detail.deltaMs, -358750);
  const ledger = (await app.inject({ method: 'GET', url: '/api/me/ledger', headers })).json();
  assert.deepEqual(ledger.items.map((r: { deltaMs: number }) => r.deltaMs), [-358750, -1250, -120000, 420000, 60000]);
});

test('unconfirmed stop freezes new tickets, pre-issued starts and withdrawals until acknowledged', async t => {
  let finish!: () => void;
  const wait = new Promise<void>(resolve => { finish = resolve; });
  const { app, db, calls, tick } = setup({ onDelete: n => new Response(null, { status: n < 3 ? 503 : 204 }), sleep: () => wait });
  t.after(async () => { finish(); await app.close(); db.close(); });
  const account = createAccount(db, 'pending', 180000, Date.now());
  const { auth } = await signIn(app, account.inviteCode);
  const headers = { authorization: auth };
  const issue = () => app.inject({ method: 'POST', url: '/api/ticket', headers });
  const key = (await issue()).json().ticket;
  const spare = (await issue()).json().ticket;
  const open = (token: string) => rt(app, token, 'POST', '/api/rt/session', { model: 'x2.1' });
  assert.equal((await open(key)).statusCode, 200);
  tick(2500);
  assert.equal((await rt(app, key, 'DELETE', '/api/rt/session/sess-1')).statusCode, 503);
  const usage = async () => (await app.inject({ method: 'GET', url: '/api/me/usage', headers })).json();
  assert.equal((await usage()).stopPending, true);
  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/accounts' })).json()[0].stopPending, true);
  assert.equal((await issue()).json().code, 'STOP_PENDING');
  assert.equal((await open(spare)).statusCode, 409);
  const adjust = () => app.inject({ method: 'POST', url: `/api/admin/accounts/${account.id}/adjust`, payload: { hours: -1 / 60 } });
  assert.equal((await adjust()).json().code, 'TIME_RESERVED');
  assert.equal((await usage()).balanceMs, 177500);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 3);
  assert.equal((await usage()).stopPending, undefined);
  assert.equal((await adjust()).json().balanceMs, 117500);
  assert.equal((await open(spare)).statusCode, 200);
});

test('uncertain session creation remains reserved, without charging an unconfirmed start', async t => {
  const { app, db, tick, calls } = setup({ onSessionCreate: async () => { throw new Error('timeout'); },
    onDeactivate: () => Response.json({ success: true, code: 200, data: { temporaryApiKey: TEMPORARY, status: 'inactive' } }) });
  t.after(async () => { await app.close(); db.close(); });
  const account = createAccount(db, 'uncertain', 180000, Date.now());
  const { auth } = await signIn(app, account.inviteCode);
  const headers = { authorization: auth };
  const issue = () => app.inject({ method: 'POST', url: '/api/ticket', headers });
  const key = (await issue()).json().ticket;
  assert.equal((await rt(app, key, 'POST', '/api/rt/session', { model: 'x2.1' })).statusCode, 502);
  assert.equal(calls.at(-1)?.method, 'PUT');
  assert.ok(calls.at(-1)?.url === `${UPSTREAM}/temporary-api-key/${TEMPORARY}/inactive`);
  assert.ok(calls.at(-1)?.headers['X-Api-Key'] === PERMANENT);
  tick(2 * STALE_MS);
  assert.equal((await issue()).json().code, 'STOP_PENDING');
  assert.equal(db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(account.id)?.balance_ms, 180000);
});

test('server checks the pending session ID and records terminal credit without a second debit', async t => {
  let code = 200;
  let sessionUid = 'unrelated';
  let status = 'CLOSED';
  const { app, db, calls, now } = setup({ onStatus: () => Response.json({ success: true, code, data: { sessionUid, status, consumedCredit: 7 } }) });
  t.after(async () => { await app.close(); db.close(); });
  const account = createAccount(db, 'reconcile', 123000, now());
  const { auth } = await signIn(app, account.inviteCode);
  db.prepare(`INSERT INTO session (ticket_id, account_id, state, claimed_at, xmax_session_id, closed_at, charged_ms, stop_pending)
    VALUES ('old', ?, 'closed', ?, 'own', ?, 3000, 1)`).run(account.id, now() - 3000, now());
  const issue = () => app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: auth } });
  assert.equal((await issue()).json().code, 'STOP_PENDING');
  sessionUid = 'own';
  status = 'ACTIVE';
  assert.equal((await issue()).json().code, 'STOP_PENDING');
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);
  status = 'TIMEOUT';
  code = 503;
  assert.equal((await issue()).json().code, 'STOP_PENDING');
  code = 200;
  assert.equal((await issue()).statusCode, 200);
  const row = db.prepare('SELECT upstream_credit, charged_ms, stop_pending FROM session').get();
  assert.equal(row?.upstream_credit, 7);
  assert.equal(row?.charged_ms, 3000);
  assert.equal(row?.stop_pending, 0);
  assert.equal(db.prepare('SELECT balance_ms FROM account').get()?.balance_ms, 123000);
  const request = calls.at(-1)?.body;
  assert.ok(typeof request === 'string');
  assert.deepEqual(JSON.parse(request), { expireSeconds: 900, pointsLimit: 600, temporaryApiKeySessionLimit: 1 });
});

test('an unpriced model cannot issue a ticket', async t => {
  const { app, db, calls, now } = setup({ config: makeConfig({ XMAX_MODEL: 'unpriced' }) });
  t.after(async () => { await app.close(); db.close(); });
  const { auth } = await signIn(app, createAccount(db, 'unpriced', 120000, now()).inviteCode);
  assert.equal((await app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: auth } })).json().code, 'UNPRICED_MODEL');
  assert.deepEqual(calls, []);
});

test('the balance and ledger roll back together if adjustment audit fails', async t => {
  const { app, db, ctx, now } = setup();
  t.after(async () => { await app.close(); db.close(); });
  const account = createAccount(db, 'atomic', 120000, now());
  ctx.audit = () => { throw new Error('audit unavailable'); };
  const reply = await app.inject({ method: 'POST', url: `/api/admin/accounts/${account.id}/adjust`, payload: { hours: 1 } });
  assert.equal(reply.statusCode, 500);
  assert.equal(db.prepare('SELECT balance_ms FROM account').get()?.balance_ms, 120000);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wallet_ledger').get()?.n, 1);
});

test('opening credit and account roll back when admin audit is unavailable', async t => {
  const { app, db, ctx } = setup();
  t.after(async () => { await app.close(); db.close(); });
  ctx.audit = () => { throw new Error('audit unavailable'); };
  const result = await app.inject({ method: 'POST', url: '/api/admin/accounts', payload: { name: 'atomic', hours: 0.5 } });
  assert.equal(result.statusCode, 500);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM account').get()?.n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wallet_ledger').get()?.n, 0);
});

test('upstream quota rejection stops billing immediately without another client heartbeat', async t => {
  const { app, db, tick, now, calls } = setup({ onBeat: () => Response.json({ success: false, code: 46019 }) });
  t.after(async () => { await app.close(); db.close(); });
  const { auth } = await signIn(app, createAccount(db, 'limited', 120000, now()).inviteCode);
  const key = (await app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: auth } })).json().ticket;
  await rt(app, key, 'POST', '/api/rt/session', { model: 'x2.1' });
  tick(5200);
  const beat = await rt(app, key, 'PUT', '/api/rt/session/sess-1/heartbeat');
  assert.equal(beat.statusCode, 502);
  assert.equal(calls.at(-1)?.method, 'DELETE');
  assert.equal(db.prepare('SELECT state FROM session').get()?.state, 'closed');
  tick(4000);
  await rt(app, key, 'DELETE', '/api/rt/session/sess-1');
  assert.equal(db.prepare('SELECT balance_ms FROM account').get()?.balance_ms, 114800);
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 1);
});

test('only usable temporary keys within the configured limit may back a ticket', async t => {
  let fields: Record<string, unknown> = {};
  const { app, db, now } = setup({ onKey: () => Response.json({ success: true, code: 200,
    data: { temporaryApiKey: TEMPORARY, status: 'active', pointsLimit: 600, remainingPoints: 600, expireTimestamp: now() + 900000, ...fields } }) });
  t.after(async () => { await app.close(); db.close(); });
  const { auth } = await signIn(app, createAccount(db, 'quota', 60000, now()).inviteCode);
  const issue = () => app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: auth } });
  for (fields of [{ temporaryApiKey: PERMANENT }, { pointsLimit: 601 }, { status: 'inactive' }, { remainingPoints: 0 }, { expireTimestamp: now() - 1 }]) {
    const reply = await issue();
    assert.equal(reply.statusCode, 502);
    assert.ok(!reply.body.includes(TEMPORARY) && !reply.body.includes(PERMANENT));
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rt_grant').get()?.n, 0);
  fields = { expireTimestamp: new Date(now() + 30000).toISOString(), remainingPoints: 600 };
  assert.equal((await issue()).json().expiresAt, now() + 30000);
});
