// End-to-end check of the admin backend on a throwaway database (no Xmax key, no real data): node scripts/verify/admin_e2e.mjs
// setup link from the CLI -> setup with a computed TOTP -> login -> create account -> adjust -> disable -> audit.
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const api = path.resolve('services/api');
const dir = mkdtempSync(path.join(tmpdir(), 'avtryon-e2e-'));
const env = path.join(dir, 'e2e.env');
const ORIGIN = 'https://admin.e2e.test';
const PORT = 8399;
writeFileSync(env, [
  `HOST=127.0.0.1`, `PORT=${PORT}`, `DB_PATH=${path.join(dir, 'e2e.db').replace(/\\/g, '/')}`,
  `TICKET_${'SECRET'}=${'e'.repeat(40)}`, `ADMIN_ORIGIN=${ORIGIN}`, `ALLOWED_ORIGINS=https://app.avtryon`,
  `GARMENTS=外套|https://cdn.example/g1.jpg`,
].join('\n'));

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function totp(secret, at = Date.now()) {
  let bits = '';
  for (const ch of secret.replace(/=+$/, '')) bits += B32.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const d = createHmac('sha1', key).update(counter).digest();
  const o = d[d.length - 1] & 15;
  return String((((d[o] & 127) << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) % 1e6).padStart(6, '0');
}

const base = `http://127.0.0.1:${PORT}/api/admin`;
let cookie = '';
async function call(method, p, body, extra = {}) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(method !== 'GET' ? { Origin: ORIGIN } : {}), ...extra };
  const res = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  return { status: res.status, json: await res.json().catch(() => null), setCookie: set };
}
const say = (line) => process.stdout.write(`${line}
`);
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); say(`${ok ? 'ok' : 'x '} ${name}${detail ? ` (${detail})` : ''}`); };

const server = spawn(process.execPath, [`--env-file=${env}`, 'src/server.ts'], { cwd: api, stdio: ['ignore', 'ignore', 'pipe'] });
let stderr = '';
server.stderr.on('data', (d) => (stderr += d));
try {
  for (let i = 0; i < 50; i += 1) { try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }
  const cli = spawnSync(process.execPath, [`--env-file=${env}`, 'src/admin.ts', 'admin-setup', 'owner'], { cwd: api, encoding: 'utf8' });
  const token = (cli.stdout.match(/#\/setup\/([A-Za-z0-9_-]+)/) ?? [])[1];
  check('CLI prints a one-time setup link', Boolean(token));
  const info = await call('GET', `/setup/${token}`);
  check('setup link shows the TOTP secret once', info.status === 200 && typeof info.json?.totpSecret === 'string');
  const secret = info.json.totpSecret;
  const pw = 'e2e-' + 'p'.repeat(16);
  check('cross-site setup is refused', (await call('POST', '/setup', { token, password: pw, totpCode: totp(secret) }, { Origin: 'https://evil.example' })).status === 403);
  const setup = await call('POST', '/setup', { token, password: pw, totpCode: totp(secret) });
  check('setup with password and TOTP signs in', setup.status === 200 && /HttpOnly/i.test(setup.setCookie ?? '') && /SameSite=Strict/i.test(setup.setCookie ?? ''));
  check('the setup link is used up', (await call('GET', `/setup/${token}`)).status === 410);
  const me = await call('GET', '/me');
  check('me', me.status === 200 && me.json?.name === 'owner');
  const created = await call('POST', '/accounts', { name: '测试用户', hours: 2, note: 'e2e' });
  check('create account returns the invite once', created.status === 200 && typeof created.json?.inviteCode === 'string');
  const id = created.json?.account?.id;
  const adj = await call('POST', `/accounts/${id}/adjust`, { hours: 1 });
  check('add one hour', adj.status === 200 && adj.json?.balanceMs === 3 * 3600_000, String(adj.json?.balanceMs));
  const userLogin = await fetch(`http://127.0.0.1:${PORT}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: created.json.inviteCode }) });
  check('the legacy invite-only login requires an upgrade', userLogin.status === 400 && (await userLogin.json()).code === 'UPDATE_REQUIRED');
  const dis = await call('PATCH', `/accounts/${id}`, { disabled: true });
  check('disable the account', dis.status === 200 && dis.json?.disabled === true);
  const blocked = await fetch(`http://127.0.0.1:${PORT}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: created.json.inviteCode }) });
  check('the legacy login remains unavailable after disable', blocked.status === 400);
  const garments = await call('GET', '/garments');
  check('catalog imported from GARMENTS once', garments.status === 200 && garments.json?.length === 1, String(garments.json?.length));
  const overview = await call('GET', '/overview');
  check('overview answers without an Xmax key', overview.status === 200 && overview.json?.pointsBalance === null && overview.json?.accounts?.total === 1);
  const audit = await call('GET', '/audit');
  const actions = (audit.json ?? []).map((a) => a.action);
  check('audit has setup, create, adjust, update', ['admin.setup', 'account.create', 'account.adjust', 'account.update'].every((a) => actions.includes(a)), actions.join(','));
  check('audit has no invite code', !JSON.stringify(audit.json).includes(created.json.inviteCode));
  check('no CORS header on admin', !(await fetch(base + '/me', { headers: { Origin: 'https://app.avtryon', Cookie: cookie } })).headers.has('access-control-allow-origin'));
  const out = await call('POST', '/logout');
  check('logout', out.status === 200);
  check('old cookie is dead', (await fetch(base + '/me', { headers: { Cookie: cookie } })).status === 401);
  check('wrong TOTP: same 401 as wrong password', (await call('POST', '/login', { name: 'owner', password: pw, totpCode: '000000' })).json?.code === (await call('POST', '/login', { name: 'nobody', password: 'x'.repeat(12), totpCode: '000000' })).json?.code);
} catch (e) {
  check(`aborted: ${e.message}`, false);
} finally {
  server.kill();
  await new Promise((r) => setTimeout(r, 300));
  rmSync(dir, { recursive: true, force: true });
}
const bad = results.filter((r) => !r).length;
say(bad ? `FAILED ${bad}` : `all ${results.length} checks passed`);
if (bad && stderr) say(stderr.split('\n').filter((l) => /"level":5|Error/.test(l)).slice(0, 5).join('\n'));
process.exit(bad ? 1 : 0);
