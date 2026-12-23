import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createApp, h, nextTick, ref } from 'vue';
import { api } from '../tryon/api';
import UpdateDialog from './UpdateDialog.vue';
import { useUpdates } from './updates';

const manifest = {
  version: 'v0.2.4', notes: ['优化画面'], sha256: 'AB'.repeat(32),
  url: new URL('../releases/avtryon-v0.2.4-win-x64.zip', `${__API_BASE__}/`).href,
};
const root = document.createElement('div');
const chrome = window.chrome ??= {};
let unmount: (() => void) | undefined;

async function mount(busy = ref(false)) {
  const check = vi.spyOn(api, 'updateInfo').mockResolvedValue(manifest);
  const isBusy = () => busy.value;
  const app = createApp({
    setup() {
      const { dialog, available, message, check, notice, dismiss } = useUpdates(isBusy);
      return () => [
        h('button', { id: 'check', onClick: () => check() }, available.value?.version),
        h('output', message.value),
        notice.value && h('button', { id: 'later', onClick: dismiss }, notice.value.version),
        dialog.value && h(UpdateDialog, { release: dialog.value, isBusy, onDismiss: dismiss }),
      ];
    },
  });
  document.body.append(root);
  app.mount(root);
  unmount = () => app.unmount();
  await vi.waitFor(() => expect(root.querySelector('#check')?.textContent).toBe('0.2.4'));
  return check;
}

function fakeBridge() {
  const postMessage = vi.fn();
  const webview = Object.assign(new EventTarget(), { postMessage });
  Object.defineProperty(chrome, 'webview', { value: webview, configurable: true });
  const reply = (data: unknown) => webview.dispatchEvent(new MessageEvent('message', { data }));
  function probeId(): string {
    const request: unknown = postMessage.mock.lastCall?.[0];
    if (!request || typeof request !== 'object' || !('id' in request) || typeof request.id !== 'string') {
      throw new Error('Expected an update probe');
    }
    expect(request).toEqual({ t: 'probeUpdate', id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    return request.id;
  }
  const available = (id: string) => reply({ t: 'updateAvailable', id });
  return { postMessage, reply, webview, probeId, available };
}

const modal = () => root.querySelector('dialog')!;
const update = () => root.querySelector<HTMLButtonElement>('dialog .primary')!;
const later = () => root.querySelector<HTMLButtonElement>('dialog button')!;
const manual = () => root.querySelector<HTMLButtonElement>('#check')!.click();

afterEach(() => {
  unmount?.();
  unmount = undefined;
  vi.useRealTimers();
  root.remove();
  delete chrome.webview;
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('desktop update dialog', () => {
  it('opens on startup, defers without installing, only reopens on manual check', async () => {
    const { postMessage } = fakeBridge();
    const check = await mount();
    expect(modal().matches(':modal')).toBe(true);
    expect(modal().textContent).toContain('优化画面');
    later().click();
    await nextTick();
    window.dispatchEvent(new Event('online'));
    await nextTick();
    expect(check).toHaveBeenCalledTimes(2);
    expect(modal()).toBeNull();
    manual();
    await vi.waitFor(() => expect(modal()?.open).toBe(true));
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(modal()).toBeNull());
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('announces a release discovered while active without stealing focus and prompts when idle', async () => {
    const { postMessage } = fakeBridge();
    const busy = ref(true);
    const check = await mount(busy);
    expect(modal()).toBeNull();
    expect(root.querySelector('#later')?.textContent).toBe('0.2.4');
    root.querySelector<HTMLButtonElement>('#check')!.focus();
    window.dispatchEvent(new Event('online'));
    await nextTick();
    expect(check).toHaveBeenCalledTimes(2);
    expect(document.activeElement?.id).toBe('check');
    busy.value = false;
    await vi.waitFor(() => expect(modal()?.open).toBe(true));
    expect(root.querySelector('#later')).toBeNull();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('collapses the busy notice after 12 seconds but still prompts when idle', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const busy = ref(true);
    await mount(busy);
    vi.advanceTimersByTime(11_999);
    expect(root.querySelector('#later')).not.toBeNull();
    vi.advanceTimersByTime(1);
    await nextTick();
    expect(root.querySelector('#later')).toBeNull();
    window.dispatchEvent(new Event('online'));
    await nextTick();
    await nextTick();
    expect(root.querySelector('#later')).toBeNull();
    busy.value = false;
    await nextTick();
    expect(modal()?.open).toBe(true);
  });

  it('respects Later while busy and only prompts for a newer release on a background check', async () => {
    const busy = ref(true);
    const check = await mount(busy);
    root.querySelector<HTMLButtonElement>('#later')!.click();
    busy.value = false;
    await nextTick();
    window.dispatchEvent(new Event('online'));
    await nextTick();
    expect(modal()).toBeNull();
    expect(root.querySelector('#later')).toBeNull();
    check.mockResolvedValue({ ...manifest, version: '0.2.5', url: manifest.url.replace('0.2.4', '0.2.5') });
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(modal()?.textContent).toContain('0.2.5'));
  });

  it('defers a hidden-window reminder through another open dialog and discards a withdrawn release', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const check = await mount();
    expect(modal()).toBeNull();
    const other = document.createElement('dialog');
    document.body.append(other);
    try {
      other.showModal();
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      await nextTick();
      expect(modal()).toBeNull();
      other.close();
      await vi.waitFor(() => expect(modal()?.open).toBe(true));
      later().click();
      await nextTick();
      hidden.mockReturnValue(true);
      check.mockResolvedValueOnce({ ...manifest, version: '0.2.5', url: manifest.url.replace('0.2.4', '0.2.5') });
      window.dispatchEvent(new Event('online'));
      await vi.waitFor(() => expect(root.querySelector('#check')?.textContent).toBe('0.2.5'));
      check.mockResolvedValueOnce({ version: '0.0.0' });
      window.dispatchEvent(new Event('online'));
      await vi.waitFor(() => expect(root.querySelector('#check')?.textContent).toBe(''));
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      await nextTick();
      expect(modal()).toBeNull();
    } finally { other.remove(); }
  });

  it('shows a manual check while busy but blocks installation even before Vue repaints', async () => {
    const { postMessage } = fakeBridge();
    const busy = ref(true);
    await mount(busy);
    expect(modal()).toBeNull();
    manual();
    await vi.waitFor(() => expect(modal()?.open).toBe(true));
    expect(update().disabled).toBe(true);
    expect(modal().textContent).toContain('摄像头');
    busy.value = false;
    await nextTick();
    expect(update().disabled).toBe(false);
    busy.value = true;
    update().click();
    await nextTick();
    expect(update().disabled).toBe(true);
    expect(later().disabled).toBe(false);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('discards the probe if the session becomes busy before the matching reply', async () => {
    const { postMessage, probeId, available } = fakeBridge();
    const busy = ref(false);
    await mount(busy);
    update().click();
    const id = probeId();
    busy.value = true;
    available(id);
    await nextTick();
    expect(update().disabled).toBe(true);
    expect(later().disabled).toBe(false);
    busy.value = false;
    available(id);
    await nextTick();
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(update().disabled).toBe(false);
  });

  it('cancels a pending probe immediately on Later or Escape, including before unmount', async () => {
    const { postMessage, probeId, available } = fakeBridge();
    await mount();
    update().click();
    const first = probeId();
    await nextTick();
    expect(update().disabled).toBe(true);
    expect(later().disabled).toBe(false);
    later().click();
    available(first);
    await nextTick();
    expect(modal()).toBeNull();
    manual();
    await vi.waitFor(() => expect(modal()?.open).toBe(true));
    update().click();
    const second = probeId();
    expect(second).not.toBe(first);
    available(first);
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(modal()).toBeNull());
    available(second);
    expect(postMessage).toHaveBeenCalledTimes(2);
  });

  it('installs once per matching probe and locks dismissal and shortcuts through installation', async () => {
    const { postMessage, reply, webview, probeId, available } = fakeBridge();
    const remove = vi.spyOn(webview, 'removeEventListener');
    const check = await mount();
    update().click();
    update().click();
    const id = probeId();
    for (const data of [null, { t: 'other', id }, { t: 'updateAvailable' }, { t: 'updateAvailable', id: 1 },
      { t: 'updateStatus', stage: 'failed', message: 'stale' }]) reply(data);
    available('wrong-id');
    await nextTick();
    expect(update().textContent).toContain('准备');
    expect(postMessage).toHaveBeenCalledTimes(1);
    available(id);
    available(id);
    later().click();
    manual();
    await nextTick();
    expect(check).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenLastCalledWith({ t: 'installUpdate', version: '0.2.4', sha256: 'ab'.repeat(32) });
    for (const data of [null, { t: 'other', stage: 'failed', message: 'x' },
      { t: 'updateStatus', stage: 'failed', message: 1 }, { t: 'updateStatus', stage: 'done', message: 'x' }]) reply(data);
    await nextTick();
    expect(update().textContent).toContain('下载');
    for (const [stage, text] of [['downloading', '下载'], ['checking', '校验'], ['installing', '安装']]) {
      reply({ t: 'updateStatus', stage, message: `宿主：${text}` });
      await nextTick();
      expect(modal().textContent).toContain(`宿主：${text}`);
      expect(update().textContent).toContain(text);
      expect(update().disabled && later().disabled).toBe(true);
      expect(modal().dispatchEvent(new Event('cancel', { cancelable: true }))).toBe(false);
      await nextTick();
      expect(modal().matches(':modal')).toBe(true);
    }
    await userEvent.keyboard('{Escape}{Escape}{Enter}{Tab} ');
    expect(modal().matches(':modal')).toBe(true);
    expect(postMessage).toHaveBeenCalledTimes(2);
    for (const type of ['keydown', 'keyup']) {
      const space = new KeyboardEvent(type, { code: 'Space', bubbles: true, cancelable: true });
      expect(document.body.dispatchEvent(space)).toBe(false);
    }
    unmount?.();
    unmount = undefined;
    expect(remove).toHaveBeenCalledWith('message', expect.any(Function));
    expect(document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true }))).toBe(true);
  });

  it('expires only the probe, rejects late responses and never times out installation', async () => {
    const { postMessage, reply, probeId, available } = fakeBridge();
    await mount();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    update().click();
    const expired = probeId();
    reply({ t: 'updateStatus', stage: 'downloading', message: 'stale' });
    vi.advanceTimersByTime(9_999);
    await nextTick();
    expect(update().textContent).toContain('准备');
    vi.advanceTimersByTime(1);
    await nextTick();
    expect(modal().querySelector('[role=alert]')?.textContent).toContain('未响应');
    expect(later().disabled).toBe(false);
    available(expired);
    expect(postMessage).toHaveBeenCalledTimes(1);
    update().click();
    const current = probeId();
    expect(current).not.toBe(expired);
    available(expired);
    expect(postMessage).toHaveBeenCalledTimes(2);
    available(current);
    expect(postMessage).toHaveBeenCalledTimes(3);
    expect(postMessage).toHaveBeenLastCalledWith({ t: 'installUpdate', version: '0.2.4', sha256: 'ab'.repeat(32) });
    vi.advanceTimersByTime(300_000);
    await nextTick();
    expect(update().disabled && later().disabled).toBe(true);
    expect(update().textContent).toContain('下载');
    reply({ t: 'updateStatus', stage: 'failed', message: '下载超时' });
    await nextTick();
    expect(update().textContent).toBe('重试');
  });

  it('reports missing and broken bridges and allows retry after a host failure', async () => {
    await mount();
    update().click();
    await nextTick();
    expect(modal().querySelector('[role=alert]')?.textContent).toContain('桌面版');
    const { postMessage, reply, probeId, available } = fakeBridge();
    postMessage.mockImplementationOnce(() => { throw new Error('offline'); });
    update().click();
    await nextTick();
    expect(modal().textContent).toContain('无法启动');
    update().click();
    const failedId = probeId();
    postMessage.mockImplementationOnce(() => { throw new Error('install unavailable'); });
    available(failedId);
    await nextTick();
    expect(modal().textContent).toContain('无法启动');
    update().click();
    const id = probeId();
    expect(id).not.toBe(failedId);
    available(id);
    reply({ t: 'updateStatus', stage: 'failed', message: '校验未通过' });
    reply({ t: 'updateStatus', stage: 'installing', message: '过期消息' });
    await nextTick();
    expect(modal().querySelector('[role=alert]')?.textContent).toBe('校验未通过');
    expect(later().disabled).toBe(false);
    expect(update().textContent).toBe('重试');
    update().click();
    await nextTick();
    expect(update().disabled).toBe(true);
    expect(probeId()).not.toBe(id);
  });
});
