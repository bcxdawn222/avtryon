import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApi, formatDuration, formatSpan, type LoginRequest } from './api';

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
    const request = { mode: 'invite', code: 'invite-code', id: 'puzzle', offset: 120 } satisfies LoginRequest;
    await api.login(request, true);
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual(request);
    expect(api.signedIn.value).toBe(true);
    expect(await api.me()).toEqual({ name: 'owner', balanceMs: 5 });
    expect((fetchImpl.mock.calls[1]?.[1]?.headers as Record<string, string>).Authorization).toBe(`Bearer ${'t'.repeat(40)}`);
    expect(createApi('http://api.test/api', fetchImpl, storage).signedIn.value).toBe(true);
  });

  it('password and binding submit the puzzle and never save credentials; remembering is optional', async () => {
    const storage = memory();
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, _init?: RequestInit) =>
      String(url).endsWith('/puzzle') ? json(200, { id: 'p1', image: 'sky', piece: 'tile' }) : json(200, { token: 'issued' }));
    const api = createApi('http://api.test/api', fetchImpl, storage);
    const puzzle = await api.puzzle('bind');
    expect(fetchImpl.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ mode: 'bind' }));
    const fields = { username: 'member', password: 'for this test', id: puzzle.id, offset: 102 };
    const request = { ...fields, mode: 'bind', code: 'trial-code' } satisfies LoginRequest;
    await api.login(request, true);
    expect(fetchImpl.mock.calls[1]?.[1]?.body).toBe(JSON.stringify(request));
    expect([...storage.data.values()]).toEqual(['issued']);
    await api.signOut();
    expect(storage.data.size).toBe(0);
    await api.login({ ...fields, mode: 'password' }, false);
    expect(api.signedIn.value).toBe(true);
    expect(storage.data.size).toBe(0);
    expect(createApi('http://api.test/api', fetchImpl, storage).signedIn.value).toBe(false);
  });

  it('web uses a same-origin session and never stores or sends a bearer, including on logout', async () => {
    const storage = memory();
    const send = vi.fn(async (url: RequestInfo | URL, _init?: RequestInit) =>
      String(url).endsWith('/login') ? json(200, { signedIn: true }) : json(200, { pageSession: 'page-1' }));
    const api = createApi('/avtryon/api', send, storage);
    await api.login({ mode: 'invite', code: 'invite-code', id: 'p1', offset: 108 }, false);
    expect(api.signedIn.value).toBe(true);
    await api.signOut();
    expect(api.signedIn.value).toBe(false);
    expect(send.mock.calls.map(([url]) => url)).toEqual(['/avtryon/api/login', '/avtryon/api/me', '/avtryon/api/logout']);
    for (const [, init] of send.mock.calls) {
      expect(init).toMatchObject({ credentials: 'same-origin', redirect: 'error', headers: { 'X-Mira-Web': '1' } });
      expect(new Headers(init?.headers).has('Authorization')).toBe(false);
    }
    expect(storage.data.size).toBe(0);
  });

  it('binds a web tab to its restored account and stops on a changed login', async () => {
    const send = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const label = new Headers(init?.headers).get('X-Mira-Page');
      return label === 'first' ? json(401, { code: 'SESSION_CHANGED', message: '登录已变更' }) : json(200, { pageSession: 'first' });
    });
    const api = createApi('/avtryon/api', send);
    await api.restore();
    await expect(api.ticket()).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
    expect(api.signedIn.value).toBe(false);
    await expect(api.ticket()).rejects.toMatchObject({ status: 401 });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('a 401 signs out; a wrong code at login does not', async () => {
    const storage = memory();
    storage.setItem('avtryon.login', 'old');
    const api = createApi('http://api.test/api', async () => json(401, { code: 'NOT_SIGNED_IN', message: '请先登录' }), storage);
    await expect(api.login({ mode: 'invite', code: 'bad-code-1', id: 'puzzle', offset: 105 }, false)).rejects.toMatchObject({ status: 401 });
    expect(api.signedIn.value).toBe(true);
    await expect(api.me()).rejects.toBeInstanceOf(ApiError);
    expect(api.signedIn.value).toBe(false);
    expect(storage.data.has('avtryon.login')).toBe(false);
  });

  it('a delayed 401 from the previous session does not sign the new account out', async () => {
    const storage = memory();
    storage.setItem('avtryon.login', 'previous');
    let finish = () => {};
    const stale = new Promise<Response>((resolve) => { finish = () => resolve(json(401, { code: 'NOT_SIGNED_IN' })); });
    const api = createApi('http://api.test/api', async (url) => String(url).endsWith('/me') ? stale : json(200, { token: 'new' }), storage);
    const previous = api.me();
    await api.signOut();
    await api.login({ mode: 'password', username: 'member', password: 'for this test', id: 'p1', offset: 106 }, true);
    finish();
    await expect(previous).rejects.toMatchObject({ status: 401 });
    expect(api.signedIn.value).toBe(true);
    expect([...storage.data.values()]).toEqual(['new']);
  });

  it('an error without our code shows a plain Chinese line, not the raw text', async () => {
    const api = createApi('http://api.test/api', async () => json(404, { message: 'Route GET:/api/me/usage not found', error: 'Not Found', statusCode: 404 }), memory());
    await expect(api.me()).rejects.toMatchObject({ status: 404, code: 'HTTP_ERROR', message: '幻映 Live 服务版本不对，请重启服务后再试' });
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
