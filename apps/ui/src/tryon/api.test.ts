import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApi } from './api';

function memory() {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe('api client', () => {
  it('login keeps the token and sends it as a bearer', async () => {
    const storage = memory();
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) =>
      String(url).endsWith('/login') ? json(200, { token: 't'.repeat(40) }) : json(200, { name: 'owner', balanceMs: 5 }));
    const api = createApi('http://api.test/api', fetchImpl, storage);
    expect(api.signedIn.value).toBe(false);
    await api.login('  invite-code  ');
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({ code: 'invite-code' });
    expect(api.signedIn.value).toBe(true);
    expect(await api.me()).toEqual({ name: 'owner', balanceMs: 5 });
    expect((fetchImpl.mock.calls[1]?.[1]?.headers as Record<string, string>).Authorization).toBe(`Bearer ${'t'.repeat(40)}`);
    expect(createApi('http://api.test/api', fetchImpl, storage).signedIn.value).toBe(true);
  });

  it('a 401 signs out; a wrong code at login does not', async () => {
    const storage = memory();
    storage.setItem('avtryon.login', 'old');
    const api = createApi('http://api.test/api', async () => json(401, { code: 'NOT_SIGNED_IN', message: '请先登录' }), storage);
    await expect(api.login('bad-code-1')).rejects.toMatchObject({ status: 401 });
    expect(api.signedIn.value).toBe(true);
    await expect(api.me()).rejects.toBeInstanceOf(ApiError);
    expect(api.signedIn.value).toBe(false);
    expect(storage.data.has('avtryon.login')).toBe(false);
  });

  it('server errors keep their code and message; no network is OFFLINE', async () => {
    const api = createApi('http://api.test/api', async () => json(402, { code: 'TIME_EXHAUSTED', message: '时长用完了' }), memory());
    await expect(api.ticket()).rejects.toMatchObject({ status: 402, code: 'TIME_EXHAUSTED', message: '时长用完了' });
    const offline = createApi('http://api.test/api', async () => { throw new TypeError('Failed to fetch'); }, memory());
    await expect(offline.garments()).rejects.toMatchObject({ status: 0, code: 'OFFLINE' });
  });
});
