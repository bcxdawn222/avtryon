import { describe, expect, it, vi } from 'vitest';
import { createApi } from '../tryon/api';
import { readRelease } from './updates';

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
