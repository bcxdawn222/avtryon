import { afterEach, describe, expect, it, vi } from 'vitest';
import { computed, shallowRef, watch } from 'vue';
import type { CameraStatus } from '../camera/camera';
import { sourceFor } from '../camera/feed';
import { ApiError } from './api';
import type { LinkOptions, XmaxLink } from './link';
import { characterLook, garmentLook, type Look } from './look';
import { EMPTY_STATS } from './stats';
import { createTryon } from './tryon';

const EPOCH = 1_800_000_000_000;
afterEach(() => { vi.restoreAllMocks(); });

const COAT = garmentLook({ id: 'g1', name: '外套', url: 'https://cdn.example/g1.jpg' });
const DRESS = garmentLook({ id: 'g2', name: '连衣裙', url: 'https://cdn.example/g2.jpg' });
const ME = characterLook({ id: 7, url: 'https://b.cos.ap-shanghai.myqcloud.com/u/7.png', createdAt: 0 }, '我的形象');
const HERO = characterLook({ id: 8, url: 'https://b.cos.ap-shanghai.myqcloud.com/u/8.png', createdAt: 0 }, '原创角色');
const cameraOn: CameraStatus = { kind: 'on', stream: document.createElement('canvas').captureStream(1), deviceId: 'c', label: 'Integrated Camera' };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(options: {
  ticket?: (character?: number | string) => Promise<{ ticket: string; expiresAt: number; model: string }>;
  failFirstStart?: boolean;
  startTrack?: () => Promise<MediaStreamTrack>;
} = {}) {
  const cameraStatus = shallowRef<CameraStatus>(cameraOn);
  const ticket = vi.fn(options.ticket ?? (async () => ({ ticket: 'av1.test', expiresAt: 0, model: 'x2.1' })));
  const links: { options: LinkOptions; link: XmaxLink & { closed: number; garments: string[] } }[] = [];
  const closeStaleSessions = vi.fn(async () => ({ closed: 1 }));
  const track = document.createElement('canvas').captureStream(1).getVideoTracks()[0]!;
  const openLink = vi.fn(async (o: LinkOptions) => {
    const link = {
      closed: 0,
      garments: [] as string[],
      async start(l: Look) {
        if (options.failFirstStart && links.length === 1) throw new Error('这张凭证已经建过会话');
        link.garments.push(l.key);
        return options.startTrack ? options.startTrack() : track;
      },
      async change(l: Look) { link.garments.push(l.key); },
      async close() { link.closed += 1; },
    };
    links.push({ options: o, link });
    return link;
  });
  let time = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => EPOCH + time);
  let frame = () => {};
  let check = () => {};
  const tryon = createTryon({
    api: { ticket, closeStaleSessions }, camera: { status: computed(() => cameraStatus.value) },
    cameraVideo: document.createElement('video'), openLink, now: () => time,
    watchFrames: (_v, onFrame) => ((frame = onFrame), () => (frame = () => {})),
    every: (_ms, fn) => ((check = fn), () => (check = () => {})),
  });
  return {
    tryon, cameraStatus, ticket, closeStaleSessions, openLink, links,
    frameAt: (t: number) => ((time = t), frame()),
    checkAt: (t: number) => ((time = t), check()),
  };
}

describe('try-on', () => {
  it('needs an open camera; nothing is issued otherwise', async () => {
    const { tryon, cameraStatus, ticket } = setup();
    cameraStatus.value = { kind: 'off' };
    await expect(tryon.start(COAT)).rejects.toThrow('camera');
    expect(ticket).toHaveBeenCalledTimes(0);
  });

  it('starting until the first result frame, then on and fresh; stalls after 1 s, back after 3 frames', async () => {
    const { tryon, links, frameAt, checkAt } = setup();
    await tryon.start(COAT);
    expect(tryon.status.value).toEqual({ kind: 'starting', look: COAT });
    expect(links[0]!.options.ticket).toBe('av1.test');
    expect(links[0]!.link.garments).toEqual(['g:g1']);
    expect(tryon.resultVideo.srcObject).toBeInstanceOf(MediaStream);
    frameAt(10);
    expect(tryon.status.value).toEqual({ kind: 'on', look: COAT, fresh: true });
    checkAt(1011);
    expect(tryon.status.value).toMatchObject({ kind: 'on', fresh: false });
    frameAt(1100);
    frameAt(1140);
    expect(tryon.status.value).toMatchObject({ fresh: false });
    frameAt(1180);
    expect(tryon.status.value).toMatchObject({ fresh: true });
  });

  it('closes once when the SDK stalls and ignores a late result after timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let finish!: (track: MediaStreamTrack) => void;
      const pending = new Promise<MediaStreamTrack>(resolve => { finish = resolve; });
      const { tryon, links } = setup({ startTrack: () => pending });
      const starting = tryon.start(HERO);
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(tryon.status.value).toMatchObject({ kind: 'failed', message: expect.stringContaining('首帧') });
      expect(links[0]!.link.closed).toBe(1);
      finish(cameraOn.stream.getVideoTracks()[0]!);
      await starting;
      expect(tryon.resultVideo.srcObject).toBeNull();
      expect(links[0]!.link.closed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('follows a replacement result track within one session and ignores it after stop', async () => {
    const { tryon, links, ticket, frameAt } = setup();
    vi.spyOn(tryon.resultVideo, 'play').mockResolvedValue(undefined);
    await tryon.start(HERO);
    expect(tryon.phase.value).toBe('play');
    frameAt(10);
    const replacement = cameraOn.stream.getVideoTracks()[0]!;
    const { onResultTrack } = links[0]!.options;
    onResultTrack?.(replacement);
    const stream = tryon.resultVideo.srcObject;
    expect(stream instanceof MediaStream && stream.getVideoTracks()[0]).toBe(replacement);
    onResultTrack?.(replacement);
    expect(tryon.resultVideo.srcObject).toBe(stream);
    expect(ticket).toHaveBeenCalledTimes(1);
    tryon.stop();
    onResultTrack?.(replacement);
    expect(tryon.resultVideo.srcObject).toBeNull();
  });

  it('requires a presented frame, not just a track, and leaves a successful retry running', async () => {
    const { tryon, links, frameAt } = setup();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await tryon.start(HERO);
      await vi.advanceTimersByTimeAsync(19_999);
      expect(tryon.status.value.kind).toBe('starting');
      await vi.advanceTimersByTimeAsync(1);
      expect(tryon.status.value.kind).toBe('failed');
      expect(links[0]!.link.closed).toBe(1);
      await tryon.start(HERO);
      frameAt(10);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(tryon.status.value.kind).toBe('on');
      expect(links[1]!.link.closed).toBe(0);
      tryon.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes on playback rejection but ignores a rejection from a stopped attempt', async () => {
    const { tryon, links, frameAt } = setup();
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((_, fail) => { reject = fail; });
    vi.spyOn(tryon.resultVideo, 'play').mockRejectedValueOnce(new Error('blocked')).mockReturnValueOnce(pending).mockResolvedValue(undefined);
    await tryon.start(HERO);
    await flush();
    expect(tryon.status.value).toMatchObject({ kind: 'failed', message: expect.stringContaining('播放') });
    expect(links[0]!.link.closed).toBe(1);
    await tryon.start(HERO);
    tryon.stop();
    await tryon.start(ME);
    frameAt(10);
    reject(new Error('cancelled'));
    await flush();
    expect(tryon.status.value.kind).toBe('on');
    tryon.stop();
  });

  it('changes garment in the same session', async () => {
    const { tryon, links, openLink, frameAt } = setup();
    await tryon.start(COAT);
    frameAt(10);
    await tryon.change(DRESS);
    expect(links[0]!.link.garments).toEqual(['g:g1', 'g:g2']);
    expect(tryon.status.value).toMatchObject({ kind: 'on', look: DRESS });
    expect(openLink).toHaveBeenCalledTimes(1);
  });

  it('renews the ticket before expiry and continues with the replacement link', async () => {
    let issued = 0;
    const { tryon, links, ticket, frameAt, checkAt } = setup({
      ticket: async () => ({ ticket: `av1.renew-${++issued}`, expiresAt: EPOCH + (issued === 1 ? 100_000 : 200_000), model: 'x2.1' }),
    });
    await tryon.start(COAT);
    frameAt(10);
    checkAt(54_000);
    expect(ticket).toHaveBeenCalledTimes(1);

    checkAt(55_001);
    await flush();
    await flush();
    expect(ticket).toHaveBeenCalledTimes(2);
    expect(links).toHaveLength(2);
    expect(links[0]!.link.closed).toBe(1);
    expect(links[1]!.options.ticket).toBe('av1.renew-2');
    expect(links[1]!.link.garments).toEqual(['g:g1']);

    frameAt(55_100);
    expect(tryon.status.value).toEqual({ kind: 'on', look: COAT, fresh: true });
    // Still well before the renewed 200 s deadline: no third ticket.
    checkAt(150_000);
    await flush();
    expect(ticket).toHaveBeenCalledTimes(2);
  });

  it('keeps the live garment on a temporary renewal failure and retries after five seconds', async () => {
    let calls = 0;
    const { tryon, links, ticket, frameAt, checkAt } = setup({
      ticket: async () => {
        if (++calls === 2) throw new ApiError(503, 'UNAVAILABLE', '网络繁忙');
        return { ticket: `av1.${calls}`, expiresAt: EPOCH + calls * 100_000, model: 'x2.1' };
      },
    });
    await tryon.start(COAT);
    frameAt(10);
    await tryon.change(DRESS);
    frameAt(55_000);
    checkAt(55_000);
    await flush();
    expect(ticket).toHaveBeenCalledTimes(2);
    expect(links[0]!.link.closed).toBe(0);
    expect(tryon.status.value).toMatchObject({ kind: 'on', look: DRESS, fresh: true });
    checkAt(59_999);
    expect(ticket).toHaveBeenCalledTimes(2);
    checkAt(60_000);
    await flush();
    expect(ticket).toHaveBeenCalledTimes(3);
    expect(links[0]!.link.closed).toBe(1);
    expect(links[1]!.link.garments).toEqual([DRESS.key]);
    frameAt(60_100);
    links[0]!.options.onLost('old');
    expect(tryon.status.value).toMatchObject({ kind: 'on', look: DRESS, fresh: true });
    links[1]!.options.onLost('network');
    expect(tryon.status.value).toEqual({ kind: 'failed', message: '换装中断了：network' });
  });

  it('keeps one renewal pending and discards a late ticket after stop', async () => {
    let finish = () => {};
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    let calls = 0;
    const { tryon, links, ticket, frameAt, checkAt } = setup({
      ticket: async () => {
        if (++calls > 1) await pending;
        return { ticket: 'av1.test', expiresAt: EPOCH + 100_000, model: 'x2.1' };
      },
    });
    await tryon.start(ME);
    frameAt(10);
    checkAt(55_000);
    await flush();
    checkAt(65_000);
    expect(ticket).toHaveBeenCalledTimes(2);
    expect(ticket).toHaveBeenLastCalledWith(7);
    expect(links[0]!.link.closed).toBe(0);
    tryon.stop();
    finish();
    await flush();
    expect(links).toHaveLength(1);
    expect(links[0]!.link.closed).toBe(1);
    expect(tryon.status.value.kind).toBe('off');
  });

  it('waits for a slow close and lets stop cancel the pending replacement', async () => {
    for (const cancel of [false, true]) {
      const { tryon, links, ticket, frameAt, checkAt } = setup({
        ticket: async () => ({ ticket: 'av1.test', expiresAt: EPOCH + 100_000, model: 'x2.1' }),
      });
      await tryon.start(COAT);
      frameAt(10);
      let finish = () => {};
      const closed = new Promise<void>((resolve) => { finish = resolve; });
      links[0]!.link.close = () => closed;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        checkAt(55_000);
        await vi.advanceTimersByTimeAsync(5_500);
        expect(ticket).toHaveBeenCalledTimes(2);
        expect(links).toHaveLength(1);
        expect(tryon.status.value.kind).toBe('starting');
        if (cancel) tryon.stop();
        finish();
        await vi.advanceTimersByTimeAsync(0);
        expect(links).toHaveLength(cancel ? 1 : 2);
        expect(tryon.status.value.kind).toBe(cancel ? 'off' : 'starting');
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it('does not open a competing session if closing the old link rejects', async () => {
    const { tryon, links, ticket, frameAt } = setup();
    await tryon.start(COAT);
    frameAt(10);
    links[0]!.link.close = async () => { throw new Error('close failed'); };
    await tryon.change(ME);
    expect(tryon.status.value).toEqual({ kind: 'failed', message: '上一次生成可能还没结束，请稍后再试' });
    expect(ticket).toHaveBeenCalledTimes(1);
    expect(links).toHaveLength(1);
  });

  it('reports a stuck close instead of starting a competing session', async () => {
    const { tryon, links, frameAt, checkAt } = setup({
      ticket: async () => ({ ticket: 'av1.test', expiresAt: EPOCH + 100_000, model: 'x2.1' }),
    });
    await tryon.start(COAT);
    frameAt(10);
    links[0]!.link.close = () => new Promise<void>(() => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      checkAt(55_000);
      await vi.advanceTimersByTimeAsync(16_000);
      expect(tryon.status.value).toEqual({ kind: 'failed', message: '上一次生成可能还没结束，请稍后再试' });
      expect(links).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('honors the last pick while the previous link is closing for renewal', async () => {
    const { tryon, ticket, links, frameAt, checkAt } = setup({
      ticket: async () => ({ ticket: 'av1.test', expiresAt: EPOCH + 100_000, model: 'x2.1' }),
    });
    await tryon.start(COAT);
    frameAt(10);
    let finish = () => {};
    const closed = new Promise<void>((resolve) => { finish = resolve; });
    links[0]!.link.close = () => closed;
    checkAt(55_000);
    await flush();
    const first = tryon.change(DRESS);
    const last = tryon.change(ME);
    expect(links).toHaveLength(1);
    finish();
    await Promise.all([first, last]);
    expect(ticket).toHaveBeenCalledTimes(3);
    expect(ticket).toHaveBeenLastCalledWith(7);
    expect(links).toHaveLength(2);
    expect(links[1]!.link.garments).toEqual([ME.key]);
  });

  it('closes a stale session and retries once when the first claim is rejected', async () => {
    const { tryon, links, closeStaleSessions, frameAt } = setup({ failFirstStart: true });
    await tryon.start(COAT);
    expect(closeStaleSessions).toHaveBeenCalledTimes(1);
    expect(links).toHaveLength(2);
    expect(links[0]!.link.closed).toBe(1);
    expect(links[1]!.link.garments).toEqual(['g:g1']);
    frameAt(10);
    expect(tryon.status.value).toEqual({ kind: 'on', look: COAT, fresh: true });
  });

  it('a character picture gets its own ticket; going to it or between pictures starts a new session', async () => {
    const { tryon, links, ticket, frameAt } = setup();
    await tryon.start(COAT);
    frameAt(10);
    expect(ticket).toHaveBeenLastCalledWith(undefined);
    await tryon.change(ME);
    expect(ticket).toHaveBeenLastCalledWith(7);
    expect(links.length).toBe(2);
    expect(links[0]!.link.closed).toBe(1);
    expect(links[1]!.link.garments).toEqual(['c:7']);
    expect(tryon.status.value).toEqual({ kind: 'starting', look: ME });
    frameAt(20);
    await tryon.change(HERO);
    expect(ticket).toHaveBeenLastCalledWith(8);
    expect(links.length).toBe(3);
    expect(links[1]!.link.closed).toBe(1);
  });

  it('closing the camera or losing it ends the session and closes the link', async () => {
    const { tryon, cameraStatus, links, frameAt } = setup();
    await tryon.start(COAT);
    frameAt(10);
    cameraStatus.value = { kind: 'off' };
    expect(tryon.status.value.kind).toBe('off');
    expect(links[0]!.link.closed).toBe(1);
    expect(tryon.resultVideo.srcObject).toBeNull();
    cameraStatus.value = cameraOn;
    await tryon.start(COAT);
    cameraStatus.value = { kind: 'lost', label: 'x' };
    expect(tryon.status.value.kind).toBe('off');
    expect(links[1]!.link.closed).toBe(1);
  });

  it('keeps the output paused across a camera switch or recovery, but not after manual stop', async () => {
    const { tryon, cameraStatus, frameAt, links } = setup();
    const videos = { camera: document.createElement('video'), result: tryon.resultVideo };
    const output = () => sourceFor(cameraStatus.value, tryon.status.value, false, videos);
    for (const lost of [false, true]) {
      await tryon.start(COAT);
      frameAt(10);
      if (lost) cameraStatus.value = { kind: 'lost', label: 'x' };
      cameraStatus.value = { kind: 'off' };
      cameraStatus.value = { kind: 'opening' };
      cameraStatus.value = cameraOn;
      expect(output()).toEqual({ kind: 'card', card: 'paused' });
    }
    expect(links.map(({ link }) => link.closed)).toEqual([1, 1]);
    await tryon.start(COAT);
    tryon.stop();
    cameraStatus.value = { kind: 'off' };
    cameraStatus.value = cameraOn;
    expect(output().kind).toBe('camera');
  });

  it('shows the ticket model only for this run and keeps automatic stop distinct from manual stop', async () => {
    const { tryon, frameAt, links, cameraStatus } = setup({ ticket: async () => ({ ticket: 'test', model: 'test-model', expiresAt: 0 }) });
    await tryon.start(COAT);
    frameAt(10);
    expect(tryon.model.value).toBe('test-model');
    expect(links[0]!.options.model).toBe(tryon.model.value);
    tryon.stop('automatic');
    tryon.stop('automatic');
    expect(tryon.status.value).toEqual({ kind: 'off', paused: true });
    expect(links[0]!.link.closed).toBe(1);
    expect(tryon.model.value).toBe('');
    cameraStatus.value = { kind: 'off' };
    cameraStatus.value = cameraOn;
    expect(tryon.status.value).toEqual({ kind: 'off', paused: true });
    await tryon.start(DRESS);
    tryon.stop();
    expect(tryon.status.value).toEqual({ kind: 'off' });
  });

  it('the session failing on its own ends in failed with the reason', async () => {
    const { tryon, links, frameAt } = setup();
    await tryon.start(COAT);
    frameAt(10);
    links[0]!.options.onLost('network');
    expect(tryon.status.value).toEqual({ kind: 'failed', message: '换装中断了：network' });
    expect(links[0]!.link.closed).toBe(1);
  });

  it('no time left: failed with the server message, no link opened', async () => {
    const { tryon, openLink } = setup({ ticket: async () => { throw new ApiError(402, 'TIME_EXHAUSTED', '时长用完了'); } });
    await tryon.start(COAT);
    expect(tryon.status.value).toEqual({ kind: 'failed', message: '时长用完了' });
    expect(openLink).toHaveBeenCalledTimes(0);
  });

  it('stopping while the ticket is on its way: a link opened after that is closed at once', async () => {
    let release = () => {};
    const pending = new Promise<void>((resolve) => (release = resolve));
    const { tryon, links } = setup({ ticket: async () => (await pending, { ticket: 'av1.late', expiresAt: 0, model: 'x2.1' }) });
    const starting = tryon.start(COAT);
    tryon.stop();
    release();
    await starting;
    await flush();
    expect(tryon.status.value.kind).toBe('off');
    expect(links.length).toBe(0);
  });

  it('publishes link and render stats once per second and clears them on stop or failure', async () => {
    const { tryon, links, frameAt, checkAt } = setup();
    const updates = vi.fn();
    watch(tryon.stats, updates, { flush: 'sync' });

    expect(tryon.stats.value).toEqual(EMPTY_STATS);
    await tryon.start(COAT);
    const pushStats = links[0]!.options.onStats!;
    expect(pushStats).toBeTypeOf('function');

    // Push 20 frames and link stats within the first second: Vue watcher must not fire per frame.
    for (let i = 1; i <= 20; i += 1) frameAt(i * 45);
    pushStats({ arrivalFps: 27, delayMs: 100, downlinkKbps: 4400 });
    pushStats({ uplinkKbps: 1200 });
    checkAt(900);
    expect(tryon.stats.value).toEqual(EMPTY_STATS);
    expect(updates).toHaveBeenCalledTimes(0);

    // At 1 second, stats flush once with both link metrics and sliding-window renderFps.
    checkAt(1000);
    expect(tryon.stats.value).toEqual({
      arrivalFps: 27,
      renderFps: 20,
      delayMs: 100,
      uplinkKbps: 1200,
      downlinkKbps: 4400,
    });
    expect(updates).toHaveBeenCalledTimes(1);

    // Checks inside the next second do not trigger extra updates.
    pushStats({ delayMs: 120 });
    checkAt(1500);
    expect(tryon.stats.value.delayMs).toBe(100);
    expect(updates).toHaveBeenCalledTimes(1);

    // Next 1-second boundary flushes updated delay and zero renderFps (no frames since 900 ms).
    checkAt(2000);
    expect(tryon.stats.value).toEqual({
      arrivalFps: 27,
      renderFps: 0,
      delayMs: 120,
      uplinkKbps: 1200,
      downlinkKbps: 4400,
    });
    expect(updates).toHaveBeenCalledTimes(2);

    // Stopping clears stats immediately and ignores late callbacks from the old link.
    tryon.stop();
    expect(tryon.stats.value).toEqual(EMPTY_STATS);
    pushStats({ arrivalFps: 30, delayMs: 50, uplinkKbps: 900, downlinkKbps: 3000 });
    checkAt(3000);
    expect(tryon.stats.value).toEqual(EMPTY_STATS);

    // Session failure also clears stats.
    await tryon.start(COAT);
    links[1]!.options.onStats?.({ arrivalFps: 25, delayMs: 90, uplinkKbps: 1000, downlinkKbps: 2500 });
    frameAt(3100);
    checkAt(4000);
    expect(tryon.stats.value.arrivalFps).toBe(25);
    links[1]!.options.onLost('dropped');
    expect(tryon.stats.value).toEqual(EMPTY_STATS);
  });
});
