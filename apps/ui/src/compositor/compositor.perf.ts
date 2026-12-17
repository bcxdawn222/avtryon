import { describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { DEFAULT_BEAUTY, toEffectUniforms, type EffectUniforms } from '../beauty/beauty';
import { createCompositor } from './compositor';
import { NV12_BYTES } from './nv12';

// PR3 perf gate: one readFrame (draw a decoded video frame, copy the label, read back, convert to NV12) p95 <= 8 ms.
// Videos come from scripts/verify/test_video.py. Run with `pnpm -C apps/ui test:perf`.
const WARMUP = 20;
const FRAMES = 240;
const BUDGET_MS = 8;

const TYPICAL_BEAUTY = toEffectUniforms({ ...DEFAULT_BEAUTY, enabled: true })!;

function gpuRenderer(): string {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return 'unavailable';
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return renderer;
}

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

async function measure(src: string, effect: EffectUniforms | null) {
  const video = await playing(src);
  const compositor = createCompositor();
  document.body.append(compositor.canvas);
  compositor.setSource({ kind: 'result', picture: video });
  compositor.setEffect(effect);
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
  compositor.dispose();
  compositor.canvas.remove();
  video.remove();
  times.sort((a, b) => a - b);
  const at = (p: number) => Number(times[Math.min(times.length - 1, Math.floor(times.length * p))]!.toFixed(2));
  return {
    src,
    beauty: effect !== null,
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
    const renderer = gpuRenderer();
    const results = [];
    for (const beauty of [false, true]) {
      const effect = beauty ? TYPICAL_BEAUTY : null;
      for (const name of ['testsrc-720p.webm', 'testsrc-1080p.webm']) {
        results.push(await measure(`/test-media/${name}`, effect));
      }
    }
    await commands.writeFile('test-media/perf.json', JSON.stringify({ renderer, budgetMs: BUDGET_MS, results }, null, 2));
    for (const r of results) {
      expect(r.distinctFrames, `${r.src} (beauty=${r.beauty}) must actually play`).toBeGreaterThan(FRAMES / 2);
      expect(r.p95, `${r.src} (beauty=${r.beauty}) p95`).toBeLessThanOrEqual(BUDGET_MS);
    }
  }, 180_000);
});
