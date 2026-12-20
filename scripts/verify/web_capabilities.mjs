// After build:web: node scripts/verify/web_capabilities.mjs [web build directory] [optional screenshot directory]
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { join, resolve } from 'node:path';
import { chromium } from '../../apps/ui/node_modules/playwright/index.mjs';

const root = resolve(process.argv[2] ?? 'apps/ui/dist-web');
const shots = process.argv[3];
const origin = 'https://localhost';
const features = ['RTCPeerConnection', 'VideoFrame', 'OffscreenCanvas', 'requestVideoFrameCallback'];
const labels = ['实时视频连接', '视频帧处理', '画面绘制', '画面更新检测'];
let browser;
before(async () => {
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: [
    '--use-fake-device-for-media-stream', '--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND',
  ] });
  process.stdout.write(`Chrome ${browser.version()}\n`);
});
after(() => browser?.close());

async function workbench(t, {
  initial = [], previews = [initial], denied = false, empty = false, noCamera = false, broken = [],
  balance = 120000, noCanvas = false, rotated = false, failFrame = false,
} = {}) {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const calls = { ticket: 0, session: 0, blockedExternal: 0, unexpected: 0 };
  let expectedTickets = 0;
  let expectedSessions = 0;
  t.after(async () => {
    await page.close();
    t.diagnostic(JSON.stringify(calls));
    assert.equal(calls.unexpected, 0);
    assert.equal(calls.ticket, expectedTickets);
    assert.equal(calls.session, expectedSessions);
    if (!expectedSessions) assert.equal(calls.blockedExternal, 0);
  });
  page.on('pageerror', () => calls.unexpected++);
  await page.routeWebSocket('**/*', socket => { calls.blockedExternal++; socket.close(); });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (url.origin !== origin) {
      // Never forward third-party requests made during RTC initialization.
      calls.blockedExternal++;
      return route.abort();
    }
    if (path === '/avtryon/app/') return route.fulfill({ path: join(root, 'index.html') });
    if (/^\/avtryon\/app\/assets\/[\w-]+\.(css|js|svg)$/.test(path)) return route.fulfill({ path: join(root, path.slice(13)) });
    if (path === '/sample.svg') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    if (path === '/avtryon/api/me') return route.fulfill({ json: { name: '模拟', pageSession: 'test-page', balanceMs: balance } });
    if (path === '/avtryon/api/garments' || path === '/avtryon/api/characters') return route.fulfill({ json: [] });
    if (path === '/avtryon/api/catalog/characters') return route.fulfill({ json: empty ? [] : [
      { id: 'c1', name: '模拟素材', url: origin + '/sample.svg', prompt: 'sample', width: 360, height: 640, bytes: 100, sort: 1 },
    ] });
    if (path === '/avtryon/api/ticket') {
      assert.equal(route.request().headers()['x-mira-page'], 'test-page');
      calls.ticket++;
      return route.fulfill({ json: { ticket: 'local-only', model: 'x2.1', expiresAt: Date.now() + 900000 } });
    }
    if (path === '/avtryon/api/rt/session') {
      calls.session++;
      return route.fulfill({ status: 403, json: { code: 'TEST_STOP', message: '模拟服务到此为止' } });
    }
    if (path === '/avtryon/api/me/usage') return route.fulfill({ json: { sessions: [], balanceMs: balance } });
    calls.unexpected++;
    return route.abort();
  });
  await page.addInitScript(({ features, initial, previews, denied, noCamera, broken, noCanvas, rotated, failFrame }) => {
    const Frame = window.VideoFrame;
    if (rotated) {
      window.VideoFrame = new Proxy(Frame, {
        construct(target, args) {
          const [canvas] = args;
          if (canvas instanceof HTMLCanvasElement) {
            if (failFrame) throw Error('simulated first-frame failure');
            const ctx = canvas.getContext('2d');
            const red = y => ctx.getImageData(90, y, 1, 1).data[0] > 200;
            window.upload = [canvas.width, canvas.height, red(80), red(240)];
          }
          return Reflect.construct(target, args);
        },
      });
    }
    const getContext = HTMLCanvasElement.prototype.getContext;
    if (noCanvas) HTMLCanvasElement.prototype.getContext = () => null;
    const saved = features.map(key => (key === 'requestVideoFrameCallback' ? HTMLVideoElement.prototype : window)[key]);
    const setMissing = (list, camera) => features.forEach((key, i) => {
      const target = key === 'requestVideoFrameCallback' ? camera : window;
      const value = list.includes(i) ? undefined : broken.includes(i) ? function () { throw Error('not constructible'); } : saved[i];
      Object.defineProperty(target, key, { value, configurable: true, writable: true });
    });
    setMissing(initial, HTMLVideoElement.prototype);
    const play = HTMLVideoElement.prototype.play;
    HTMLVideoElement.prototype.play = async function () {
      await play.call(this);
      if (this === document.querySelector('.stage video')) {
        setMissing(previews.shift() ?? [], this);
        this.dataset.preview = 'ready';
      }
    };
    Object.defineProperty(navigator, 'mediaDevices', { value: noCamera ? {} : { async getUserMedia({ audio }) {
      if (denied) throw new DOMException('denied', 'NotAllowedError');
      if (audio !== false) throw Error('unexpected audio');
      const canvas = document.createElement('canvas');
      const ctx = getContext.call(canvas, '2d');
      if (rotated) {
        canvas.width = 320;
        canvas.height = 180;
        ctx.fillStyle = 'red';
        ctx.fillRect(0, 0, 160, 180);
        ctx.fillStyle = 'blue';
        ctx.fillRect(160, 0, 160, 180);
        const track = new MediaStreamTrackGenerator({ kind: 'video' });
        const writer = track.writable.getWriter();
        const timer = setInterval(() => {
          if (track.readyState === 'ended') clearInterval(timer);
          else void writer.write(new Frame(canvas, { timestamp: Math.round(performance.now() * 1000), rotation: 90 }));
        }, 40);
        return new MediaStream([track]);
      }
      const stream = canvas.captureStream(24);
      ctx.fillStyle = '#383355';
      const timer = setInterval(() => {
        if (!stream.active) clearInterval(timer);
        else ctx.fillRect(0, 0, canvas.width, canvas.height);
      }, 40);
      return stream;
    } } });
  }, { features, initial, previews, denied, noCamera, broken, noCanvas, rotated, failFrame });
  await page.goto(origin + '/avtryon/app/');
  const start = page.getByRole('button', { name: '开始试穿' });
  await start.waitFor();
  if (!empty) await page.locator('.look-pick[aria-pressed=true]').tap();
  const hint = () => page.locator('.notice-web').allTextContents().then(text => text.join(''));
  const shot = async name => {
    if (shots) await page.locator('.studio-web').screenshot({ path: join(shots, `${name}.png`) });
  };
  const open = async (name = '打开摄像头') => {
    const camera = page.locator('.stage video').first();
    await camera.evaluate(video => { delete video.dataset.preview; });
    await page.getByRole('button', { name }).tap();
    if (denied) return page.getByText(/摄像头权限未开启/).waitFor();
    await page.waitForFunction(() => {
      const camera = document.querySelector('.stage video[data-preview]');
      return camera?.videoWidth > 0 && !camera.paused && camera.readyState >= 2;
    });
  };
  const blocked = async () => {
    assert(await start.isDisabled());
    await start.evaluate(button => button.click());
    assert.equal(calls.ticket, 0);
    assert.equal(calls.session, 0);
  };
  const allowed = async () => {
    assert.equal(await hint(), '');
    assert(await start.isEnabled());
    expectedTickets = expectedSessions = 1;
    await Promise.all([page.waitForResponse(origin + '/avtryon/api/rt/session'), start.tap()]);
    assert.equal(calls.ticket, 1);
    assert.equal(calls.session, 1);
  };
  const failsPreflight = async () => {
    expectedTickets = 1;
    await start.tap();
    await page.getByText(/无法处理摄像头首帧/).waitFor();
    assert.equal(calls.session, 0);
  };
  return { page, start, hint, shot, open, blocked, allowed, failsPreflight };
}

test('callable but unusable capability is reported and blocks the session', async t => {
  const ui = await workbench(t, { broken: [0] });
  assert.match(await ui.hint(), /打开页面时缺少实时视频连接/);
  await ui.open();
  assert.match(await ui.hint(), /当前缺少实时视频连接/);
  await ui.blocked();
});

test('all callable but unusable capabilities are listed', async t => {
  const ui = await workbench(t, { broken: [0, 1, 2] });
  assert.match(await ui.hint(), /实时视频连接、视频帧处理、画面绘制/);
  await ui.open();
  await ui.blocked();
});

for (const missing of [[0], [1], [2], [3], [0, 1, 2, 3]]) {
  test(`persistent: ${missing.map(i => i === 2 ? 'both canvas contexts' : features[i]).join(', ')}`, async t => {
    const ui = await workbench(t, { initial: missing, noCanvas: missing.includes(2) });
    const names = missing.map(i => labels[i]).join('、');
    assert((await ui.hint()).includes(`打开页面时缺少${names}。`));
    await ui.open();
    await ui.blocked();
    assert((await ui.hint()).includes(`当前缺少${names}。`));
    if (missing.length > 1) await ui.shot('multiple');
  });
}

test('initial gap clears only after preview plays', async t => {
  const ui = await workbench(t, { initial: [1], previews: [[]] });
  await ui.shot('initial');
  const initial = await ui.hint();
  await ui.open();
  await ui.shot('restored');
  assert.match(initial, /打开页面时缺少视频帧处理/);
  await ui.allowed();
});

test('new and changed gaps on preview, switch and reopen', async t => {
  const ui = await workbench(t, { previews: [[3], [1], []] });
  assert.equal(await ui.hint(), '');
  await ui.open();
  await ui.blocked();
  assert.match(await ui.hint(), /当前缺少画面更新检测。/);
  await ui.open('切至后置');
  await ui.blocked();
  assert.match(await ui.hint(), /当前缺少视频帧处理。/);
  await ui.page.getByRole('button', { name: '关闭摄像头' }).tap();
  await ui.open();
  await ui.allowed();
});

for (const balance of [120000, 0]) {
  test(`feature lost during balance check, balance=${balance}`, async t => {
    const ui = await workbench(t, { balance });
    await ui.open();
    await ui.page.route('**/avtryon/api/me', async route => {
      await ui.page.evaluate(() => { window.VideoFrame = undefined; });
      await route.fallback();
    });
    await ui.start.tap();
    await ui.page.getByText(balance ? /当前缺少视频帧处理/ : /剩余时长不足/).waitFor();
    await ui.blocked();
  });
}

test('ordinary canvas handles rotated frames without OffscreenCanvas', async t => {
  const ui = await workbench(t, { initial: [2], rotated: true });
  assert.equal(await ui.hint(), '');
  await ui.open();
  await ui.allowed();
  assert.deepEqual(await ui.page.evaluate(() => window.upload), [180, 320, true, false]);
});

test('ordinary canvas cannot hide a missing video frame API', async t => {
  const ui = await workbench(t, { initial: [1, 2] });
  await ui.open();
  assert.match(await ui.hint(), /当前缺少视频帧处理。/);
  await ui.blocked();
});

test('a failed rotated frame stops before session creation despite passing the capability checks', async t => {
  const ui = await workbench(t, { initial: [2], rotated: true, failFrame: true });
  await ui.open();
  assert.equal(await ui.hint(), '');
  await ui.failsPreflight();
});

test('normal preview and selection reach the simulated session endpoint', async t => {
  const ui = await workbench(t);
  await ui.open();
  await ui.allowed();
});

test('no selection remains blocked', async t => {
  const ui = await workbench(t, { empty: true });
  await ui.open();
  assert.equal(await ui.hint(), '');
  await ui.blocked();
});

test('camera denial has priority over missing video features', async t => {
  const ui = await workbench(t, { initial: [1], denied: true });
  await ui.open();
  assert.doesNotMatch(await ui.hint(), /缺少/);
  await ui.blocked();
});

test('camera API unavailable takes priority over other missing features', async t => {
  const ui = await workbench(t, { initial: [0], noCamera: true });
  assert.match(await ui.hint(), /无法访问摄像头/);
  assert(await ui.page.getByRole('button', { name: '打开摄像头' }).isDisabled());
  await ui.blocked();
});
