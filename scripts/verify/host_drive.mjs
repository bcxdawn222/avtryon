// Drive the real host window: start out/host/avtryon.exe with a WebView2 debugging port and attach Playwright over CDP.
// The port comes from WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS for this launch only; the shipped host never opens one.
// That variable replaces the host's own browser arguments, so they are repeated here.
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = createRequire(path.join(root, 'apps/ui/package.json'))('playwright');

const HOST_ARGS = '--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows';
const EXE = path.join(root, 'out', 'host', 'avtryon.exe');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function hostRunning() {
  return execFileSync('tasklist', ['/FI', 'IMAGENAME eq avtryon.exe', '/NH'], { encoding: 'utf8' }).includes('avtryon.exe');
}

async function until(what, timeoutMs, attempt) {
  const end = Date.now() + timeoutMs;
  let last;
  while (Date.now() < end) {
    try {
      const value = await attempt();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(250);
  }
  throw new Error(`${what} within ${timeoutMs} ms${last ? `: ${last.message}` : ''}`);
}

/** Start the host and return its page. close() asks the window to close, then forces it after 10 s. */
export async function launchHost({ port = 9333, browserArgs = [] } = {}) {
  if (hostRunning()) throw new Error('avtryon.exe is already running; close it first');
  const child = spawn(EXE, ['--status-file', path.join(root, '.kh', 'tmp', 'host-status.json')], {
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [HOST_ARGS, `--remote-debugging-port=${port}`, ...browserArgs].join(' ') },
    stdio: 'ignore',
  });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const browser = await until('host debugging port', 30000, () => chromium.connectOverCDP(`http://127.0.0.1:${port}`));
  const page = await until('host page', 15000, () =>
    browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith('/index.html')));
  await page.waitForLoadState('load');
  return {
    pid: child.pid,
    page,
    async close() {
      try {
        execFileSync('taskkill', ['/PID', String(child.pid)], { stdio: 'ignore' });
      } catch {
        // Already gone.
      }
      if ((await Promise.race([exited, sleep(10000).then(() => 'timeout')])) === 'timeout') {
        execFileSync('taskkill', ['/F', '/PID', String(child.pid)], { stdio: 'ignore' });
        await exited;
      }
      await browser.close().catch(() => {});
    },
  };
}
