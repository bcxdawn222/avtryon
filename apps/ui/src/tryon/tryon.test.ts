import { describe, expect, it, vi } from 'vitest';
import { computed, shallowRef, watch } from 'vue';
import type { CameraStatus } from '../camera/camera';
import { CONSENT_ITEMS, createConsent } from '../consent/consent';
import { memoryStorage } from '../consent/memory-storage';
import { ApiError } from './api';
import type { LinkOptions, XmaxLink } from './link';
import { characterLook, garmentLook, type Look } from './look';
import { EMPTY_STATS } from './stats';
import { createTryon } from './tryon';

const COAT = garmentLook({ id: 'g1', name: '外套', url: 'https://cdn.example/g1.jpg' });
const DRESS = garmentLook({ id: 'g2', name: '连衣裙', url: 'https://cdn.example/g2.jpg' });
const ME = characterLook({ id: 7, url: 'https://b.cos.ap-shanghai.myqcloud.com/u/7.png', createdAt: 0 }, '我的形象');
const HERO = characterLook({ id: 8, url: 'https://b.cos.ap-shanghai.myqcloud.com/u/8.png', createdAt: 0 }, '原创角色');
const cameraOn: CameraStatus = { kind: 'on', stream: document.createElement('canvas').captureStream(1), deviceId: 'c', label: 'Integrated Camera' };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(options: { ticket?: (character?: number) => Promise<{ ticket: string; expiresAt: number; model: string }> } = {}) {
  const consent = createConsent(memoryStorage(), 'v1');
  const cameraStatus = shallowRef<CameraStatus>(cameraOn);
  const ticket = vi.fn(options.ticket ?? (async () => ({ ticket: 'av1.test', expiresAt: 0, model: 'x2.1' })));
  const links: { options: LinkOptions; link: XmaxLink & { closed: number; garments: string[] } }[] = [];
  const track = document.createElement('canvas').captureStream(1).getVideoTracks()[0]!;
  const openLink = vi.fn(async (o: LinkOptions) => {
    const link = {
      closed: 0,
      garments: [] as string[],
      async start(l: Look) { link.garments.push(l.key); return track; },
      async change(l: Look) { link.garments.push(l.key); },
      async close() { link.closed += 1; },
    };
    links.push({ options: o, link });
    return link;
  });
  let time = 0;
  let frame = () => {};
  let check = () => {};
  const tryon = createTryon({
    api: { ticket }, consent, camera: { status: computed(() => cameraStatus.value) },
    cameraVideo: document.createElement('video'), openLink, now: () => time,
    watchFrames: (_v, onFrame) => ((frame = onFrame), () => (frame = () => {})),
    every: (_ms, fn) => ((check = fn), () => (check = () => {})),
  });
  return {
    tryon, consent, cameraStatus, ticket, openLink, links,
    grant: () => consent.accept(CONSENT_ITEMS),
    frameAt: (t: number) => ((time = t), frame()),
    checkAt: (t: number) => ((time = t), check()),
  };
}

describe('try-on', () => {
  it('needs current consent and an open camera; nothing is issued otherwise', async () => {
    const { tryon, cameraStatus, ticket, grant } = setup();
    await expect(tryon.start({ version: 'v1' }, COAT)).rejects.toThrow('consent');
    const g = grant();
    cameraStatus.value = { kind: 'off' };
    await expect(tryon.start(g, COAT)).rejects.toThrow('camera');
    expect(ticket).toHaveBeenCalledTimes(0);
  });

  it('starting until the first result frame, then on and fresh; stalls after 1 s, back after 3 frames', async () => {
    const { tryon, links, grant, frameAt, checkAt } = setup();
    await tryon.start(grant(), COAT);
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

  it('changes garment in the same session', async () => {
    const { tryon, links, openLink, grant, frameAt } = setup();
    await tryon.start(grant(), COAT);
    frameAt(10);
    await tryon.change(DRESS);
    expect(links[0]!.link.garments).toEqual(['g:g1', 'g:g2']);
    expect(tryon.status.value).toMatchObject({ kind: 'on', look: DRESS });
    expect(openLink).toHaveBeenCalledTimes(1);
  });

  it('a character picture gets its own ticket; going to it or between pictures starts a new session', async () => {
    const { tryon, links, ticket, grant, frameAt } = setup();
    await tryon.start(grant(), COAT);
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

  it('revoking consent or closing the camera ends the session and closes the link', async () => {
    const { tryon, consent, cameraStatus, links, grant, frameAt } = setup();
    await tryon.start(grant(), COAT);
    frameAt(10);
    consent.revoke();
    expect(tryon.status.value.kind).toBe('off');
    expect(links[0]!.link.closed).toBe(1);
    expect(tryon.resultVideo.srcObject).toBeNull();
    await tryon.start(grant(), COAT);
    cameraStatus.value = { kind: 'lost', label: 'x' };
    expect(tryon.status.value.kind).toBe('off');
    expect(links[1]!.link.closed).toBe(1);
  });

  it('the session failing on its own ends in failed with the reason', async () => {
    const { tryon, links, grant, frameAt } = setup();
    await tryon.start(grant(), COAT);
    frameAt(10);
    links[0]!.options.onLost('network');
    expect(tryon.status.value).toEqual({ kind: 'failed', message: '换装中断了：network' });
    expect(links[0]!.link.closed).toBe(1);
  });

  it('no time left: failed with the server message, no link opened', async () => {
    const { tryon, openLink, grant } = setup({ ticket: async () => { throw new ApiError(402, 'TIME_EXHAUSTED', '时长用完了'); } });
    await tryon.start(grant(), COAT);
    expect(tryon.status.value).toEqual({ kind: 'failed', message: '时长用完了' });
    expect(openLink).toHaveBeenCalledTimes(0);
  });

  it('stopping while the ticket is on its way: a link opened after that is closed at once', async () => {
    let release = () => {};
    const pending = new Promise<void>((resolve) => (release = resolve));
    const { tryon, links, grant } = setup({ ticket: async () => (await pending, { ticket: 'av1.late', expiresAt: 0, model: 'x2.1' }) });
    const starting = tryon.start(grant(), COAT);
    tryon.stop();
    release();
    await starting;
    await flush();
    expect(tryon.status.value.kind).toBe('off');
    expect(links.length).toBe(0);
  });

  it('publishes link and render stats once per second and clears them on stop or failure', async () => {
    const { tryon, links, grant, frameAt, checkAt } = setup();
    const updates = vi.fn();
    watch(tryon.stats, updates, { flush: 'sync' });

    expect(tryon.stats.value).toEqual(EMPTY_STATS);
    await tryon.start(grant(), COAT);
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
    await tryon.start(grant(), COAT);
    links[1]!.options.onStats?.({ arrivalFps: 25, delayMs: 90, uplinkKbps: 1000, downlinkKbps: 2500 });
    frameAt(3100);
    checkAt(4000);
    expect(tryon.stats.value.arrivalFps).toBe(25);
    links[1]!.options.onLost('dropped');
    expect(tryon.stats.value).toEqual(EMPTY_STATS);
  });
});
