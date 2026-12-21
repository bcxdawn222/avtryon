// Idle detection for live try-on: samples a tiny grayscale thumbnail of the camera once a second to catch a covered
// camera (dark) or an unattended static scene. Window minimization is intentionally ignored because OBS keeps reading
// avtryon Camera while the app sits in the background.

export const THUMB_WIDTH = 32;
export const THUMB_HEIGHT = 18;
export const IDLE_SAMPLE_MS = 1000;
export const DARK_LUMA_THRESHOLD = 12;
export const STATIC_DIFF_THRESHOLD = 2;
export const STATIC_COMPARE_WINDOW_MS = 10_000;
export const IDLE_TRIGGER_MS = 180_000;
export const IDLE_COUNTDOWN_MS = 60_000;

export const IDLE_STOPPED_MESSAGE = '摄像头前长时间没人，已自动停止实时生成' + (__API_BASE__ === '/avtryon/api' ? '，切回原画' : '，显示暂停卡');

export type IdleReason = 'dark' | 'static';
export type IdlePhase = 'active' | 'warning' | 'stopped';

export type FrameStats = {
  readonly meanLuma: number;
  readonly diffFromPrevious: number | null;
};

export type IdleState = {
  readonly idleSince: number | null;
  readonly warningSince: number | null;
  readonly lastReason: IdleReason | null;
};

export type IdleDecision = {
  readonly phase: IdlePhase;
  readonly remainingSec: number;
  readonly prompt: string | null;
  readonly shouldStop: boolean;
  readonly reason: IdleReason | null;
};

export type ThumbEntry = {
  readonly at: number;
  readonly gray: Uint8Array;
};

export type IdleFrameState = {
  readonly idle: IdleState;
  readonly history: readonly ThumbEntry[];
};

/** Converts packed RGBA pixels into 8-bit grayscale using BT.601 integer weights summing to 256. */
export function rgbaToGrayscale(rgba: Uint8ClampedArray): Uint8Array {
  const count = rgba.length >> 2;
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i += 1) {
    const o = i << 2;
    out[i] = (rgba[o]! * 77 + rgba[o + 1]! * 150 + rgba[o + 2]! * 29) >> 8;
  }
  return out;
}

/** Average luma in [0, 255] of a grayscale thumbnail. */
export function averageLuma(gray: Uint8Array): number {
  if (gray.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < gray.length; i += 1) sum += gray[i]!;
  return sum / gray.length;
}

/** Mean absolute pixel difference between two grayscale thumbnails. */
export function meanAbsDiff(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < n; i += 1) sum += Math.abs(a[i]! - b[i]!);
  return sum / n;
}

/** Classifies one frame's stats as dark, static, or active (null). */
export function classifyFrame(stats: FrameStats): IdleReason | null {
  if (stats.meanLuma < DARK_LUMA_THRESHOLD) return 'dark';
  if (stats.diffFromPrevious !== null && stats.diffFromPrevious < STATIC_DIFF_THRESHOLD) return 'static';
  return null;
}

export function formatIdlePrompt(remainingSec: number): string {
  const sec = Math.max(0, Math.ceil(remainingSec));
  return `摄像头前好像没人，${sec} 秒后自动停止实时生成，省积分`;
}

export function createIdleState(): IdleState {
  return { idleSince: null, warningSince: null, lastReason: null };
}

/** Pure transition from frame statistics and monotonic clock now (ms) to next state and UI/stop decision. */
export function stepIdleStats(
  state: IdleState,
  stats: FrameStats,
  now: number,
): { readonly state: IdleState; readonly decision: IdleDecision } {
  const reason = classifyFrame(stats);
  if (reason === null) {
    return {
      state: createIdleState(),
      decision: { phase: 'active', remainingSec: 0, prompt: null, shouldStop: false, reason: null },
    };
  }

  if (state.warningSince !== null) {
    const remainingMs = IDLE_COUNTDOWN_MS - Math.max(0, now - state.warningSince);
    if (remainingMs <= 0) {
      return {
        state: { idleSince: state.idleSince, warningSince: state.warningSince, lastReason: reason },
        decision: {
          phase: 'stopped',
          remainingSec: 0,
          prompt: IDLE_STOPPED_MESSAGE,
          shouldStop: true,
          reason,
        },
      };
    }
    const remainingSec = Math.ceil(remainingMs / 1000);
    return {
      state: { idleSince: state.idleSince, warningSince: state.warningSince, lastReason: reason },
      decision: {
        phase: 'warning',
        remainingSec,
        prompt: formatIdlePrompt(remainingSec),
        shouldStop: false,
        reason,
      },
    };
  }

  const idleSince = state.idleSince ?? now;
  if (now - idleSince >= IDLE_TRIGGER_MS) {
    const remainingSec = Math.ceil(IDLE_COUNTDOWN_MS / 1000);
    return {
      state: { idleSince, warningSince: now, lastReason: reason },
      decision: {
        phase: 'warning',
        remainingSec,
        prompt: formatIdlePrompt(remainingSec),
        shouldStop: false,
        reason,
      },
    };
  }

  return {
    state: { idleSince, warningSince: null, lastReason: reason },
    decision: { phase: 'active', remainingSec: 0, prompt: null, shouldStop: false, reason },
  };
}

/** User clicked "继续生成": cancels the countdown and restarts the idle window. */
export function acknowledgeIdle(
  _state: IdleState,
): { readonly state: IdleState; readonly decision: IdleDecision } {
  return {
    state: createIdleState(),
    decision: { phase: 'active', remainingSec: 0, prompt: null, shouldStop: false, reason: null },
  };
}

export function createIdleFrameState(): IdleFrameState {
  return { idle: createIdleState(), history: [] };
}

/** Feeds one grayscale thumbnail at time now (ms), comparing with the thumbnail from ~10 s ago. */
export function stepIdleFrame(
  state: IdleFrameState,
  gray: Uint8Array,
  now: number,
): { readonly state: IdleFrameState; readonly decision: IdleDecision; readonly stats: FrameStats } {
  let refIndex = -1;
  for (let i = state.history.length - 1; i >= 0; i -= 1) {
    if (now - state.history[i]!.at >= STATIC_COMPARE_WINDOW_MS) {
      refIndex = i;
      break;
    }
  }
  const refEntry = refIndex >= 0 ? state.history[refIndex]! : null;
  const stats: FrameStats = {
    meanLuma: averageLuma(gray),
    diffFromPrevious: refEntry ? meanAbsDiff(gray, refEntry.gray) : null,
  };
  const kept = refIndex >= 0 ? state.history.slice(refIndex) : state.history;
  const history = [...kept, { at: now, gray }];
  const { state: idle, decision } = stepIdleStats(state.idle, stats, now);
  return { state: { idle, history }, decision, stats };
}

/** Cancels countdown while keeping recent thumbnail history intact. */
export function acknowledgeIdleFrame(
  state: IdleFrameState,
): { readonly state: IdleFrameState; readonly decision: IdleDecision } {
  const { state: idle, decision } = acknowledgeIdle(state.idle);
  return { state: { idle, history: state.history }, decision };
}

/** Reuses one small offscreen canvas to downscale a video or canvas source into a grayscale thumbnail. */
export function createThumbnailSampler(width = THUMB_WIDTH, height = THUMB_HEIGHT) {
  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;

  function ensureContext(): CanvasRenderingContext2D | null {
    if (ctx) return ctx;
    if (typeof document === 'undefined') return null;
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    ctx = canvas.getContext('2d', { willReadFrequently: true });
    return ctx;
  }

  return {
    sample(source: CanvasImageSource): Uint8Array | null {
      if (typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement) {
        if (source.readyState < 2 || source.videoWidth === 0 || source.videoHeight === 0) return null;
      }
      const context = ensureContext();
      if (!context) return null;
      context.drawImage(source, 0, 0, width, height);
      const { data } = context.getImageData(0, 0, width, height);
      return rgbaToGrayscale(data);
    },
  };
}
