import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULT_BEAUTY, toEffectUniforms, type EffectUniforms } from '../beauty/beauty';

// Regression test for real portrait 720x1280 output (FRAME = 720x1280, PACKED = 180x1920, H = 1280).
// ORIENTATION is read from localStorage at module load time, so set it before importing orientation/layout/compositor.
const ORIENTATION_KEY = 'avtryon.orientation';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function luma(r: number, g: number, b: number): number {
  return r * 0.299 + g * 0.587 + b * 0.114;
}

function skinMask(r: number, g: number, b: number): number {
  const y = luma(r, g, b);
  const cb = (b - y) * 0.564 + 0.5;
  const cr = (r - y) * 0.713 + 0.5;
  let m = smoothstep(0.24, 0.32, cb) * (1 - smoothstep(0.52, 0.60, cb));
  m *= smoothstep(0.48, 0.53, cr) * (1 - smoothstep(0.68, 0.75, cr));
  m *= smoothstep(0.06, 0.14, y);
  return m;
}

function sampleLinear(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  u: number,
  v: number,
): [number, number, number] {
  const x = clamp(u * w - 0.5, 0, w - 1);
  const y = clamp(v * h - 0.5, 0, h - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, w - 1);
  const y1 = Math.min(y0 + 1, h - 1);
  const fx = x - x0;
  const fy = y - y0;
  const i00 = (y0 * w + x0) * 4;
  const i10 = (y0 * w + x1) * 4;
  const i01 = (y1 * w + x0) * 4;
  const i11 = (y1 * w + x1) * 4;
  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c += 1) {
    out[c] = mix(mix(rgba[i00 + c]!, rgba[i10 + c]!, fx), mix(rgba[i01 + c]!, rgba[i11 + c]!, fx), fy) / 255;
  }
  return out;
}

function applyEffectCpu(rgba: Uint8ClampedArray, w: number, h: number, u: EffectUniforms): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length);
  const tx = 1.5 / w;
  const ty = 1.5 / h;
  const offsets: readonly [number, number][] = [
    [tx, 0], [-tx, 0], [0, ty], [0, -ty],
    [tx, ty], [-tx, -ty], [tx, -ty], [-tx, ty],
  ];
  for (let y = 0; y < h; y += 1) {
    const v = (y + 0.5) / h;
    const fy = y + 0.5;
    for (let x = 0; x < w; x += 1) {
      const uu = (x + 0.5) / w;
      const fx = x + 0.5;
      const idx = (y * w + x) * 4;
      const or = rgba[idx]! / 255;
      const og = rgba[idx + 1]! / 255;
      const ob = rgba[idx + 2]! / 255;

      let br = or * 4;
      let bg = og * 4;
      let bb = ob * 4;
      for (const [dx, dy] of offsets) {
        const [sr, sg, sb] = sampleLinear(rgba, w, h, uu + dx, v + dy);
        br += sr;
        bg += sg;
        bb += sb;
      }
      br /= 12;
      bg /= 12;
      bb /= 12;

      const skin = skinMask(or, og, ob);
      const amount = clamp(u.smoothing * (0.35 + 0.65 * skin), 0, 1);
      let r = mix(or, br, amount) + (or - br) * u.clarity * 0.9;
      let g = mix(og, bg, amount) + (og - bg) * u.clarity * 0.9;
      let b = mix(ob, bb, amount) + (ob - bb) * u.clarity * 0.9;

      r = (r - 0.5) * u.contrast + 0.5 + u.brightness;
      g = (g - 0.5) * u.contrast + 0.5 + u.brightness;
      b = (b - 0.5) * u.contrast + 0.5 + u.brightness;

      const l = luma(r, g, b);
      r = mix(l, r, u.saturation);
      g = mix(l, g, u.saturation);
      b = mix(l, b, u.saturation);

      r += u.temperature * 0.09 - u.tint * 0.02;
      g += u.tint * 0.05;
      b -= u.temperature * 0.09 + u.tint * 0.02;

      r = mix(r, r * 0.82 + 0.18, u.fade);
      g = mix(g, g * 0.82 + 0.18, u.fade);
      b = mix(b, b * 0.82 + 0.18, u.fade);

      const lift = clamp(u.whiten * (0.5 + 0.5 * skin), 0, 1);
      r = mix(r, r + (1 - r) * 0.30, lift);
      g = mix(g, g + (1 - g) * 0.30, lift);
      b = mix(b, b + (1 - b) * 0.30, lift);

      const rosyScale = u.rosy * (0.35 + 0.65 * skin);
      r += 0.10 * rosyScale;
      g += 0.01 * rosyScale;
      b += 0.03 * rosyScale;

      const vig = 1 - u.vignette * smoothstep(0.35, 0.85, Math.hypot(uu - 0.5, v - 0.5));
      r *= vig;
      g *= vig;
      b *= vig;

      const s = Math.sin(fx * 12.9898 + fy * 78.233) * 43758.5453;
      const grain = ((s - Math.floor(s)) - 0.5) * u.grain * 0.12;
      out[idx] = Math.round(clamp(r + grain, 0, 1) * 255);
      out[idx + 1] = Math.round(clamp(g + grain, 0, 1) * 255);
      out[idx + 2] = Math.round(clamp(b + grain, 0, 1) * 255);
      out[idx + 3] = 255;
    }
  }
  return out;
}

function portraitFrame(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, '#dba886');
  grad.addColorStop(0.5, '#5882b4');
  grad.addColorStop(1, '#26303d');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#e4b394';
  ctx.fillRect(140, 260, 440, 680);
  ctx.fillStyle = '#d9483b';
  ctx.fillRect(20, 20, 140, 140);
  ctx.fillStyle = '#3164d8';
  ctx.fillRect(20, h - 160, 140, 140);
  return c;
}

function planeStats(a: Uint8Array, b: Uint8Array, start: number, end: number) {
  let sum = 0;
  let max = 0;
  for (let i = start; i < end; i += 1) {
    const diff = Math.abs(a[i]! - b[i]!);
    sum += diff;
    if (diff > max) max = diff;
  }
  return { mean: sum / (end - start), max };
}

describe('portrait 720x1280 output', () => {
  const saved = localStorage.getItem(ORIENTATION_KEY);
  afterAll(() => {
    if (saved === null) localStorage.removeItem(ORIENTATION_KEY);
    else localStorage.setItem(ORIENTATION_KEY, saved);
  });

  it('produces exact 720x1280 NV12 and upright preview with beauty off and on', async () => {
    localStorage.setItem(ORIENTATION_KEY, 'portrait');
    const { FRAME } = await import('./layout');
    const { NV12_BYTES, rgbaToNv12 } = await import('./nv12');
    const { createCompositor } = await import('./compositor');

    expect(FRAME).toEqual({ width: 720, height: 1280 });
    const src = portraitFrame(FRAME.width, FRAME.height);
    const gpu = createCompositor(undefined, { idleWarmup: false });
    const cpu = createCompositor(undefined, { readout: 'cpu' });
    try {
      expect(gpu.canvas.width).toBe(720);
      expect(gpu.canvas.height).toBe(1280);
      gpu.setSource({ kind: 'camera', picture: src });
      cpu.setSource({ kind: 'camera', picture: src });

      // Beauty off: GPU and CPU match byte-for-byte.
      const gpuOff = new Uint8Array(NV12_BYTES);
      const cpuOff = new Uint8Array(NV12_BYTES);
      expect(gpu.readFrame(gpuOff).readout).toBe('gpu');
      expect(cpu.readFrame(cpuOff).readout).toBe('cpu');
      expect(planeStats(gpuOff, cpuOff, 0, NV12_BYTES).max).toBe(0);

      // Beauty on: GPU NV12 matches CPU reference within Y/UV mean <= 1, max <= 3, and matches preview byte-for-byte.
      const typical = toEffectUniforms({ ...DEFAULT_BEAUTY, enabled: true })!;
      const srcRgba = src.getContext('2d')!.getImageData(0, 0, FRAME.width, FRAME.height).data;
      const expectedRgba = applyEffectCpu(srcRgba, FRAME.width, FRAME.height, typical);
      const expectedNv12 = new Uint8Array(NV12_BYTES);
      rgbaToNv12(expectedRgba, FRAME.width, FRAME.height, expectedNv12);

      gpu.setEffect(typical);
      const gpuOn = new Uint8Array(NV12_BYTES);
      expect(gpu.readFrame(gpuOn).readout).toBe('gpu');
      expect(gpu.effectStatus).toBe('ok');

      const ySize = FRAME.width * FRAME.height;
      const yStats = planeStats(gpuOn, expectedNv12, 0, ySize);
      const uvStats = planeStats(gpuOn, expectedNv12, ySize, NV12_BYTES);
      expect(yStats.mean).toBeLessThanOrEqual(1);
      expect(yStats.max).toBeLessThanOrEqual(3);
      expect(uvStats.mean).toBeLessThanOrEqual(1);
      expect(uvStats.max).toBeLessThanOrEqual(3);

      const previewRgba = gpu.canvas.getContext('2d')!.getImageData(0, 0, FRAME.width, FRAME.height).data;
      const previewNv12 = new Uint8Array(NV12_BYTES);
      rgbaToNv12(previewRgba, FRAME.width, FRAME.height, previewNv12);
      expect(planeStats(gpuOn, previewNv12, 0, NV12_BYTES).max).toBe(0);

      // Top-left stays reddish, bottom-left stays bluish (not flipped).
      const tl = gpu.canvas.getContext('2d')!.getImageData(60, 60, 1, 1).data;
      const bl = gpu.canvas.getContext('2d')!.getImageData(60, FRAME.height - 60, 1, 1).data;
      expect(tl[0]!).toBeGreaterThan(tl[2]! + 60);
      expect(bl[2]!).toBeGreaterThan(bl[0]! + 60);
    } finally {
      gpu.dispose();
      cpu.dispose();
    }
  });
});
