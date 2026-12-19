import { describe, expect, it, vi } from 'vitest';
import {
  LOW_BALANCE_MS,
  checkAccount,
  checkAudio,
  checkCamera,
  checkLook,
  checkService,
  checkVcam,
  evaluateChecks,
  probeHealth,
  summarizeChecks,
  type PreliveSnapshot,
} from './checks';

function readySnapshot(): PreliveSnapshot {
  return {
    camera: { kind: 'on', label: 'USB Camera' },
    service: { kind: 'ok' },
    account: { kind: 'ok', name: '主播A', balanceMs: 30 * 60_000 },
    vcam: { inHost: true, sharedWithHost: true, readout: 'gpu' },
    chosen: { name: '黑色西装' },
  };
}

describe('checkCamera', () => {
  it('covers on (with and without name), opening, off, lost, and every failure reason', () => {
    expect(checkCamera({ kind: 'on', label: 'Logitech C920' })).toEqual({
      id: 'camera',
      level: 'ok',
      text: '已打开：Logitech C920',
    });
    expect(checkCamera({ kind: 'on', label: '' })).toEqual({
      id: 'camera',
      level: 'ok',
      text: '已打开摄像头',
    });
    expect(checkCamera({ kind: 'opening' })).toMatchObject({ id: 'camera', level: 'warn', fix: expect.any(String) });
    expect(checkCamera({ kind: 'off' })).toMatchObject({ id: 'camera', level: 'bad', fix: expect.any(String) });
    expect(checkCamera({ kind: 'lost', label: 'USB Cam' })).toMatchObject({
      id: 'camera',
      level: 'bad',
      text: expect.stringContaining('USB Cam'),
      fix: expect.any(String),
    });
    expect(checkCamera({ kind: 'lost', label: '' })).toMatchObject({ id: 'camera', level: 'bad', text: '摄像头断开了' });

    for (const reason of ['denied', 'notFound', 'busy', 'other'] as const) {
      const res = checkCamera({ kind: 'failed', reason });
      expect(res.id).toBe('camera');
      expect(res.level).toBe('bad');
      expect(res.fix).toBeTruthy();
    }
  });
});

describe('checkService', () => {
  it('covers ok, timeout, HTTP error status, and offline error', () => {
    expect(checkService({ kind: 'ok' })).toEqual({ id: 'service', level: 'ok', text: '幻映 Live 服务连接正常' });
    expect(checkService({ kind: 'timeout' })).toMatchObject({
      id: 'service',
      level: 'bad',
      text: expect.stringContaining('超时'),
      fix: expect.any(String),
    });
    expect(checkService({ kind: 'bad', status: 503 })).toMatchObject({
      id: 'service',
      level: 'bad',
      text: expect.stringContaining('503'),
      fix: expect.any(String),
    });
    expect(checkService({ kind: 'bad' })).toMatchObject({
      id: 'service',
      level: 'bad',
      text: '连不上 幻映 Live 服务',
      fix: expect.any(String),
    });
  });
});

describe('checkAccount', () => {
  it('covers signedOut, error, zero/negative balance, low balance (<10m), and healthy balance (>=10m)', () => {
    expect(checkAccount({ kind: 'signedOut' })).toMatchObject({ id: 'account', level: 'bad', fix: expect.any(String) });
    expect(checkAccount({ kind: 'error', message: '连不上服务' })).toMatchObject({
      id: 'account',
      level: 'bad',
      text: expect.stringContaining('连不上服务'),
      fix: expect.any(String),
    });
    expect(checkAccount({ kind: 'ok', name: 'A', balanceMs: 0 })).toMatchObject({ id: 'account', level: 'bad', fix: expect.any(String) });
    expect(checkAccount({ kind: 'ok', name: 'A', balanceMs: -500 })).toMatchObject({ id: 'account', level: 'bad', fix: expect.any(String) });
    expect(checkAccount({ kind: 'ok', name: 'A', balanceMs: Number.NaN })).toMatchObject({ id: 'account', level: 'bad' });

    expect(checkAccount({ kind: 'ok', name: 'A', balanceMs: 30_000 })).toMatchObject({
      id: 'account',
      level: 'warn',
      text: expect.stringContaining('不足 1 分钟'),
      fix: expect.any(String),
    });
    expect(checkAccount({ kind: 'ok', name: 'A', balanceMs: LOW_BALANCE_MS - 1 })).toMatchObject({
      id: 'account',
      level: 'warn',
      text: expect.stringContaining('9 分钟'),
      fix: expect.any(String),
    });

    expect(checkAccount({ kind: 'ok', name: 'A', balanceMs: LOW_BALANCE_MS })).toEqual({
      id: 'account',
      level: 'ok',
      text: '已登录（A），剩余 10 分钟',
    });
    expect(checkAccount({ kind: 'ok', name: 'A', balanceMs: 60 * 60_000 })).toEqual({
      id: 'account',
      level: 'ok',
      text: '已登录（A），剩余 1 小时',
    });
    expect(checkAccount({ kind: 'ok', name: 'A', balanceMs: 75 * 60_000 })).toEqual({
      id: 'account',
      level: 'ok',
      text: '已登录（A），剩余 1 小时 15 分钟',
    });
  });
});

describe('checkVcam', () => {
  it('covers browser preview skip, missing host link, no frame yet, gpu readout, and cpu readout', () => {
    expect(checkVcam({ inHost: false, sharedWithHost: false, readout: null })).toEqual({
      id: 'vcam',
      level: 'skip',
      text: '只在桌面版里检查',
    });
    expect(checkVcam({ inHost: true, sharedWithHost: false, readout: null })).toMatchObject({
      id: 'vcam',
      level: 'bad',
      fix: expect.any(String),
    });
    expect(checkVcam({ inHost: true, sharedWithHost: true, readout: null })).toMatchObject({
      id: 'vcam',
      level: 'warn',
      fix: expect.any(String),
    });
    expect(checkVcam({ inHost: true, sharedWithHost: true, readout: 'gpu' })).toEqual({
      id: 'vcam',
      level: 'ok',
      text: 'avtryon Camera 正在送帧（GPU 读出）',
    });
    expect(checkVcam({ inHost: true, sharedWithHost: true, readout: 'cpu' })).toEqual({
      id: 'vcam',
      level: 'ok',
      text: 'avtryon Camera 正在送帧（CPU 读出）',
    });
  });
});

describe('checkLook', () => {
  it('covers chosen and empty', () => {
    expect(checkLook({ name: '风衣' })).toEqual({ id: 'look', level: 'ok', text: '已选：风衣' });
    expect(checkLook(null)).toMatchObject({ id: 'look', level: 'bad', fix: expect.any(String) });
  });
});

describe('checkAudio', () => {
  it('covers off, running and failed virtual-microphone routes', () => {
    expect(checkAudio({ enabled: false, running: false, error: '', output: '' })).toMatchObject({ id: 'audio', level: 'warn' });
    expect(checkAudio({ enabled: true, running: true, error: '', output: 'CABLE Input' })).toEqual({
      id: 'audio', level: 'ok', text: '虚拟麦克风运行中 → CABLE Input',
    });
    expect(checkAudio({ enabled: true, running: false, error: '没有麦克风权限', output: '' })).toMatchObject({
      id: 'audio', level: 'bad', text: '没有麦克风权限', fix: expect.any(String),
    });
  });

  it('is appended only when an audio snapshot is supplied', () => {
    const withAudio = evaluateChecks({ ...readySnapshot(), audio: { enabled: true, running: true, error: '', output: 'CABLE Input' } });
    expect(withAudio.map((i) => i.id)).toContain('audio');
    expect(evaluateChecks(readySnapshot()).map((i) => i.id)).toEqual(['camera', 'service', 'account', 'vcam', 'look']);
  });
});

describe('evaluateChecks & summarizeChecks', () => {
  it('returns all 5 items in order and marks ready when every check is ok', () => {
    const items = evaluateChecks(readySnapshot());
    expect(items.map((i) => i.id)).toEqual(['camera', 'service', 'account', 'vcam', 'look']);
    expect(items.every((i) => i.level === 'ok')).toBe(true);
    expect(summarizeChecks(items)).toEqual({ ready: true, level: 'ok', text: '可以开播了' });
  });

  it('summarizes warn, bad, and browser skip states accurately', () => {
    const warnItems = evaluateChecks({ ...readySnapshot(), account: { kind: 'ok', name: 'A', balanceMs: 5 * 60_000 } });
    expect(summarizeChecks(warnItems)).toEqual({ ready: false, level: 'warn', text: '有 1 项需要注意' });

    const badItems = evaluateChecks({ ...readySnapshot(), camera: { kind: 'off' }, chosen: null });
    expect(summarizeChecks(badItems)).toEqual({ ready: false, level: 'bad', text: '还有 2 项未通过，先按提示处理' });

    const skipItems = evaluateChecks({ ...readySnapshot(), vcam: { inHost: false, sharedWithHost: false, readout: null } });
    expect(summarizeChecks(skipItems)).toMatchObject({ ready: false, level: 'skip' });
  });
});

describe('probeHealth', () => {
  it('calls base + /health and maps ok, HTTP status, network error, and timeout', async () => {
    const okFetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    expect(await probeHealth('http://api.test/api', okFetch, 200)).toEqual({ kind: 'ok' });
    expect(okFetch.mock.calls[0]?.[0]).toBe('http://api.test/api/health');

    const failFetch = vi.fn(async () => new Response('err', { status: 502 }));
    expect(await probeHealth('http://api.test/api', failFetch, 200)).toEqual({ kind: 'bad', status: 502 });

    const offlineFetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await probeHealth('http://api.test/api', offlineFetch, 200)).toEqual({ kind: 'bad' });

    const slowFetch = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    expect(await probeHealth('http://api.test/api', slowFetch, 30)).toEqual({ kind: 'timeout' });
  });
});
