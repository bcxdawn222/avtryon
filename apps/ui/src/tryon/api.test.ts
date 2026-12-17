import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApi, formatDuration, formatSpan } from './api';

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

  it('an error without our code shows a plain Chinese line, not the raw text', async () => {
    const api = createApi('http://api.test/api', async () => json(404, { message: 'Route GET:/api/me/usage not found', error: 'Not Found', statusCode: 404 }), memory());
    await expect(api.me()).rejects.toMatchObject({ status: 404, code: 'HTTP_ERROR', message: 'avtryon 服务版本不对，请重启服务后再试' });
    const bad = createApi('http://api.test/api', async () => new Response('<html>bad gateway</html>', { status: 502 }), memory());
    await expect(bad.me()).rejects.toMatchObject({ status: 502, message: '请求失败（502）' });
  });

  it('server errors keep their code and message; no network is OFFLINE', async () => {
    const api = createApi('http://api.test/api', async () => json(402, { code: 'TIME_EXHAUSTED', message: '时长用完了' }), memory());
    await expect(api.ticket()).rejects.toMatchObject({ status: 402, code: 'TIME_EXHAUSTED', message: '时长用完了' });
    const offline = createApi('http://api.test/api', async () => { throw new TypeError('Failed to fetch'); }, memory());
    await expect(offline.garments()).rejects.toMatchObject({ status: 0, code: 'OFFLINE' });
  });

  it('usage fetches /me/usage with the bearer token and signs out on 401', async () => {
    const storage = memory();
    storage.setItem('avtryon.login', 'tok');
    const payload = { balanceMs: 3_900_000, sessions: [{ startedAt: 1_800_000_000_000, chargedMs: 60_000, state: 'closed' as const }] };
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => json(200, payload));
    const api = createApi('http://api.test/api', fetchImpl, storage);
    expect(await api.usage()).toEqual(payload);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://api.test/api/me/usage');
    expect((fetchImpl.mock.calls[0]?.[1]?.headers as Record<string, string>).Authorization).toBe('Bearer tok');

    const expired = createApi('http://api.test/api', async () => json(401, { code: 'NOT_SIGNED_IN', message: '请先登录' }), storage);
    await expect(expired.usage()).rejects.toMatchObject({ status: 401 });
    expect(expired.signedIn.value).toBe(false);
  });

  it('uploadGarment, updateGarment, and removeGarment send the expected requests and sign out on 401', async () => {
    const storage = memory();
    storage.setItem('avtryon.login', 'tok');
    const created = { id: 'm1', name: '白衬衫', url: 'https://cos.test/m1.png', kind: 'top' as const, mine: true };
    const updated = { ...created, name: '真丝衬衫', kind: 'dress' as const };
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') return json(200, created);
      if (init?.method === 'PATCH') return json(200, updated);
      return json(200, { ok: true });
    });
    const api = createApi('http://api.test/api', fetchImpl, storage);

    const blob = new Blob(['png-bytes'], { type: 'image/png' });
    expect(await api.uploadGarment(blob, '白衬衫', 'top')).toEqual(created);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(`http://api.test/api/garments?name=${encodeURIComponent('白衬衫')}&kind=top`);
    expect(fetchImpl.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(fetchImpl.mock.calls[0]?.[1]?.body).toBe(blob);
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toEqual({ Authorization: 'Bearer tok', 'Content-Type': 'image/png' });

    expect(await api.updateGarment('m1', { name: '真丝衬衫', kind: 'dress' })).toEqual(updated);
    expect(fetchImpl.mock.calls[1]?.[0]).toBe('http://api.test/api/garments/m1');
    expect(fetchImpl.mock.calls[1]?.[1]?.method).toBe('PATCH');
    expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body))).toEqual({ name: '真丝衬衫', kind: 'dress' });
    expect(fetchImpl.mock.calls[1]?.[1]?.headers).toEqual({ Authorization: 'Bearer tok', 'Content-Type': 'application/json' });

    expect(await api.removeGarment('m1')).toEqual({ ok: true });
    expect(fetchImpl.mock.calls[2]?.[0]).toBe('http://api.test/api/garments/m1');
    expect(fetchImpl.mock.calls[2]?.[1]?.method).toBe('DELETE');
    expect(fetchImpl.mock.calls[2]?.[1]?.headers).toEqual({ Authorization: 'Bearer tok' });

    const expired = createApi('http://api.test/api', async () => json(401, { code: 'NOT_SIGNED_IN', message: '请先登录' }), storage);
    await expect(expired.removeGarment('m1')).rejects.toMatchObject({ status: 401 });
    expect(expired.signedIn.value).toBe(false);
  });
});

describe('formatDuration', () => {
  it('formats zero, sub-minute, hours and minutes, and clamps negatives to zero', () => {
    expect(formatDuration(0)).toBe('0 小时 0 分钟');
    expect(formatDuration(59_000)).toBe('0 小时 0 分钟');
    expect(formatDuration(65 * 60_000)).toBe('1 小时 5 分钟');
    expect(formatDuration(-1)).toBe('0 小时 0 分钟');
    expect(formatDuration(-90_000)).toBe('0 小时 0 分钟');
  });
});

describe('formatSpan', () => {
  it('keeps seconds, so a short paid session never reads as zero', () => {
    expect(formatSpan(0)).toBe('0 秒');
    expect(formatSpan(38_593)).toBe('39 秒');
    expect(formatSpan(192_000)).toBe('3 分 12 秒');
    expect(formatSpan(65 * 60_000)).toBe('1 小时 5 分');
    expect(formatSpan(-5)).toBe('0 秒');
  });
});
