// PR6a live check in the real host: first-run consent, revoke, restart, version change; the camera is never asked for.
//   node scripts/verify/consent_drive.mjs [evidence dir]
// The host uses the owner's real WebView2 profile, so the stored consent is saved first and put back at the end.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { launchHost, root } from './host_drive.mjs';

const out = path.resolve(process.argv[2] ?? path.join(root, '.kh', 'tmp', 'evidence', 'pr6a'));
mkdirSync(out, { recursive: true });
const KEY = 'avtryon.consent';
const VERSION = '2026-12-17-draft-1';
const failed = [];
const say = (line) => process.stdout.write(`${line}\n`);

function check(name, ok, detail = '') {
  if (!ok) failed.push(name);
  say(`${ok ? 'ok' : 'x '} ${name}${detail ? ` (${detail})` : ''}`);
}

// Counts getUserMedia calls per page load; runs before the page's own scripts.
function countCameraRequests() {
  const media = navigator.mediaDevices;
  window.__cameraRequests = 0;
  if (!media) return;
  const original = media.getUserMedia.bind(media);
  media.getUserMedia = (constraints) => {
    window.__cameraRequests += 1;
    return original(constraints);
  };
}

const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? 'null'), KEY);
const requests = (page) => page.evaluate(() => window.__cameraRequests);
const shot = (page, name) => page.screenshot({ path: path.join(out, name) });

async function tickAll(page) {
  await page.getByRole('checkbox', { name: '《服务协议》' }).check();
  await page.getByRole('checkbox', { name: '《隐私政策》' }).check();
  await page.getByRole('checkbox', { name: '我单独同意' }).check();
}

let host = await launchHost();
let page = host.page;
const saved = await page.evaluate((key) => localStorage.getItem(key), KEY);
try {
  await page.addInitScript(countCameraRequests);
  await page.evaluate((key) => localStorage.removeItem(key), KEY);
  await page.reload();

  await page.getByText('使用前请阅读并同意').waitFor();
  const accept = page.getByRole('button', { name: '同意并继续' });
  check('first run shows the consent page with accept disabled', await accept.isDisabled());
  check('first run says it is the first time', await page.getByText('第一次使用 avtryon').isVisible());
  await shot(page, '1-first-run.png');

  await page.getByRole('checkbox', { name: '《服务协议》' }).check();
  await page.getByRole('checkbox', { name: '《隐私政策》' }).check();
  check('two of three ticked: accept still disabled', await accept.isDisabled());
  await page.getByRole('checkbox', { name: '我单独同意' }).check();
  check('all three ticked: accept enabled', await accept.isEnabled());
  await page.getByRole('button', { name: '查看全文' }).nth(2).click();
  check('face consent full text opens', await page.getByText('人脸属于敏感个人信息').isVisible());
  await shot(page, '2-ticked.png');

  await accept.click();
  await page.locator('.screen canvas').waitFor({ timeout: 5000 });
  const record = await stored(page);
  check('accept shows the preview and stores version and time',
    record?.version === VERSION && !Number.isNaN(Date.parse(record?.acceptedAt)), JSON.stringify(record));
  await shot(page, '3-preview.png');

  await page.getByRole('button', { name: '设置' }).click();
  check('settings show the version', await page.getByText(`协议版本 ${VERSION}`).isVisible());
  await shot(page, '4-settings.png');
  await page.getByRole('button', { name: '撤回同意' }).click();
  check('revoke: settings say no consent', await page.getByText('还没有同意').isVisible());
  check('revoke is stored', typeof (await stored(page))?.revokedAt === 'string');
  await page.getByRole('button', { name: '画面' }).click();
  check('revoke: preview tab asks again, says revoked', await page.getByText('你已撤回同意').isVisible());
  check('preview is gone after revoke', (await page.locator('.screen canvas').count()) === 0);
  await shot(page, '5-revoked.png');
  check('no camera request in this load', (await requests(page)) === 0, `getUserMedia calls: ${await requests(page)}`);

  await tickAll(page);
  await page.getByRole('button', { name: '同意并继续' }).click();
  await host.close();
  host = await launchHost();
  page = host.page;
  await page.addInitScript(countCameraRequests);
  await page.reload();
  check('consent survives a host restart',
    await page.locator('.screen canvas').waitFor({ timeout: 5000 }).then(() => true, () => false));

  await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ version: 'older', acceptedAt: new Date().toISOString() })), KEY);
  await page.reload();
  check('older agreement version asks again', await page.getByText('协议内容更新了').waitFor({ timeout: 5000 }).then(() => true, () => false));
  check('no camera request after restart', (await requests(page)) === 0, `getUserMedia calls: ${await requests(page)}`);
} catch (error) {
  failed.push(`aborted: ${error.message}`);
  say(`x  aborted: ${error.message}`);
  await shot(page, 'aborted.png').catch(() => {});
} finally {
  await page.evaluate(([key, value]) => (value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value)), [KEY, saved])
    .catch((error) => failed.push(`restore: ${error.message}`));
  await host.close();
}
say(failed.length ? `FAILED ${failed.length}: ${failed.join('; ')}` : `all checks passed; screenshots in ${out}`);
process.exit(failed.length ? 1 : 0);
