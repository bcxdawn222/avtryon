import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, ref } from 'vue';
import { api, createApi } from '../tryon/api';
import { readRelease, useUpdates } from './updates';

const base = 'https://updates.test/avtryon/api';
const manifest = {
  version: 'v0.10.0', url: 'https://updates.test/avtryon/releases/avtryon-v0.10.0-win-x64.zip',
  notes: ['画面更稳定'], sha256: 'A2'.repeat(32),
};

describe('desktop releases', () => {
  it('compares stable tags numerically and ignores the current and earlier versions', () => {
    expect(readRelease(manifest, '0.9.9', base)).toMatchObject({ version: '0.10.0', sha256: 'a2'.repeat(32) });
    expect(readRelease(manifest, '0.10.0', base)).toBeNull();
    expect(readRelease(manifest, '1.0.0', base)).toBeNull();
  });

  it.each(['0.10.0-beta', '0.10.0+dev', '0.10.0.1', '00.10.0', 'v1', null])('rejects %s', version => {
    expect(() => readRelease({ ...manifest, version }, '0.9.9', base)).toThrow('Invalid version');
  });

  it('requires the exact HTTPS origin and versioned archive, notes and digest', () => {
    for (const change of [
      { url: manifest.url.replace('updates.test', 'updates.test.invalid') },
      { url: manifest.url.replace('0.10.0', '0.9.9') }, { url: manifest.url + '?other' },
      { url: 'javascript:alert(1)' }, { notes: [42] }, { sha256: '' }, { sha256: 'Z'.repeat(64) },
    ]) expect(() => readRelease({ ...manifest, ...change }, '0.9.9', base)).toThrow();
    const http = { ...manifest, url: manifest.url.replace('https:', 'http:') };
    expect(() => readRelease(http, '0.9.9', base.replace('https:', 'http:'))).toThrow();
  });

  it('never sends account credentials or invalidates the session on a failed public check', async () => {
    const storage = { getItem: () => 'test-only', setItem: vi.fn(), removeItem: vi.fn() };
    const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 401 }));
    const api = createApi(base, fetcher, storage);
    await expect(api.updateInfo()).rejects.toThrow('401');
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ credentials: 'omit', redirect: 'error', cache: 'no-store' });
    expect(fetcher.mock.calls[0]?.[1]?.headers).toBeUndefined();
    expect(api.signedIn.value).toBe(true);
    expect(storage.removeItem).not.toHaveBeenCalled();
  });
});

const release = (version: string) => ({
  version: `v${version}`, notes: [], sha256: 'AB'.repeat(32),
  url: new URL(`../releases/avtryon-v${version}-win-x64.zip`, `${__API_BASE__}/`).href,
});
let unmount: (() => void) | undefined;

async function mount(busy = ref(false)) {
  unmount?.();
  let updates: ReturnType<typeof useUpdates> | undefined;
  const element = document.createElement('div');
  const app = createApp({ setup() { updates = useUpdates(() => busy.value); return () => null; } });
  app.mount(element);
  unmount = () => app.unmount();
  if (!updates) throw new Error('Expected mounted updates');
  const state = updates;
  await vi.waitFor(() => expect(state.available.value?.version).toBe('0.3.0'));
  return state;
}

describe('update deferral for the window session', () => {
  afterEach(() => {
    unmount?.();
    unmount = undefined;
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  it('remembers Later after the app remounts, but not in a fresh session', async () => {
    vi.spyOn(api, 'updateInfo').mockResolvedValue(release('0.3.0'));
    const updates = await mount();
    expect(updates.dialog.value?.version).toBe('0.3.0');
    updates.dismiss();
    const reloaded = await mount();
    expect(reloaded.dialog.value).toBeNull();
    await reloaded.check();
    expect(reloaded.dialog.value?.version).toBe('0.3.0');
    sessionStorage.clear();
    expect((await mount()).dialog.value?.version).toBe('0.3.0');
  });

  it('remembers individually dismissed versions when the manifest rolls back', async () => {
    const request = vi.spyOn(api, 'updateInfo').mockResolvedValue(release('0.3.0'));
    const busy = ref(false);
    const updates = await mount(busy);
    updates.dismiss();
    busy.value = true;
    request.mockResolvedValue(release('0.3.1'));
    await updates.check('background');
    expect(updates.notice.value?.version).toBe('0.3.1');
    updates.dismiss();
    busy.value = false;
    request.mockResolvedValue(release('0.3.0'));
    await updates.check('background');
    expect(updates.available.value?.version).toBe('0.3.0');
    expect(updates.dialog.value).toBeNull();
    expect(updates.notice.value).toBeNull();
    await updates.check();
    expect(updates.dialog.value?.version).toBe('0.3.0');
  });

  it.each(['access', 'write'] as const)('still defers in the current page and permits manual check if storage %s fails', async failure => {
    const denied = () => { throw new DOMException('Storage unavailable', 'SecurityError'); };
    if (failure === 'access') vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(denied);
    else vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied);
    vi.spyOn(api, 'updateInfo').mockResolvedValue(release('0.3.0'));
    const updates = await mount();
    expect(updates.dialog.value?.version).toBe('0.3.0');
    updates.dismiss();
    await updates.check('background');
    expect(updates.dialog.value).toBeNull();
    await updates.check();
    expect(updates.dialog.value?.version).toBe('0.3.0');
  });
});
