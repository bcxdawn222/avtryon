import { computed, ref, shallowRef, watch, type ComputedRef } from 'vue';
import { camera as appCamera, type Camera } from '../camera/camera';
import { cameraVideo as appCameraVideo } from '../camera/feed';
import { api as appApi, ApiError, messageOf, type Api, type IssuedTicket } from './api';
import { createFreshness } from './freshness';
import { openXmaxLink, type OpenLink, type XmaxLink } from './link';
import { sameTicket, type Look } from './look';
import { createStatsCollector, EMPTY_STATS, sameStats, STATS_REFRESH_MS, type TryonStats } from './stats';

// The try-on session: the only owner of its state. Starting needs an open camera; closing the camera or the session
// failing ends it. Before the first result frame the output shows the connecting card; fresh says whether result
// frames still arrive (freshness.ts). A look is a garment or a character picture (look.ts).

export type TryonStatus =
  | { readonly kind: 'off'; readonly paused?: boolean }
  | { readonly kind: 'starting'; readonly look: Look }
  | { readonly kind: 'on'; readonly look: Look; readonly fresh: boolean }
  | { readonly kind: 'failed'; readonly message: string };

export type StartPhase = 'previous' | 'ticket' | 'prepare' | 'connect' | 'generate' | 'play';

export interface Tryon {
  readonly model: ComputedRef<string>;
  readonly phase: ComputedRef<StartPhase>;
  readonly status: ComputedRef<TryonStatus>;
  readonly stats: ComputedRef<TryonStats>;
  /** Plays the result track; the output draws it while status is on and fresh. */
  readonly resultVideo: HTMLVideoElement;
  /** Wait for the previous link to close before refreshing the settled balance. */
  readonly closing: Promise<boolean> | undefined;
  start(look: Look): Promise<void>;
  /** In the same session when the ticket allows it (sameTicket); otherwise a new session for the same look. */
  change(look: Look): Promise<void>;
  stop(reason?: 'automatic'): void;
}

export type TryonDeps = {
  readonly api: Pick<Api, 'ticket'> & { readonly closeStaleSessions?: () => Promise<{ closed: number }> };
  readonly camera: Pick<Camera, 'status'>;
  readonly cameraVideo: HTMLVideoElement;
  readonly openLink: OpenLink;
  readonly firstFrameTimeoutMs?: number;
  readonly now?: () => number;
  /** Calls onFrame for every new frame of video; returns stop. */
  readonly watchFrames?: (video: HTMLVideoElement, onFrame: () => void) => () => void;
  /** Calls fn every ms; returns stop. */
  readonly every?: (ms: number, fn: () => void) => () => void;
};

const CHECK_MS = 100;
// The proxy allows up to 15 seconds for the old session to close.
const CLOSE_WAIT_MS = 16_000;
/** Start renewing this long before the ticket expires; retry after a failure while the user still has a live session. */
export const RENEW_BEFORE_MS = 45_000;
export const RENEW_RETRY_MS = 5_000;

function videoFrames(video: HTMLVideoElement, onFrame: () => void): () => void {
  let handle = 0;
  const next = () => {
    onFrame();
    handle = video.requestVideoFrameCallback(next);
  };
  handle = video.requestVideoFrameCallback(next);
  return () => video.cancelVideoFrameCallback(handle);
}

function interval(ms: number, fn: () => void): () => void {
  const id = setInterval(fn, ms);
  return () => clearInterval(id);
}

export function createTryon(deps: TryonDeps): Tryon {
  const { api, camera, cameraVideo, openLink, now = () => performance.now(), watchFrames = videoFrames, every = interval } = deps;
  const model = ref('');
  const phase = ref<StartPhase>('ticket');
  const status = shallowRef<TryonStatus>({ kind: 'off' });
  const stats = shallowRef<TryonStats>(EMPTY_STATS);
  const collector = createStatsCollector();
  const resultVideo = document.createElement('video');
  resultVideo.muted = true;
  resultVideo.playsInline = true;
  let attempt = 0;
  let lastStatsAt = -Infinity;
  let link: XmaxLink | null = null;
  let unwatch: Array<() => void> = [];
  let closing: Promise<boolean> | undefined;

  function closeLink(active: XmaxLink): Promise<boolean> {
    return new Promise((resolve) => {
      const timeout = setTimeout(() => resolve(false), CLOSE_WAIT_MS);
      function finish(closed: boolean): void {
        clearTimeout(timeout);
        resolve(closed);
      }
      void active.close().then(() => finish(true), () => finish(false));
    });
  }

  function release(): void {
    attempt += 1;
    model.value = '';
    lastStatsAt = -Infinity;
    collector.reset();
    if (stats.value !== EMPTY_STATS) stats.value = EMPTY_STATS;
    for (const stop of unwatch) stop();
    unwatch = [];
    resultVideo.srcObject = null;
    if (link) closing = closeLink(link);
    link = null;
  }

  function stop(reason?: 'automatic'): void {
    if (status.value.kind === 'off' && (!status.value.paused || reason === 'automatic')) return;
    release();
    status.value = reason === 'automatic' && __API_BASE__ !== '/avtryon/api' ? { kind: 'off', paused: true } : { kind: 'off' };
  }

  function fail(message: string): void {
    release();
    status.value = { kind: 'failed', message };
  }

  function play(track: MediaStreamTrack, mine: number): void {
    const stream = new MediaStream([track]);
    resultVideo.srcObject = stream;
    resultVideo.play().catch((error: unknown) => {
      if (mine !== attempt || resultVideo.srcObject !== stream) return;
      if (deps.firstFrameTimeoutMs !== undefined) fail('浏览器无法播放试穿画面，请检查视频播放权限。');
      else console.warn('try-on picture did not start:', error);
    });
  }

  function show(track: MediaStreamTrack, look: Look, mine: number, expiresAt: number): void {
    const remaining = expiresAt - Date.now();
    let renewAt = expiresAt > 0 ? expiresAt - Math.min(RENEW_BEFORE_MS, remaining / 2) : null;

    async function renew(active: Look): Promise<void> {
      renewAt = null;
      let issued: IssuedTicket;
      try {
        issued = await requestTicket(active);
      } catch (error) {
        if (mine !== attempt) return;
        const retryable = error instanceof ApiError && (error.status === 0 || error.status === 429 || error.status >= 500);
        if (retryable && Date.now() < expiresAt) renewAt = Math.min(Date.now() + RENEW_RETRY_MS, expiresAt);
        else fail(messageOf(error));
        return;
      }
      const current = status.value;
      if (mine === attempt && current.kind === 'on') await start(current.look, issued);
    }

    const gate = createFreshness();
    lastStatsAt = now();
    const update = (fresh: ReturnType<typeof gate.check>) => {
      if (mine !== attempt || fresh === 'waiting') return;
      const current = status.value;
      const shown = current.kind === 'on' || current.kind === 'starting' ? current.look : look;
      if (current.kind !== 'on' || current.fresh !== (fresh === 'fresh')) status.value = { kind: 'on', look: shown, fresh: fresh === 'fresh' };
    };
    const flushStats = (t: number) => {
      if (mine !== attempt || t - lastStatsAt < STATS_REFRESH_MS) return;
      lastStatsAt = t;
      const next = collector.snapshot(t);
      if (!sameStats(stats.value, next)) stats.value = next;
    };
    phase.value = 'play';
    play(track, mine);
    unwatch.push(
      watchFrames(resultVideo, () => {
        if (mine !== attempt) return;
        const t = now();
        collector.recordFrame(t);
        update(gate.frame(t));
      }),
      every(CHECK_MS, () => {
        if (mine !== attempt) return;
        const t = now();
        update(gate.check(t));
        flushStats(t);
        const active = status.value;
        if (active.kind === 'on' && renewAt !== null && Date.now() >= renewAt) void renew(active.look);
      }),
    );
  }

  function requestTicket(look: Look): Promise<IssuedTicket> {
    return api.ticket(look.kind === 'character' ? look.characterId : undefined);
  }

  async function start(look: Look, source: 'initial' | 'recovered' | IssuedTicket = 'initial'): Promise<void> {
    if (camera.status.value.kind !== 'on') throw new Error('try-on needs the camera on');
    release();
    const mine = attempt;
    const current = () => mine === attempt;
    phase.value = closing ? 'previous' : 'ticket';
    status.value = { kind: 'starting', look };
    try {
      if (closing) {
        const closed = await closing;
        if (!current()) return;
        closing = undefined;
        if (!closed) {
          fail('上一次生成可能还没结束，请稍后再试');
          return;
        }
      }
      phase.value = 'ticket';
      const issued = typeof source === 'string' ? await requestTicket(look) : source;
      if (!current()) return;
      model.value = issued.model;
      phase.value = 'prepare';
      const preparation = new AbortController();
      unwatch.push(() => preparation.abort());
      const opened = await openLink({
        onConnected() {
          if (current() && phase.value === 'connect') phase.value = 'generate';
        },
        onResultTrack(track) {
          if (!current() || deps.firstFrameTimeoutMs === undefined) return;
          const stream = resultVideo.srcObject;
          if (stream instanceof MediaStream && !stream.getVideoTracks().includes(track)) play(track, mine);
        },
        ticket: issued.ticket, model: issued.model, video: cameraVideo, signal: preparation.signal,
        onLost: (message) => {
          if (current()) fail(`换装中断了：${message}`);
        },
        onStats: (patch) => {
          if (current()) collector.updateLink(patch);
        },
      });
      if (!current()) {
        void closeLink(opened);
        return;
      }
      link = opened;
      phase.value = 'connect';
      // Creating the upstream session can start the meter before either RTC or the video element is ready.
      if (deps.firstFrameTimeoutMs !== undefined) {
        const timer = setTimeout(() => {
          if (!current() || status.value.kind !== 'starting') return;
          const reason = phase.value === 'play' ? '试穿视频首帧未播放' : phase.value === 'connect' ? '视频连接超时，未收到首帧' : '服务未返回试穿首帧';
          fail(`${reason}，已请求停止。`);
        }, deps.firstFrameTimeoutMs);
        unwatch.push(() => clearTimeout(timer));
      }
      const track = await opened.start(look);
      if (current()) show(track, look, mine, issued.expiresAt);
    } catch (error) {
      if (current()) {
        const text = messageOf(error);
        if (source === 'initial' && api.closeStaleSessions && /建过会话|SESSION_BOUND/.test(text)) {
          try {
            await api.closeStaleSessions();
            if (current()) await start(look, 'recovered');
            return;
          } catch (retryError) {
            if (current()) fail(messageOf(retryError));
            return;
          }
        }
        fail(text);
      }
    }
  }

  async function change(look: Look): Promise<void> {
    const current = status.value;
    if (current.kind === 'starting') {
      if (current.look.key !== look.key) await start(look);
      return;
    }
    if (current.kind !== 'on' || !link) return;
    if (!sameTicket(current.look, look)) {
      await start(look);
      return;
    }
    const mine = attempt;
    try {
      await link.change(look);
      const after = status.value;
      if (mine === attempt && after.kind === 'on') status.value = { ...after, look };
    } catch (error) {
      if (mine === attempt) fail(messageOf(error));
    }
  }

  watch(camera.status, (s) => {
    if (s.kind !== 'on') stop();
  }, { flush: 'sync' });

  return {
    model: computed(() => model.value), phase: computed(() => phase.value),
    status: computed(() => status.value), stats: computed(() => stats.value),
    resultVideo, get closing() { return closing; }, start, change, stop,
  };
}

const ORIGINAL_ON_DROP = 'avtryon.showOriginalOnDrop';

/** Plan decision 4: when try-on frames stop, show the camera picture only if the user agreed to it beforehand. */
export const showOriginalOnDrop = ref(__API_BASE__ !== '/avtryon/api' && localStorage.getItem(ORIGINAL_ON_DROP) === '1');
if (__API_BASE__ !== '/avtryon/api') watch(showOriginalOnDrop, (v) => localStorage.setItem(ORIGINAL_ON_DROP, v ? '1' : '0'));

export const tryon = createTryon({
  api: appApi, camera: appCamera, cameraVideo: appCameraVideo, openLink: openXmaxLink,
  firstFrameTimeoutMs: __API_BASE__ === '/avtryon/api' ? 20_000 : undefined,
});
