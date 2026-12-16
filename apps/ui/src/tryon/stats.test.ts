import { describe, expect, it } from 'vitest';
import {
  bpsToKbps,
  createFpsCounter,
  createStatsCollector,
  DASH,
  EMPTY_STATS,
  formatBitrate,
  formatDelay,
  formatFps,
  formatStats,
  sameStats,
  sanitizeMetric,
} from './stats';

describe('stats', () => {
  it('computes sliding-window frame rate and drops stale frames', () => {
    const counter = createFpsCounter(1000);
    expect(counter.fps(0)).toBeNull();
    // 25 fps: one frame every 40 ms over 1 second (40..1000)
    for (let i = 1; i <= 25; i += 1) counter.record(i * 40);
    expect(counter.fps(1000)).toBe(25);
    // Half a second later with no new frames -> only frames in (500, 1500] remain (520..1000 = 13 frames)
    expect(counter.fps(1500)).toBe(13);
    // Full window without new frames -> 0 fps (still started, not null)
    expect(counter.fps(2000)).toBe(0);
    // Reset returns to null
    counter.reset();
    expect(counter.fps(2500)).toBeNull();
  });

  it('scales frame rate for non-1s windows', () => {
    const counter = createFpsCounter(2000);
    for (let i = 1; i <= 30; i += 1) counter.record(i * 50);
    expect(counter.fps(2000)).toBe(15);
  });

  it('converts bps to kbps and formats bitrates with unit switching', () => {
    expect(bpsToKbps(4_400_000)).toBe(4400);
    expect(bpsToKbps(0)).toBe(0);
    expect(bpsToKbps(-10)).toBeNull();
    expect(bpsToKbps(Number.NaN)).toBeNull();
    expect(bpsToKbps(undefined)).toBeNull();

    expect(formatBitrate(0)).toBe('0 kbps');
    expect(formatBitrate(640.4)).toBe('640 kbps');
    expect(formatBitrate(999.4)).toBe('999 kbps');
    expect(formatBitrate(999.6)).toBe('1.0 Mbps');
    expect(formatBitrate(1000)).toBe('1.0 Mbps');
    expect(formatBitrate(4400)).toBe('4.4 Mbps');
    expect(formatBitrate(null)).toBe(DASH);
    expect(formatBitrate(-5)).toBe(DASH);
    expect(formatBitrate(Number.POSITIVE_INFINITY)).toBe(DASH);
  });

  it('formats fps, delay, and missing values as em dash', () => {
    expect(formatFps(26.6)).toBe('27 fps');
    expect(formatFps(0)).toBe('0 fps');
    expect(formatFps(null)).toBe(DASH);
    expect(formatFps(-1)).toBe(DASH);

    expect(formatDelay(99.6)).toBe('100 ms');
    expect(formatDelay(0)).toBe('0 ms');
    expect(formatDelay(null)).toBe(DASH);
    expect(formatDelay(Number.NaN)).toBe(DASH);

    expect(formatStats(EMPTY_STATS)).toEqual({
      arrivalFps: DASH,
      renderFps: DASH,
      delay: DASH,
      uplink: DASH,
      downlink: DASH,
    });
    expect(formatStats({
      arrivalFps: 27.2,
      renderFps: 25.8,
      delayMs: 100.4,
      uplinkKbps: 850,
      downlinkKbps: 4400,
    })).toEqual({
      arrivalFps: '27 fps',
      renderFps: '26 fps',
      delay: '100 ms',
      uplink: '850 kbps',
      downlink: '4.4 Mbps',
    });
  });

  it('merges partial uplink/downlink patches independently and resets cleanly', () => {
    const collector = createStatsCollector(1000);
    expect(collector.snapshot(0)).toEqual(EMPTY_STATS);

    collector.updateLink({ arrivalFps: 27, delayMs: 100, downlinkKbps: 4400 });
    collector.updateLink({ uplinkKbps: 1200 });
    for (let i = 1; i <= 26; i += 1) collector.recordFrame(i * 38);

    const snap = collector.snapshot(1000);
    expect(snap).toEqual({
      arrivalFps: 27,
      renderFps: 26,
      delayMs: 100,
      uplinkKbps: 1200,
      downlinkKbps: 4400,
    });
    expect(sameStats(snap, { ...snap })).toBe(true);
    expect(sameStats(snap, EMPTY_STATS)).toBe(false);

    // Clearing downlink keeps uplink intact
    collector.updateLink({ arrivalFps: null, delayMs: null, downlinkKbps: null });
    expect(collector.snapshot(1000)).toMatchObject({
      arrivalFps: null,
      delayMs: null,
      downlinkKbps: null,
      uplinkKbps: 1200,
    });

    // Invalid metrics sanitize to null
    expect(sanitizeMetric(-1)).toBeNull();
    collector.updateLink({ uplinkKbps: Number.NaN });
    expect(collector.snapshot(1000).uplinkKbps).toBeNull();

    collector.reset();
    expect(collector.snapshot(2000)).toEqual(EMPTY_STATS);
  });
});
