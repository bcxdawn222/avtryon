// PR5b live check in the real host: sign in, open the camera, try on the first garment through services/api and Xmax,
// measure the first result frame and what avtryon Camera delivers, stop, and check the output goes back to the camera.
//   AVTRYON_INVITE=<code> node scripts/verify/tryon_drive.mjs [--fake] [--seconds 20] [evidence dir]
// Needs services/api running with an Xmax key. Costs Xmax points for the session time. --fake uses Chromium's fake
// camera and keeps screenshots; without it the real camera is used and no picture is saved. Browser storage is put back.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { launchHost, root } from './host_drive.mjs';

const args = process.argv.slice(2);
const fake = args.includes('--fake');
const seconds = Number(args[args.indexOf('--seconds') + 1]) || 20;
const out = path.resolve(args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--seconds') ?? path.join(root, '.kh', 'tmp', 'evidence', 'pr5b'));
const invite = process.env.AVTRYON_INVITE ?? '';
if (invite.length < 8) {
  process.stderr.write('set AVTRYON_INVITE to an invite code (services/api: node --env-file=.env src/admin.ts add <name> <hours>)\n');
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const KEYS = ['avtryon.camera', 'avtryon.login', 'avtryon.showOriginalOnDrop'];
const failed = [];
const say = (line) => process.stdout.write(`${line}\n`);
const check = (name, ok, detail = '') => {
  if (!ok) failed.push(name);
  say(`${ok ? 'ok' : 'x '} ${name}${detail ? ` (${detail})` : ''}`);
};
const within = (locator, ms) => locator.waitFor({ timeout: ms }).then(() => true, () => false);
const drawnIs = (page, what, ms) => within(page.getByText(`画面：${what}`), ms);
const shot = (page, name) => (fake ? page.screenshot({ path: path.join(out, name) }) : Promise.resolve());

function grab(secs) {
  const exe = path.join(root, 'out', 'vcam', 'Release', 'vcamctl.exe');
  const run = spawnSync(exe, ['grab', '--seconds', String(secs)], { encoding: 'utf8', timeout: (secs + 20) * 1000 });
  try {
    return { code: run.status, ...JSON.parse(run.stdout) };
  } catch {
    return { code: run.status, raw: `${run.stdout}${run.stderr}`.trim().slice(0, 200) };
  }
}

const host = await launchHost({ browserArgs: fake ? ['--use-fake-device-for-media-stream'] : [] });
const page = host.page;
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
// The SDK's calls to the proxy: every request, why one never got a response, and what a 4xx said. Session responses
// carry RTC credentials, so only their keys and id fields are shown.
const rt = [];
const beats = [];
const relayRejects = [];
const short = (url) => url.replace(/^.*\/api\//, '/api/').replace(/\/session\/[^/]+/, '/session/:id');
page.on('request', (r) => r.url().includes('/api/rt/') && r.method() !== 'OPTIONS' && rt.push(`${r.method()} ${short(r.url())}`));
page.on('requestfailed', (r) => r.url().includes('/api/')
  && rt.push(`FAILED ${r.method()} ${r.url().includes('/api/rt/') ? short(r.url()) : r.url().slice(0, 120)}: ${r.failure()?.errorText}`));
page.on('response', async (r) => {
  if (!r.url().includes('/api/rt/')) return;
  if (/\/api\/rt\/session\/[^/]+\/heartbeat$/.test(r.url())) beats.push(r.status());
  if (r.url().endsWith('/api/rt/client-event/relay') && r.status() >= 400) relayRejects.push(r.status());
  const body = await r.json().catch(() => null);
  if (r.status() >= 400) rt.push(`${r.status()} ${short(r.url())}: ${JSON.stringify(body).slice(0, 160)}; sent ${JSON.stringify(Object.keys(JSON.parse(r.request().postData() ?? '{}')))} modelId=${JSON.parse(r.request().postData() ?? '{}').modelId}`);
  if (r.url().endsWith('/api/rt/session') && r.ok()) {
    const data = body?.data ?? {};
    rt.push(`session response keys ${JSON.stringify(Object.keys(data))}; ids ${JSON.stringify(Object.fromEntries(Object.entries(data).filter(([k, v]) => /id$|uid$/i.test(k) && typeof v === 'string')))}`);
  }
});
const saved = await page.evaluate((keys) => keys.map((k) => localStorage.getItem(k)), KEYS);
try {
  // Preconditions: signed out, no original on drops.
  await page.evaluate(() => {
    localStorage.removeItem('avtryon.login');
    localStorage.setItem('avtryon.showOriginalOnDrop', '0');
  });
  await page.reload();

  await page.getByRole('button', { name: '打开摄像头' }).click();
  check('camera on', await drawnIs(page, '摄像头', 10000));
  await page.getByRole('button', { name: '登录幻映 Live' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '未绑定试用', exact: true }).click();
  await dialog.getByLabel('邀请码', { exact: true }).fill(invite);
  say('Complete the slider and click login in the host window within 120 seconds.');
  await dialog.waitFor({ state: 'hidden', timeout: 120000 });
  const balance = page.getByText(/剩余 \d+ 分钟/);
  check('signed in with the invite code', await within(balance, 5000), await balance.textContent().catch(() => ''));
  const garment = await page.locator('.looks .look-pick').first().textContent();
  check('garment list from services/api', Boolean(garment), garment ?? '');

  const started = Date.now();
  await page.getByRole('button', { name: '开始实时生成' }).click();
  check('start: connecting card first', await drawnIs(page, '连接卡', 3000));
  const first = await drawnIs(page, '换装画面', 60000);
  const firstMs = Date.now() - started;
  check('try-on picture arrives', first, `first result frame ${first ? `${firstMs} ms` : 'none in 60 s'} after 开始换装`);
  say(`   status: ${await page.locator('.tryon .line').textContent()}`);
  if (first) {
    await page.waitForTimeout(3000);
    await shot(page, '1-tryon.png');
    const g = grab(5);
    say(`   avtryon Camera while trying on: ${JSON.stringify(g)}`);
    check('avtryon Camera delivers the try-on output', g.code === 0 && g.fps > 25, `fps ${g.fps}, content changes ${g.contentChanges}`);
    const fresh = await drawnIs(page, '换装画面', 500);
    check('still the try-on picture after the grab', fresh);
    await page.waitForTimeout(Math.max(0, seconds * 1000 - (Date.now() - started) + firstMs));
  }
  // Billing is by heartbeat, and only a close stops the upstream session before its own timeout.
  const closing = page.waitForResponse((r) => r.request().method() === 'DELETE' && /\/api\/rt\/session\/[^/]+$/.test(r.url()), { timeout: 8000 })
    .then((r) => r.status(), () => null);
  await page.getByRole('button', { name: '结束实时生成' }).click();
  const stopped = Date.now();
  check('stop: output back to the camera within 1 s', await drawnIs(page, '摄像头', 1000), `${Date.now() - stopped} ms`);
  say(`   session ran about ${Math.round((stopped - started) / 1000)} s`);
  const closeStatus = await closing;
  check('close reaches services/api', closeStatus === 200, `DELETE ${closeStatus ?? 'not answered in 8 s'}`);
  check('heartbeats reach services/api', beats.filter((s) => s === 200).length >= 2, `statuses ${JSON.stringify(beats)}`);
  check('relay accepted', relayRejects.length === 0, relayRejects.length ? `rejected ${JSON.stringify(relayRejects)}` : '');
  await page.getByRole('button', { name: '关闭摄像头' }).click();
} catch (error) {
  failed.push(`aborted: ${error.message}`);
  say(`x  aborted: ${error.message}`);
  await page.screenshot({ path: path.join(out, 'aborted.png') }).catch(() => {});
} finally {
  if (errors.length) say(`   page errors: ${errors.slice(0, 5).join(' | ')}`);
  say(`   proxy calls from the SDK:\n     ${rt.join('\n     ') || '(none)'}`);
  await page.evaluate(([keys, values]) => keys.forEach((k, i) => (values[i] === null ? localStorage.removeItem(k) : localStorage.setItem(k, values[i]))), [KEYS, saved])
    .catch((error) => failed.push(`restore: ${error.message}`));
  await host.close();
}
say(failed.length ? `FAILED ${failed.length}: ${failed.join('; ')}` : `all checks passed${fake ? `; screenshots in ${out}` : ''}`);
process.exit(failed.length ? 1 : 0);
