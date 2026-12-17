import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_BASE, AdminApiError, buildRequestUrl, createAdminClient, me, setMe } from './api';
import { navigate, parseHash, route } from './router';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('buildRequestUrl', () => {
  it('substitutes path params and appends remaining params as query string', () => {
    expect(buildRequestUrl('GET /overview')).toEqual({
      method: 'GET',
      url: `${API_BASE}/overview`,
    });
    expect(buildRequestUrl('PATCH /accounts/:id', { id: 42 })).toEqual({
      method: 'PATCH',
      url: `${API_BASE}/accounts/42`,
    });
    expect(buildRequestUrl('DELETE /uploads/:kind/:id', { kind: 'garment', id: 7 })).toEqual({
      method: 'DELETE',
      url: `${API_BASE}/uploads/garment/7`,
    });
    expect(buildRequestUrl('GET /uploads', { accountId: 3, kind: 'character', removed: 0 })).toEqual({
      method: 'GET',
      url: `${API_BASE}/uploads?accountId=3&kind=character&removed=0`,
    });
    expect(buildRequestUrl('POST /garments', { name: '白衬衫', kind: 'top' })).toEqual({
      method: 'POST',
      url: `${API_BASE}/garments?name=${encodeURIComponent('白衬衫')}&kind=top`,
    });
    expect(buildRequestUrl('GET /audit', { action: '', limit: 100 })).toEqual({
      method: 'GET',
      url: `${API_BASE}/audit?limit=100`,
    });
  });

  it('throws when a required path parameter is missing', () => {
    expect(() => buildRequestUrl('POST /sessions/:ticketId/revoke')).toThrow(/ticketId/);
  });
});

describe('createAdminClient', () => {
  beforeEach(() => {
    setMe({ name: 'owner', lastLoginAt: null });
    navigate('/overview');
  });

  it('sends same-origin credentials and encodes JSON or Blob payloads', async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => json(200, { ok: true }));
    const client = createAdminClient({ fetchImpl });

    await client.call('PATCH /accounts/:id', { id: 5 }, { note: '主号' });
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('/avtryon/api/admin/accounts/5');
    expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: '主号' }),
    });

    const blob = new Blob(['img'], { type: 'image/png' });
    await client.call('POST /garments', { name: '外套', kind: 'top' }, blob);
    expect(fetchImpl.mock.calls[1]?.[0]).toBe(`/avtryon/api/admin/garments?name=${encodeURIComponent('外套')}&kind=top`);
    expect(fetchImpl.mock.calls[1]?.[1]).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'image/png' },
      body: blob,
    });
  });

  it('redirects to #/login and clears me on 401 for protected routes', async () => {
    const fetchImpl = vi.fn(async () =>
      json(401, { success: false, code: 'NOT_SIGNED_IN', message: '登录已过期，请重新登录' }),
    );
    const client = createAdminClient({ fetchImpl });

    await expect(client.call('GET /accounts')).rejects.toMatchObject({
      status: 401,
      code: 'NOT_SIGNED_IN',
      message: '登录已过期，请重新登录',
    });
    expect(me.value).toBeNull();
    expect(route.value.name).toBe('login');
    expect(window.location.hash).toBe('#/login');
  });

  it('does not redirect away on 401 from login and surfaces AdminError message', async () => {
    const onUnauthorized = vi.fn();
    const fetchImpl = vi.fn(async () =>
      json(401, { success: false, code: 'INVALID_CREDENTIALS', message: '密码或验证码不对' }),
    );
    const client = createAdminClient({ fetchImpl, onUnauthorized });

    await expect(
      client.call('POST /login', undefined, { name: 'owner', password: 'secret', totpCode: '000000' }),
    ).rejects.toBeInstanceOf(AdminApiError);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('maps network errors to OFFLINE and non-JSON errors to HTTP_ERROR', async () => {
    const offline = createAdminClient({
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    await expect(offline.call('GET /overview')).rejects.toMatchObject({ status: 0, code: 'OFFLINE' });

    const bad = createAdminClient({
      fetchImpl: async () => new Response('<html>502</html>', { status: 502 }),
    });
    await expect(bad.call('GET /overview')).rejects.toMatchObject({ status: 502, code: 'HTTP_ERROR', message: '请求失败（502）' });
  });
});

describe('parseHash', () => {
  it('parses setup tokens, named routes, and falls back to overview', () => {
    expect(parseHash('#/setup/abc%20123')).toEqual({ name: 'setup', token: 'abc 123' });
    expect(parseHash('#/login')).toEqual({ name: 'login' });
    expect(parseHash('#/accounts')).toEqual({ name: 'accounts' });
    expect(parseHash('')).toEqual({ name: 'overview' });
    expect(parseHash('#/unknown')).toEqual({ name: 'overview' });
  });
});
