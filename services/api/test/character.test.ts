import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createAccount } from '../src/accounts.ts';
import { buildApp } from '../src/app.ts';
import { sha256Hex, STATEMENT_TEXT, STATEMENT_VERSION } from '../src/character.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { cosAuthorization } from '../src/xmax.ts';

// Plan PR5d U1/U2: a picture is confirmed on its own before upload, the confirmation is kept, and a character ticket
// relays only its own picture. Xmax and COS are faked; nothing here costs points.

const PERMANENT = 'uk-permanent-test-key';
const GARMENT = 'https://cdn.example/g1.jpg';
const config = loadConfig({
  TICKET_SECRET: 's'.repeat(32), XMAX_API_KEY: PERMANENT, XMAX_API_BASE: 'https://up.example/v1',
  ALLOWED_ORIGINS: 'https://app.avtryon', GARMENTS: `外套|${GARMENT}`,
});
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('a picture of me')]);
const COS_HOST = 'bkt-1.cos.ap-shanghai.myqcloud.com';

const warnings: string[] = [];
const warnLog = { level: 'warn', stream: { write: (line: string) => void warnings.push(line) } };
afterEach(() => assert.deepEqual(warnings.splice(0), []));

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };

function setup(options: { cosDown?: boolean } = {}) {
  const db = openDb(':memory:');
  let now = 1_800_000_000_000;
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ method: init.method!, url, headers: init.headers as Record<string, string>, body: init.body });
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.endsWith('/cos/sts')) {
      return json({ data: { credentials: { accessKeyId: 'AKID', secretAccessKey: 'SECRET', sessionToken: 'STS-TOKEN' }, bucket: 'bkt-1', region: 'ap-shanghai', prefix: 'upload/u1/' } });
    }
    if (url.startsWith(`https://${COS_HOST}/`)) return new Response(null, { status: options.cosDown ? 403 : 200 });
    if (url.endsWith('/temporary-api-key')) return json({ data: { temporaryApiKey: 'tk-temp', expireTimestamp: Math.floor(now / 1000) + 900 } });
    if (url.endsWith('/session')) return json({ success: true, data: { sessionUid: 'sess-1', modelUid: 'model-1' } });
    return json({ success: true });
  }) as typeof fetch;
  const app = buildApp({ config, db, fetchImpl, now: () => now, logger: warnLog });
  const account = createAccount(db, 'owner', 3_600_000, now);
  const rows = () => db.prepare('SELECT account_id, image_sha256, statement_version, confirmed_at, url, uploaded_at, removed_at FROM character_image').all();
  return { app, db, calls, account, rows, tick: (ms: number) => (now += ms) };
}

async function signIn(app: ReturnType<typeof buildApp>, code: string) {
  const res = await app.inject({ method: 'POST', url: '/api/login', payload: { code } });
  return `Bearer ${res.json().token}`;
}

const upload = (app: ReturnType<typeof buildApp>, auth: string, body: Buffer, statement = STATEMENT_VERSION, type = 'image/png') =>
  app.inject({ method: 'POST', url: `/api/characters?statement=${encodeURIComponent(statement)}`, headers: { authorization: auth, 'content-type': type }, payload: body });

const ticket = async (app: ReturnType<typeof buildApp>, auth: string, body?: object) =>
  app.inject({ method: 'POST', url: '/api/ticket', headers: { authorization: auth, 'content-type': 'application/json' }, payload: body ? JSON.stringify(body) : '' });

const relay = (app: ReturnType<typeof buildApp>, t: string, ref: string) =>
  app.inject({ method: 'POST', url: '/api/rt/client-event/relay', headers: { 'x-api-key': t, 'content-type': 'application/json' },
    payload: JSON.stringify({ sessionId: 'sess-1', modelId: 'model-1', data: { params: { ref_image_path: ref } } }) });

test('the statement comes with a version that follows its text', async () => {
  const { app } = setup();
  const res = await app.inject({ method: 'GET', url: '/api/characters/statement' });
  assert.deepEqual(res.json(), { version: STATEMENT_VERSION, text: STATEMENT_TEXT });
  assert.equal(STATEMENT_VERSION, `c1-${sha256Hex(STATEMENT_TEXT).slice(0, 12)}`);
  assert.match(STATEMENT_TEXT, /本人/);
});

test('no upload without confirming the current statement, signed in', async () => {
  const { app, account, calls, rows } = setup();
  assert.equal((await upload(app, 'Bearer nobody', PNG)).statusCode, 401);
  const auth = await signIn(app, account.inviteCode);
  for (const statement of ['', 'c1-000000000000']) assert.equal((await upload(app, auth, PNG, statement)).statusCode, 409);
  assert.equal(calls.length, 0, 'nothing reaches Xmax');
  assert.deepEqual(rows(), [], 'and nothing is recorded');
});

test('only JPG, PNG and WebP whose header matches the type', async () => {
  const { app, account, calls } = setup();
  const auth = await signIn(app, account.inviteCode);
  assert.equal((await upload(app, auth, Buffer.from('<svg>not an image</svg>'))).statusCode, 415);
  assert.equal((await upload(app, auth, PNG, STATEMENT_VERSION, 'image/jpeg')).statusCode, 415);
  assert.equal((await upload(app, auth, Buffer.alloc(6 * 1024 * 1024, 0x89))).statusCode, 413);
  assert.equal(calls.length, 0);
});

test('upload: confirmation recorded first, picture to COS as sent, then listed', async () => {
  const { app, account, calls, rows, tick } = setup();
  const auth = await signIn(app, account.inviteCode);
  const res = await upload(app, auth, PNG);
  assert.equal(res.statusCode, 200);
  const { id, url } = res.json() as { id: number; url: string };
  assert.match(url, new RegExp(`^https://${COS_HOST.replace(/\./g, '\\.')}/upload/u1/\\d+_[0-9a-f]{12}\\.png$`));
  assert.deepEqual(calls.map((c) => `${c.method} ${c.url.replace(/\/upload\/.*/, '/upload/…')}`), ['GET https://up.example/v1/cos/sts', `PUT https://${COS_HOST}/upload/…`]);
  assert.equal(calls[0]!.headers['X-Api-Key'], PERMANENT);
  const put = calls[1]!;
  assert.deepEqual(Buffer.from(put.body as Uint8Array), PNG);
  assert.equal(put.headers['x-cos-security-token'], 'STS-TOKEN');
  assert.match(put.headers.Authorization!, /^q-sign-algorithm=sha1&q-ak=AKID&q-sign-time=\d+;\d+&q-key-time=\d+;\d+&q-header-list=host&q-url-param-list=&q-signature=[0-9a-f]{40}$/);
  const [row] = rows() as { image_sha256: string; statement_version: string; confirmed_at: number; uploaded_at: number }[];
  assert.equal(row!.image_sha256, sha256Hex(PNG));
  assert.equal(row!.statement_version, STATEMENT_VERSION);
  assert.ok(row!.confirmed_at <= row!.uploaded_at);
  tick(1000);
  const list = await app.inject({ method: 'GET', url: '/api/characters', headers: { authorization: auth } });
  assert.deepEqual(list.json().map((c: { id: number; url: string }) => [c.id, c.url]), [[id, url]]);
});

test('a failed upload keeps the confirmation but lists nothing', async () => {
  const { app, account, rows } = setup({ cosDown: true });
  const auth = await signIn(app, account.inviteCode);
  assert.equal((await upload(app, auth, PNG)).statusCode, 502);
  const all = rows() as { url: string | null; image_sha256: string }[];
  assert.equal(all.length, 1);
  assert.equal(all[0]!.url, null);
  assert.equal(all[0]!.image_sha256, sha256Hex(PNG));
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/characters', headers: { authorization: auth } })).json(), []);
});

test('a character ticket relays its own picture only; other accounts and removed pictures get none', async () => {
  const { app, db, account } = setup();
  const auth = await signIn(app, account.inviteCode);
  const { id, url } = (await upload(app, auth, PNG)).json() as { id: number; url: string };

  const issued = await ticket(app, auth, { character: id });
  assert.equal(issued.statusCode, 200);
  assert.equal(issued.json().scope, 'character');
  const t = issued.json().ticket as string;
  await app.inject({ method: 'POST', url: '/api/rt/session', headers: { 'x-api-key': t, 'content-type': 'application/json' }, payload: JSON.stringify({ model: 'x2.1' }) });
  assert.equal((await relay(app, t, url)).statusCode, 200);
  assert.equal((await relay(app, t, GARMENT)).statusCode, 400);

  const other = createAccount(db, 'other', 3_600_000, 1_800_000_000_000);
  const otherAuth = await signIn(app, other.inviteCode);
  assert.equal((await ticket(app, otherAuth, { character: id })).statusCode, 404);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/characters/${id}`, headers: { authorization: otherAuth } })).statusCode, 404);

  assert.equal((await app.inject({ method: 'DELETE', url: `/api/characters/${id}`, headers: { authorization: auth } })).statusCode, 200);
  assert.equal((await ticket(app, auth, { character: id })).statusCode, 404);
  assert.equal((await ticket(app, auth, { character: 'one' })).statusCode, 404);
  assert.equal((await ticket(app, auth)).json().scope, 'tryon', 'no body is a try-on ticket');
});

test('COS signature is stable for the same input', () => {
  const input = { secretId: 'AKID', secretKey: 'SECRET', method: 'PUT', pathname: '/upload/a.png', headers: { host: COS_HOST }, nowSec: 1_800_000_000 };
  const a = cosAuthorization(input);
  assert.equal(a, cosAuthorization(input));
  assert.notEqual(a, cosAuthorization({ ...input, pathname: '/upload/b.png' }));
  assert.ok(a.includes('q-sign-time=1799999940;1800000600'));
});
