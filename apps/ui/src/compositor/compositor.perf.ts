import { describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { createCompositor } from './compositor';
import { NV12_BYTES } from './nv12';

// PR3 perf gate: one readFrame (draw a decoded video frame, copy the label, read back, convert to NV12) p95 <= 8 ms.
// Videos come from scripts/verify/test_video.py. Run with `pnpm -C apps/ui test:perf`.
const WARMUP = 20;
const FRAMES = 240;
const BUDGET_MS = 8;

async function playing(src: string): Promise<HTMLVideoElement> {
  const video = document.createElement('video');
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.src = src;
  document.body.append(video);
  await video.play();
  return video;
}

const nextFrame = (video: HTMLVideoElement) =>
  new Promise<void>((resolve) => video.requestVideoFrameCallback(() => resolve()));

function fingerprint(nv12: Uint8Array): number {
  let hash = 0;
  for (let i = 0; i < nv12.length; i += 997) hash = (Math.imul(hash, 31) + nv12[i]!) >>> 0;
  return hash;
}

async function measure(src: string) {
  const video = await playing(src);
  const compositor = createCompositor();
  compositor.setSource({ kind: 'result', picture: video });
  const out = new Uint8Array(NV12_BYTES);
  const times: number[] = [];
  const seen = new Set<number>();
  const readouts = new Set<string>();
  for (let i = 0; i < WARMUP + FRAMES; i += 1) {
    await nextFrame(video);
    const start = performance.now();
    const info = compositor.readFrame(out);
    const ms = performance.now() - start;
    expect(info.drawn).toBe('result');
    readouts.add(info.readout);
    if (i < WARMUP) continue;
    times.push(ms);
    seen.add(fingerprint(out));
  }
  video.remove();
  times.sort((a, b) => a - b);
  const at = (p: number) => Number(times[Math.min(times.length - 1, Math.floor(times.length * p))]!.toFixed(2));
  return {
    src,
    source: `${video.videoWidth}x${video.videoHeight}`,
    readout: [...readouts].join('+'),
    frames: times.length,
    distinctFrames: seen.size,
    p50: at(0.5),
    p95: at(0.95),
    max: Number(times[times.length - 1]!.toFixed(2)),
  };
}

describe('readFrame on real video', () => {
  it('stays within the 8 ms p95 budget', async () => {
    const results = [];
    for (const name of ['testsrc-720p.webm', 'testsrc-1080p.webm']) results.push(await measure(`/test-media/${name}`));
    await commands.writeFile('test-media/perf.json', JSON.stringify({ budgetMs: BUDGET_MS, results }, null, 2));
    for (const r of results) {
      expect(r.distinctFrames, `${r.src} must actually play`).toBeGreaterThan(FRAMES / 2);
      expect(r.p95, `${r.src} p95`).toBeLessThanOrEqual(BUDGET_MS);
    }
  }, 120_000);
});
