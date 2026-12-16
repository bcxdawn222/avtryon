import { computed, ref, shallowRef, watch, type ComputedRef } from 'vue';
import { camera as appCamera, type Camera } from '../camera/camera';
import { cameraVideo as appCameraVideo } from '../camera/feed';
import { consent as appConsent, type Consent, type Grant } from '../consent/consent';
import { api as appApi, messageOf, type Api } from './api';
import { createFreshness } from './freshness';
import { openXmaxLink, type OpenLink, type XmaxLink } from './link';
import { sameTicket, type Look } from './look';
import { createStatsCollector, EMPTY_STATS, sameStats, STATS_REFRESH_MS, type TryonStats } from './stats';

// The try-on session: the only owner of its state. Starting needs a valid consent grant and an open camera; revoking
// consent, closing the camera or the session failing ends it. Before the first result frame the output shows the
// connecting card; fresh says whether result frames still arrive (freshness.ts). A look is a garment or a character
// picture (look.ts).

export type TryonStatus =
  | { readonly kind: 'off' }
  | { readonly kind: 'starting'; readonly look: Look }
  | { readonly kind: 'on'; readonly look: Look; readonly fresh: boolean }
  | { readonly kind: 'failed'; readonly message: string };

export interface Tryon {
  readonly status: ComputedRef<TryonStatus>;
  readonly stats: ComputedRef<TryonStats>;
  /** Plays the result track; the output draws it while status is on and fresh. */
  readonly resultVideo: HTMLVideoElement;
  start(grant: Grant, look: Look): Promise<void>;
  /** In the same session when the ticket allows it (sameTicket); otherwise a new session with the same grant. */
  change(look: Look): Promise<void>;
  stop(): void;
}

export type TryonDeps = {
  readonly api: Pick<Api, 'ticket'>;
  readonly consent: Consent;
  readonly camera: Pick<Camera, 'status'>;
  readonly cameraVideo: HTMLVideoElement;
  readonly openLink: OpenLink;
  readonly now?: () => number;
  /** Calls onFrame for every new frame of video; returns stop. */
  readonly watchFrames?: (video: HTMLVideoElement, onFrame: () => void) => () => void;
  /** Calls fn every ms; returns stop. */
  readonly every?: (ms: number, fn: () => void) => () => void;
};

const CHECK_MS = 100;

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
  const { api, consent, camera, cameraVideo, openLink, now = () => performance.now(), watchFrames = videoFrames, every = interval } = deps;
  const status = shallowRef<TryonStatus>({ kind: 'off' });
  const stats = shallowRef<TryonStats>(EMPTY_STATS);
  const collector = createStatsCollector();
  const resultVideo = document.createElement('video');
  resultVideo.muted = true;
  resultVideo.playsInline = true;
  let attempt = 0;
  let lastStatsAt = -Infinity;
  let link: XmaxLink | null = null;
  let grantInUse: Grant | null = null;
  let unwatch: Array<() => void> = [];

  function release(): void {
    attempt += 1;
    lastStatsAt = -Infinity;
    collector.reset();
    if (stats.value !== EMPTY_STATS) stats.value = EMPTY_STATS;
    for (const stop of unwatch) stop();
    unwatch = [];
    resultVideo.srcObject = null;
    const closing = link;
    link = null;
    void closing?.close();
  }

  function stop(): void {
    if (status.value.kind === 'off') return;
    release();
    status.value = { kind: 'off' };
  }

  function fail(message: string): void {
    release();
    status.value = { kind: 'failed', message };
  }

  function show(track: MediaStreamTrack, look: Look, mine: number): void {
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
    resultVideo.srcObject = new MediaStream([track]);
    resultVideo.play().catch((error: unknown) => console.warn('try-on picture did not start:', error));
    unwatch.push(
      watchFrames(resultVideo, () => {
        if (mine !== attempt) return;
        const t = now();
        collector.recordFrame(t);
        update(gate.frame(t));
      }),
      every(CHECK_MS, () => {
        const t = now();
        update(gate.check(t));
        flushStats(t);
      }),
    );
  }

  async function start(grant: Grant, look: Look): Promise<void> {
    if (!consent.isValid(grant)) throw new Error('try-on needs current consent');
    if (camera.status.value.kind !== 'on') throw new Error('try-on needs the camera on');
    release();
    grantInUse = grant;
    const mine = attempt;
    const current = () => mine === attempt;
    status.value = { kind: 'starting', look };
    try {
      const issued = await api.ticket(look.kind === 'character' ? look.characterId : undefined);
      if (!current()) return;
      const opened = await openLink({
        ticket: issued.ticket, model: issued.model, video: cameraVideo,
        onLost: (message) => {
          if (current()) fail(`换装中断了：${message}`);
        },
        onStats: (patch) => {
          if (current()) collector.updateLink(patch);
        },
      });
      if (!current()) {
        void opened.close();
        return;
      }
      link = opened;
      const track = await opened.start(look);
      if (current()) show(track, look, mine);
    } catch (error) {
      if (current()) fail(messageOf(error));
    }
  }

  async function change(look: Look): Promise<void> {
    const current = status.value;
    if (current.kind !== 'on' || !link) return;
    if (!sameTicket(current.look, look)) {
      if (grantInUse) await start(grantInUse, look);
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

  consent.onRevoke(stop);
  watch(camera.status, (s) => {
    if (s.kind !== 'on') stop();
  }, { flush: 'sync' });

  return { status: computed(() => status.value), stats: computed(() => stats.value), resultVideo, start, change, stop };
}

const ORIGINAL_ON_DROP = 'avtryon.showOriginalOnDrop';

/** Plan decision 4: when try-on frames stop, show the labeled camera picture only if the user agreed to it beforehand. */
export const showOriginalOnDrop = ref(localStorage.getItem(ORIGINAL_ON_DROP) === '1');
watch(showOriginalOnDrop, (v) => localStorage.setItem(ORIGINAL_ON_DROP, v ? '1' : '0'));

export const tryon = createTryon({ api: appApi, consent: appConsent, camera: appCamera, cameraVideo: appCameraVideo, openLink: openXmaxLink });
