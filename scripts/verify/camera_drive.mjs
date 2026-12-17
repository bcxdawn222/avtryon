// PR4 live check in the real host: open the camera, the output shows it, closing or revoking takes it off again.
//   node scripts/verify/camera_drive.mjs [--fake] [evidence dir]
// --fake uses Chromium's fake camera (a moving test pattern) and saves screenshots. Without it the real camera is used
// and no picture is saved, only states and numbers. Consent and the remembered camera are put back at the end.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { launchHost, root } from './host_drive.mjs';

const args = process.argv.slice(2);
const fake = args.includes('--fake');
const out = path.resolve(args.find((a) => !a.startsWith('--')) ?? path.join(root, '.kh', 'tmp', 'evidence', 'pr4'));
mkdirSync(out, { recursive: true });
const KEYS = ['avtryon.consent', 'avtryon.camera'];
const VERSION = '2026-12-17-draft-1';
const failed = [];
const say = (line) => process.stdout.write(`${line}\n`);

function check(name, ok, detail = '') {
  if (!ok) failed.push(name);
  say(`${ok ? 'ok' : 'x '} ${name}${detail ? ` (${detail})` : ''}`);
}

const within = (locator, ms) => locator.waitFor({ timeout: ms }).then(() => true, () => false);
const drawnIs = (page, card, ms) => within(page.getByText(`画面：${card}`), ms);
const shot = (page, name) => (fake ? page.screenshot({ path: path.join(out, name) }) : Promise.resolve());

function grab(seconds) {
  const exe = path.join(root, 'out', 'vcam', 'Release', 'vcamctl.exe');
  const run = spawnSync(exe, ['grab', '--seconds', String(seconds)], { encoding: 'utf8', timeout: (seconds + 20) * 1000 });
  return { code: run.status, text: `${run.stdout ?? ''}${run.stderr ?? ''}`.trim() };
}

const host = await launchHost({ browserArgs: fake ? ['--use-fake-device-for-media-stream'] : [] });
const page = host.page;
const saved = await page.evaluate((keys) => keys.map((k) => localStorage.getItem(k)), KEYS);
try {
  // Precondition, not under test here (consent_drive.mjs drives it): consent given, no camera remembered.
  await page.evaluate(([key, version]) => {
    localStorage.setItem(key, JSON.stringify({ version, acceptedAt: new Date().toISOString() }));
    localStorage.removeItem('avtryon.camera');
  }, [KEYS[0], VERSION]);
  await page.reload();

  const open = page.getByRole('button', { name: '打开摄像头' });
  await open.waitFor({ timeout: 5000 });
  check('camera off: output shows the paused card', await drawnIs(page, '暂停卡', 2000));

  const opened = Date.now();
  await open.click();
  check('open: status names the camera', await within(page.getByText('正在使用：'), 10000), await page.getByRole('status').textContent());
  check('open: output shows the camera', await drawnIs(page, '摄像头', 5000), `${Date.now() - opened} ms from click`);
  const options = await page.locator('select option').allTextContents();
  check('camera list leaves out avtryon Camera', options.length > 1 && !options.some((o) => o.startsWith('avtryon Camera')), options.join(' | '));
  await page.waitForTimeout(1500);
  await shot(page, '1-camera-on.png');

  const g = grab(5);
  say(`   avtryon Camera read like an app for 5 s: ${g.text.replace(/\s+/g, ' ').slice(0, 300)}`);
  check('avtryon Camera delivers frames while the camera is on', g.code === 0, `exit ${g.code}`);

  await page.getByRole('button', { name: '关闭摄像头' }).click();
  check('close: output back to the paused card within 1 s', await drawnIs(page, '暂停卡', 1000));
  check('close: status says off', await page.getByText('摄像头没开').isVisible());

  await open.click();
  await drawnIs(page, '摄像头', 10000);
  check('remembers the camera it opened', (await page.evaluate(() => localStorage.getItem('avtryon.camera') ?? '')).length > 0);
  await page.getByRole('button', { name: '设置' }).click();
  await page.getByRole('button', { name: '撤回同意' }).click();
  await page.getByRole('button', { name: '画面' }).click();
  for (const name of ['《服务协议》', '《隐私政策》', '我单独同意']) await page.getByRole('checkbox', { name }).check();
  await page.getByRole('button', { name: '同意并继续' }).click();
  check('after revoke and consent again: camera stayed off, output paused',
    (await drawnIs(page, '暂停卡', 2000)) && (await page.getByText('摄像头没开').isVisible()));
  await shot(page, '2-after-revoke.png');
} catch (error) {
  failed.push(`aborted: ${error.message}`);
  say(`x  aborted: ${error.message}`);
  await page.screenshot({ path: path.join(out, 'aborted.png') }).catch(() => {});
} finally {
  await page.evaluate(([keys, values]) => keys.forEach((k, i) => (values[i] === null ? localStorage.removeItem(k) : localStorage.setItem(k, values[i]))), [KEYS, saved])
    .catch((error) => failed.push(`restore: ${error.message}`));
  await host.close();
}
say(failed.length ? `FAILED ${failed.length}: ${failed.join('; ')}` : `all checks passed${fake ? `; screenshots in ${out}` : ''}`);
process.exit(failed.length ? 1 : 0);
