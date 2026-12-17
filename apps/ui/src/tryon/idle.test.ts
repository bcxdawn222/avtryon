import { describe, expect, it } from 'vitest';
import {
  acknowledgeIdleFrame,
  averageLuma,
  classifyFrame,
  createIdleFrameState,
  createThumbnailSampler,
  DARK_LUMA_THRESHOLD,
  IDLE_COUNTDOWN_MS,
  IDLE_TRIGGER_MS,
  meanAbsDiff,
  rgbaToGrayscale,
  STATIC_COMPARE_WINDOW_MS,
  STATIC_DIFF_THRESHOLD,
  stepIdleFrame,
  THUMB_HEIGHT,
  THUMB_WIDTH,
} from './idle';

function solidGray(luma: number, size = THUMB_WIDTH * THUMB_HEIGHT): Uint8Array {
  const out = new Uint8Array(size);
  out.fill(luma);
  return out;
}

describe('idle detection', () => {
  it('converts RGBA to grayscale and computes average luma and mean absolute diff', () => {
    const rgba = new Uint8ClampedArray([
      0, 0, 0, 255,
      255, 255, 255, 255,
      100, 100, 100, 255,
      200, 50, 10, 255,
    ]);
    const gray = rgbaToGrayscale(rgba);
    expect(gray.length).toBe(4);
    expect(gray[0]).toBe(0);
    expect(gray[1]).toBe(255);
    expect(gray[2]).toBe(100);
    expect(gray[3]).toBe((200 * 77 + 50 * 150 + 10 * 29) >> 8);

    expect(averageLuma(new Uint8Array())).toBe(0);
    expect(averageLuma(new Uint8Array([10, 20, 30]))).toBe(20);
    expect(meanAbsDiff(new Uint8Array([10, 20]), new Uint8Array([14, 18]))).toBe(3);
    expect(meanAbsDiff(new Uint8Array(), new Uint8Array())).toBe(Number.POSITIVE_INFINITY);
  });

  it('respects strict dark and static thresholds', () => {
    expect(classifyFrame({ meanLuma: DARK_LUMA_THRESHOLD - 0.1, diffFromPrevious: 50 })).toBe('dark');
    expect(classifyFrame({ meanLuma: DARK_LUMA_THRESHOLD, diffFromPrevious: 50 })).toBeNull();
    expect(classifyFrame({ meanLuma: 100, diffFromPrevious: STATIC_DIFF_THRESHOLD - 0.1 })).toBe('static');
    expect(classifyFrame({ meanLuma: 100, diffFromPrevious: STATIC_DIFF_THRESHOLD })).toBeNull();
    expect(classifyFrame({ meanLuma: 100, diffFromPrevious: null })).toBeNull();
  });

  it('warns after 3 minutes of dark frames and stops after a 60 second countdown', () => {
    let state = createIdleFrameState();
    const dark = solidGray(5);

    // 0s .. 179s: accumulating dark frames, no warning yet
    for (let t = 0; t < IDLE_TRIGGER_MS; t += 1000) {
      const res = stepIdleFrame(state, dark, t);
      state = res.state;
      expect(res.decision.phase).toBe('active');
      expect(res.decision.shouldStop).toBe(false);
      expect(res.decision.prompt).toBeNull();
    }

    // 180s: enters 60-second countdown warning
    const warnStart = stepIdleFrame(state, dark, IDLE_TRIGGER_MS);
    state = warnStart.state;
    expect(warnStart.decision.phase).toBe('warning');
    expect(warnStart.decision.remainingSec).toBe(60);
    expect(warnStart.decision.prompt).toBe('摄像头前好像没人，60 秒后自动停止实时生成，省积分');
    expect(warnStart.decision.shouldStop).toBe(false);

    // 210s: 30 seconds left
    const mid = stepIdleFrame(state, dark, IDLE_TRIGGER_MS + 30_000);
    state = mid.state;
    expect(mid.decision.phase).toBe('warning');
    expect(mid.decision.remainingSec).toBe(30);
    expect(mid.decision.prompt).toBe('摄像头前好像没人，30 秒后自动停止实时生成，省积分');

    // 239s: 1 second left, still not stopped
    const almost = stepIdleFrame(state, dark, IDLE_TRIGGER_MS + IDLE_COUNTDOWN_MS - 1000);
    state = almost.state;
    expect(almost.decision.phase).toBe('warning');
    expect(almost.decision.remainingSec).toBe(1);
    expect(almost.decision.shouldStop).toBe(false);

    // 240s: countdown finished -> auto-stop
    const stopped = stepIdleFrame(state, dark, IDLE_TRIGGER_MS + IDLE_COUNTDOWN_MS);
    expect(stopped.decision.phase).toBe('stopped');
    expect(stopped.decision.shouldStop).toBe(true);
    expect(stopped.decision.remainingSec).toBe(0);
  });

  it('detects static bright frames against the thumbnail from 10 seconds ago', () => {
    let state = createIdleFrameState();
    const still = solidGray(120);

    // 0s .. 9s: no thumbnail 10s ago yet, so not static
    for (let t = 0; t < STATIC_COMPARE_WINDOW_MS; t += 1000) {
      const res = stepIdleFrame(state, still, t);
      state = res.state;
      expect(res.stats.diffFromPrevious).toBeNull();
      expect(res.decision.reason).toBeNull();
    }

    // 10s .. 189s: static compared to 10s ago, accumulating toward 3 minutes
    for (let t = STATIC_COMPARE_WINDOW_MS; t < STATIC_COMPARE_WINDOW_MS + IDLE_TRIGGER_MS; t += 1000) {
      const res = stepIdleFrame(state, still, t);
      state = res.state;
      expect(res.stats.diffFromPrevious).toBe(0);
      expect(res.decision.reason).toBe('static');
      expect(res.decision.phase).toBe('active');
    }

    // 190s: 3 continuous minutes of static frames -> warning
    const warn = stepIdleFrame(state, still, STATIC_COMPARE_WINDOW_MS + IDLE_TRIGGER_MS);
    state = warn.state;
    expect(warn.decision.phase).toBe('warning');
    expect(warn.decision.remainingSec).toBe(60);

    // 250s: 60s countdown expires -> stop
    const stop = stepIdleFrame(state, still, STATIC_COMPARE_WINDOW_MS + IDLE_TRIGGER_MS + IDLE_COUNTDOWN_MS);
    expect(stop.decision.shouldStop).toBe(true);
  });

  it('cancels the countdown immediately when the picture changes', () => {
    let state = createIdleFrameState();
    const dark = solidGray(4);

    for (let t = 0; t <= IDLE_TRIGGER_MS; t += 1000) {
      state = stepIdleFrame(state, dark, t).state;
    }
    const mid = stepIdleFrame(state, dark, IDLE_TRIGGER_MS + 25_000);
    state = mid.state;
    expect(mid.decision.phase).toBe('warning');

    // Camera uncovered / user returns -> bright and different from 10s ago
    const back = stepIdleFrame(state, solidGray(140), IDLE_TRIGGER_MS + 26_000);
    state = back.state;
    expect(back.decision.phase).toBe('active');
    expect(back.decision.prompt).toBeNull();
    expect(back.decision.shouldStop).toBe(false);

    // Dark again right after requires a full new 3-minute window
    const darkAgainStart = IDLE_TRIGGER_MS + 27_000;
    const early = stepIdleFrame(state, dark, darkAgainStart);
    state = early.state;
    expect(early.decision.phase).toBe('active');

    const beforeNewTrigger = stepIdleFrame(state, dark, darkAgainStart + IDLE_TRIGGER_MS - 1000);
    state = beforeNewTrigger.state;
    expect(beforeNewTrigger.decision.phase).toBe('active');

    const newTrigger = stepIdleFrame(state, dark, darkAgainStart + IDLE_TRIGGER_MS);
    expect(newTrigger.decision.phase).toBe('warning');
    expect(newTrigger.decision.remainingSec).toBe(60);
  });

  it('resets idle accumulation when brief movement interrupts stillness before 3 minutes', () => {
    let state = createIdleFrameState();
    const dark = solidGray(3);

    for (let t = 0; t <= 120_000; t += 1000) {
      state = stepIdleFrame(state, dark, t).state;
    }
    // Brief bright frame at 121s resets timer
    state = stepIdleFrame(state, solidGray(130), 121_000).state;
    // Dark again starting at 122s -> must NOT warn at 180s
    for (let t = 122_000; t <= 301_000; t += 1000) {
      const res = stepIdleFrame(state, dark, t);
      state = res.state;
      expect(res.decision.phase).toBe('active');
    }
    const warn = stepIdleFrame(state, dark, 122_000 + IDLE_TRIGGER_MS);
    expect(warn.decision.phase).toBe('warning');
  });

  it('restarts a full 3-minute idle window when the user clicks continue', () => {
    let state = createIdleFrameState();
    const dark = solidGray(5);

    for (let t = 0; t <= IDLE_TRIGGER_MS; t += 1000) {
      state = stepIdleFrame(state, dark, t).state;
    }
    const ack = acknowledgeIdleFrame(state);
    state = ack.state;
    expect(ack.decision.phase).toBe('active');
    expect(ack.decision.prompt).toBeNull();

    const resumeAt = IDLE_TRIGGER_MS + 10_000;
    state = stepIdleFrame(state, dark, resumeAt).state;
    const stillActive = stepIdleFrame(state, dark, resumeAt + IDLE_TRIGGER_MS - 1000);
    state = stillActive.state;
    expect(stillActive.decision.phase).toBe('active');

    const warnAgain = stepIdleFrame(state, dark, resumeAt + IDLE_TRIGGER_MS);
    expect(warnAgain.decision.phase).toBe('warning');
    expect(warnAgain.decision.remainingSec).toBe(60);
  });

  it('samples a 32x18 grayscale thumbnail from a canvas and skips unready video', () => {
    const sampler = createThumbnailSampler();
    const unreadyVideo = document.createElement('video');
    expect(sampler.sample(unreadyVideo)).toBeNull();

    const src = document.createElement('canvas');
    src.width = 160;
    src.height = 90;
    const ctx = src.getContext('2d')!;

    ctx.fillStyle = '#040404';
    ctx.fillRect(0, 0, src.width, src.height);
    const darkThumb = sampler.sample(src)!;
    expect(darkThumb.length).toBe(THUMB_WIDTH * THUMB_HEIGHT);
    expect(averageLuma(darkThumb)).toBeLessThan(DARK_LUMA_THRESHOLD);

    ctx.fillStyle = '#c8c8c8';
    ctx.fillRect(0, 0, src.width, src.height);
    const brightThumb = sampler.sample(src)!;
    expect(averageLuma(brightThumb)).toBeGreaterThan(180);
    expect(meanAbsDiff(darkThumb, brightThumb)).toBeGreaterThan(150);
  });
});
