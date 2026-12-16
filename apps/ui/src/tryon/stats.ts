// Live try-on link and render statistics: SDK-agnostic types, sliding-window frame rate, and display formatting.

export const DASH = '—';
export const FPS_WINDOW_MS = 1000;
export const STATS_REFRESH_MS = 1000;

/** Partial statistics update pushed by the realtime link (SDK-agnostic). Omitted fields stay unchanged; null clears. */
export type LinkStatsPatch = {
  readonly arrivalFps?: number | null;
  readonly delayMs?: number | null;
  readonly uplinkKbps?: number | null;
  readonly downlinkKbps?: number | null;
};

/** Latest try-on statistics exposed to the UI. Missing or unavailable metrics are null. */
export type TryonStats = {
  readonly arrivalFps: number | null;
  readonly renderFps: number | null;
  readonly delayMs: number | null;
  readonly uplinkKbps: number | null;
  readonly downlinkKbps: number | null;
};

export const EMPTY_STATS: TryonStats = Object.freeze({
  arrivalFps: null,
  renderFps: null,
  delayMs: null,
  uplinkKbps: null,
  downlinkKbps: null,
});

export type FormattedStats = {
  readonly arrivalFps: string;
  readonly renderFps: string;
  readonly delay: string;
  readonly uplink: string;
  readonly downlink: string;
};

/** Accepts finite non-negative numbers; everything else becomes null. */
export function sanitizeMetric(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Converts bits per second to kilobits per second. */
export function bpsToKbps(bps: number | null | undefined): number | null {
  const valid = sanitizeMetric(bps);
  return valid === null ? null : valid / 1000;
}

export function formatFps(fps: number | null): string {
  const valid = sanitizeMetric(fps);
  return valid === null ? DASH : `${Math.round(valid)} fps`;
}

export function formatDelay(ms: number | null): string {
  const valid = sanitizeMetric(ms);
  return valid === null ? DASH : `${Math.round(valid)} ms`;
}

/** Formats bitrate from kbps into kbps (< 1000) or Mbps (>= 1000), or em dash when missing. */
export function formatBitrate(kbps: number | null): string {
  const valid = sanitizeMetric(kbps);
  if (valid === null) return DASH;
  if (Math.round(valid) >= 1000) return `${(valid / 1000).toFixed(1)} Mbps`;
  return `${Math.round(valid)} kbps`;
}

export function formatStats(stats: TryonStats): FormattedStats {
  return {
    arrivalFps: formatFps(stats.arrivalFps),
    renderFps: formatFps(stats.renderFps),
    delay: formatDelay(stats.delayMs),
    uplink: formatBitrate(stats.uplinkKbps),
    downlink: formatBitrate(stats.downlinkKbps),
  };
}

export function sameStats(a: TryonStats, b: TryonStats): boolean {
  return (
    a.arrivalFps === b.arrivalFps
    && a.renderFps === b.renderFps
    && a.delayMs === b.delayMs
    && a.uplinkKbps === b.uplinkKbps
    && a.downlinkKbps === b.downlinkKbps
  );
}

/** Counts presented video frames over a sliding window of windowMs milliseconds. */
export function createFpsCounter(windowMs = FPS_WINDOW_MS) {
  let seen = false;
  const timestamps: number[] = [];

  function prune(nowMs: number): void {
    const cutoff = nowMs - windowMs;
    let drop = 0;
    while (drop < timestamps.length && timestamps[drop]! <= cutoff) drop += 1;
    if (drop > 0) timestamps.splice(0, drop);
  }

  return {
    record(nowMs: number): void {
      seen = true;
      timestamps.push(nowMs);
      prune(nowMs);
    },
    fps(nowMs: number): number | null {
      if (!seen) return null;
      prune(nowMs);
      return (timestamps.length * 1000) / windowMs;
    },
    reset(): void {
      seen = false;
      timestamps.length = 0;
    },
  };
}

/** Buffers per-frame timestamps and link stat updates without triggering reactive UI work until snapshot(). */
export function createStatsCollector(windowMs = FPS_WINDOW_MS) {
  const render = createFpsCounter(windowMs);
  let arrivalFps: number | null = null;
  let delayMs: number | null = null;
  let uplinkKbps: number | null = null;
  let downlinkKbps: number | null = null;

  return {
    recordFrame(nowMs: number): void {
      render.record(nowMs);
    },
    updateLink(patch: LinkStatsPatch): void {
      if (patch.arrivalFps !== undefined) arrivalFps = sanitizeMetric(patch.arrivalFps);
      if (patch.delayMs !== undefined) delayMs = sanitizeMetric(patch.delayMs);
      if (patch.uplinkKbps !== undefined) uplinkKbps = sanitizeMetric(patch.uplinkKbps);
      if (patch.downlinkKbps !== undefined) downlinkKbps = sanitizeMetric(patch.downlinkKbps);
    },
    snapshot(nowMs: number): TryonStats {
      return {
        arrivalFps,
        renderFps: render.fps(nowMs),
        delayMs,
        uplinkKbps,
        downlinkKbps,
      };
    },
    reset(): void {
      render.reset();
      arrivalFps = null;
      delayMs = null;
      uplinkKbps = null;
      downlinkKbps = null;
    },
  };
}
