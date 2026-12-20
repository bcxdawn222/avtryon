import { inviteLogin, puzzle } from './login-fixture.ts';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createAccount } from '../src/accounts.ts';
import { buildApp } from '../src/app.ts';
import { sha256Hex } from '../src/character.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { MAX_GARMENTS } from '../src/garments.ts';

// W4: user-uploaded garments lifecycle, isolation, validation, limits, and try-on relay whitelist.
// Xmax and COS are faked; nothing here costs points.

const PERMANENT = 'uk-permanent-test-key';
const GARMENT = 'https://cdn.example/g1.jpg';
const config = loadConfig({
  TICKET_SECRET: 's'.repeat(32), XMAX_API_KEY: PERMANENT, XMAX_API_BASE: 'https://up.example/v1',
  ALLOWED_ORIGINS: 'https://app.avtryon', GARMENTS: `外套|${GARMENT}`,
});
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('a garment photo')]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('a jpeg garment photo')]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x20, 0x00, 0x00, 0x00]), Buffer.from('WEBP'), Buffer.from('garment')]);
const COS_HOST = 'bkt-1.cos.ap-shanghai.myqcloud.com';

const warnings: string[] = [];
const warnLog = { level: 'warn', stream: { write: (line: string) => void warnings.push(line) } };
afterEach(() => assert.deepEqual(warnings.splice(0), []));

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };

function setup(options: { cosDown?: boolean } = {}) {
  const db = openDb(':memory:');
  let now = 1_800_000_000_000;
  let sessions = 0;
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ method: init.method!, url, headers: init.headers as Record<string, string>, body: init.body });
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.endsWith('/cos/sts')) {
      return json({ data: { credentials: { accessKeyId: 'AKID', secretAccessKey: 'SECRET', sessionToken: 'STS-TOKEN' }, bucket: 'bkt-1', region: 'ap-shanghai', prefix: 'upload/u1/' } });
    }
    if (url.startsWith(`https://${COS_HOST}/`)) return new Response(null, { status: options.cosDown ? 403 : 200 });
    if (url.endsWith('/temporary-api-key')) return json({ success: true, code: 200, data: { status: 'active', pointsLimit: 600, remainingPoints: 600, temporaryApiKey: 'tk-temp', expireTimestamp: Math.floor(now / 1000) + 900 } });
    if (url.endsWith('/session')) return json({ success: true, data: { sessionUid: `sess-${++sessions}`, modelUid: `model-${sessions}` } });
    return json({ success: true });
  }) as typeof fetch;
  const app = buildApp({ puzzle, config, db, fetchImpl, now: () => now, logger: warnLog });
  const account = createAccount(db, 'owner', 3_600_000, now);
  const rows = () => db.prepare('SELECT id, account_id, name, kind, url, image_sha256, created_at, removed_at FROM garment_image').all();
  return { app, db, calls, account, rows, tick: (ms: number) => (now += ms) };
}

async function signIn(app: ReturnType<typeof buildApp>, code: string) {
  const res = await inviteLogin(app, code);
  return `Bearer ${res.json().token}`;
}

const upload = (app: ReturnType<typeof buildApp>, auth: string, name: string, kind: string, body: Buffer = PNG, type = 'image/png') =>
  app.inject({
    method: 'POST',
    url: `/api/garments?name=${encodeURIComponent(name)}&kind=${encodeURIComponent(kind)}`,
    headers: { authorization: auth, 'content-type': type },
    payload: body,
  });

const relay = (app: ReturnType<typeof buildApp>, ticket: string, sessionId: string, modelId: string, ref: string) =>
  app.inject({
    method: 'POST',
    url: '/api/rt/client-event/relay',
    headers: { 'x-api-key': ticket, 'content-type': 'application/json' },
    payload: JSON.stringify({ sessionId, modelId, data: { params: { ref_image_path: ref } } }),
  });

test('all garment endpoints require sign-in', async () => {
  const { app, calls } = setup();
  assert.equal((await app.inject({ method: 'GET', url: '/api/garments' })).statusCode, 401);
  assert.equal((await upload(app, 'Bearer nobody', '衬衫', 'top')).statusCode, 401);
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/garments/m1', payload: { name: '新名' } })).statusCode, 401);
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/garments/m1' })).statusCode, 401);
  assert.equal(calls.length, 0);
});

test('upload validates name, kind, header and size; failed COS upload writes no row', async () => {
  const { app, account, calls } = setup();
  const auth = await signIn(app, account.inviteCode);
  assert.equal((await upload(app, auth, '', 'top')).statusCode, 400);
  assert.equal((await upload(app, auth, '   ', 'top')).statusCode, 400);
  assert.equal((await upload(app, auth, '衣'.repeat(31), 'top')).statusCode, 400);
  assert.equal((await upload(app, auth, '衬衫', 'hat')).statusCode, 400);
  assert.equal((await upload(app, auth, '衬衫', '')).statusCode, 400);
  assert.equal((await upload(app, auth, '衬衫', 'top', Buffer.from('<svg/>'), 'image/png')).statusCode, 415);
  assert.equal((await upload(app, auth, '衬衫', 'top', PNG, 'image/jpeg')).statusCode, 415);
  assert.equal((await upload(app, auth, '衬衫', 'top', Buffer.alloc(6 * 1024 * 1024, 0x89), 'image/png')).statusCode, 413);
  assert.equal(calls.length, 0);

  // 30-char name, JPG, WebP all succeed.
  assert.equal((await upload(app, auth, '衣'.repeat(30), 'top', JPG, 'image/jpeg')).statusCode, 200);
  assert.equal((await upload(app, auth, '半身裙', 'bottom', WEBP, 'image/webp')).statusCode, 200);

  const down = setup({ cosDown: true });
  const downAuth = await signIn(down.app, down.account.inviteCode);
  assert.equal((await upload(down.app, downAuth, '黑裙', 'dress')).statusCode, 502);
  assert.deepEqual(down.rows(), []);
});

test('uploaded garments appear newest-first after config garments and stay private to their account', async () => {
  const { app, db, account, rows, tick } = setup();
  const auth = await signIn(app, account.inviteCode);
  const first = await upload(app, auth, '  白色衬衫  ', 'top', PNG, 'image/png');
  assert.equal(first.statusCode, 200);
  const g1 = first.json() as { id: string; name: string; url: string; kind: string; mine: boolean };
  assert.equal(g1.id, 'm1');
  assert.equal(g1.name, '白色衬衫');
  assert.equal(g1.kind, 'top');
  assert.equal(g1.mine, true);
  assert.match(g1.url, new RegExp(`^https://${COS_HOST.replace(/\./g, '\\.')}/upload/u1/\\d+_[0-9a-f]{12}\\.png$`));

  tick(1000);
  const second = await upload(app, auth, '黑色连衣裙', 'dress', JPG, 'image/jpeg');
  assert.equal(second.statusCode, 200);
  const g2 = second.json() as { id: string; name: string; url: string; kind: string; mine: boolean };
  assert.equal(g2.id, 'm2');

  const list = (await app.inject({ method: 'GET', url: '/api/garments', headers: { authorization: auth } })).json();
  assert.deepEqual(list, [
    { id: 'c1', name: '外套', url: GARMENT, kind: 'top' },
    g2,
    g1,
  ]);
  const stored = rows() as { image_sha256: string }[];
  assert.equal(stored[0]!.image_sha256, sha256Hex(PNG));

  const other = createAccount(db, 'other', 3_600_000, 1_800_000_000_000);
  const otherAuth = await signIn(app, other.inviteCode);
  const otherList = (await app.inject({ method: 'GET', url: '/api/garments', headers: { authorization: otherAuth } })).json();
  assert.deepEqual(otherList, [{ id: 'c1', name: '外套', url: GARMENT, kind: 'top' }]);
});

test('only the owner can rename, re-categorize, or delete an uploaded garment; config garments stay immutable', async () => {
  const { app, db, account } = setup();
  const auth = await signIn(app, account.inviteCode);
  const uploaded = (await upload(app, auth, '西装', 'top')).json() as { id: string; url: string };

  const other = createAccount(db, 'other', 3_600_000, 1_800_000_000_000);
  const otherAuth = await signIn(app, other.inviteCode);
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/garments/${uploaded.id}`, headers: { authorization: otherAuth }, payload: { name: '偷改' } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/garments/${uploaded.id}`, headers: { authorization: otherAuth } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/garments/c1', headers: { authorization: auth }, payload: { name: '改配置' } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/garments/c1', headers: { authorization: auth } })).statusCode, 404);

  // Validation on PATCH
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/garments/${uploaded.id}`, headers: { authorization: auth }, payload: {} })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/garments/${uploaded.id}`, headers: { authorization: auth }, payload: { name: '' } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/garments/${uploaded.id}`, headers: { authorization: auth }, payload: { kind: 'shoes' } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/garments/${uploaded.id}`, headers: { authorization: auth }, payload: { extra: 1 } })).statusCode, 400);

  const renamed = await app.inject({ method: 'PATCH', url: `/api/garments/${uploaded.id}`, headers: { authorization: auth }, payload: { name: ' 黑色西装 ' } });
  assert.equal(renamed.statusCode, 200);
  assert.deepEqual(renamed.json(), { id: uploaded.id, name: '黑色西装', url: uploaded.url, kind: 'top', mine: true });

  const rekinded = await app.inject({ method: 'PATCH', url: `/api/garments/${uploaded.id}`, headers: { authorization: auth }, payload: { kind: 'dress' } });
  assert.equal(rekinded.statusCode, 200);
  assert.deepEqual(rekinded.json(), { id: uploaded.id, name: '黑色西装', url: uploaded.url, kind: 'dress', mine: true });

  // CORS preflight allows PATCH.
  const preflight = await app.inject({ method: 'OPTIONS', url: `/api/garments/${uploaded.id}`, headers: { origin: 'https://app.avtryon' } });
  assert.equal(preflight.statusCode, 204);
  assert.match(String(preflight.headers['access-control-allow-methods']), /PATCH/);
});

test('relay allows own live uploaded garment, denies other accounts and deleted garments', async () => {
  const { app, db, account, rows } = setup();
  const auth = await signIn(app, account.inviteCode);
  const uploaded = (await upload(app, auth, '牛仔裤', 'bottom')).json() as { id: string; url: string };

  const ticket = (await app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: auth } })).json().ticket as string;
  await app.inject({ method: 'POST', url: '/api/rt/session', headers: { 'x-api-key': ticket, 'content-type': 'application/json' }, payload: JSON.stringify({ model: 'x2.1' }) });
  assert.equal((await relay(app, ticket, 'sess-1', 'model-1', uploaded.url)).statusCode, 200);
  assert.equal((await relay(app, ticket, 'sess-1', 'model-1', GARMENT)).statusCode, 200);

  // Another account cannot relay this garment URL.
  const other = createAccount(db, 'other', 3_600_000, 1_800_000_000_000);
  const otherAuth = await signIn(app, other.inviteCode);
  const otherTicket = (await app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: otherAuth } })).json().ticket as string;
  await app.inject({ method: 'POST', url: '/api/rt/session', headers: { 'x-api-key': otherTicket, 'content-type': 'application/json' }, payload: JSON.stringify({ model: 'x2.1' }) });
  assert.equal((await relay(app, otherTicket, 'sess-2', 'model-2', uploaded.url)).statusCode, 400);

  // Soft-delete removes it from list and immediately stops relay from accepting it.
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/garments/${uploaded.id}`, headers: { authorization: auth } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/garments/${uploaded.id}`, headers: { authorization: auth } })).statusCode, 404);
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/garments', headers: { authorization: auth } })).json(), [{ id: 'c1', name: '外套', url: GARMENT, kind: 'top' }]);
  assert.equal((await relay(app, ticket, 'sess-1', 'model-1', uploaded.url)).statusCode, 400);
  const stored = rows() as { removed_at: number | null }[];
  assert.equal(stored.length, 1);
  assert.equal(typeof stored[0]!.removed_at, 'number');
});

test('caps live garments at 50 per account and rate-limits uploads per account', async () => {
  const { app, account, tick } = setup();
  const auth = await signIn(app, account.inviteCode);

  // First 30 succeed within one hour; 31st is rate-limited.
  for (let i = 1; i <= 30; i += 1) {
    assert.equal((await upload(app, auth, `衣服${i}`, 'top')).statusCode, 200);
  }
  assert.equal((await upload(app, auth, '衣服31', 'top')).statusCode, 429);

  // After an hour, fill up to MAX_GARMENTS (50); the 51st is rejected with 409.
  tick(60 * 60_000);
  for (let i = 31; i <= MAX_GARMENTS; i += 1) {
    assert.equal((await upload(app, auth, `衣服${i}`, 'top')).statusCode, 200);
  }
  const over = await upload(app, auth, '衣服51', 'top');
  assert.equal(over.statusCode, 409);
  assert.equal(over.json().code, 'TOO_MANY_GARMENTS');

  // Deleting one makes room again.
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/garments/m1', headers: { authorization: auth } })).statusCode, 200);
  assert.equal((await upload(app, auth, '补位衣服', 'dress')).statusCode, 200);
});
