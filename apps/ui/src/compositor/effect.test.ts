import { describe, expect, it } from 'vitest';
import { DEFAULT_BEAUTY, toEffectUniforms, type EffectUniforms } from '../beauty/beauty';
import { createCompositor } from './compositor';
import { FRAME } from './layout';
import { NV12_BYTES, rgbaToNv12 } from './nv12';

const IDENTITY: EffectUniforms = {
  smoothing: 0,
  whiten: 0,
  rosy: 0,
  clarity: 0,
  brightness: 0,
  contrast: 1,
  saturation: 1,
  temperature: 0,
  tint: 0,
  vignette: 0,
  fade: 0,
  grain: 0,
};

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
    const top = mix(rgba[i00 + c]!, rgba[i10 + c]!, fx);
    const bot = mix(rgba[i01 + c]!, rgba[i11 + c]!, fx);
    out[c] = mix(top, bot, fy) / 255;
  }
  return out;
}

/** CPU reference implementation matching the beauty/filter fragment shader in effect.ts. */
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

      const dx = uu - 0.5;
      const dy = v - 0.5;
      const vig = 1 - u.vignette * smoothstep(0.35, 0.85, Math.hypot(dx, dy));
      r *= vig;
      g *= vig;
      b *= vig;

      const s = Math.sin(fx * 12.9898 + fy * 78.233) * 43758.5453;
      const n = (s - Math.floor(s)) - 0.5;
      const grain = n * u.grain * 0.12;
      r += grain;
      g += grain;
      b += grain;

      out[idx] = Math.round(clamp(r, 0, 1) * 255);
      out[idx + 1] = Math.round(clamp(g, 0, 1) * 255);
      out[idx + 2] = Math.round(clamp(b, 0, 1) * 255);
      out[idx + 3] = 255;
    }
  }
  return out;
}

/** Rich test frame covering skin tones, gradients, sharp edges and fine texture. */
function testFrame(w = FRAME.width, h = FRAME.height): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, '#d8a684');
  grad.addColorStop(0.5, '#5a88b8');
  grad.addColorStop(1, '#2a3340');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Skin-tone portrait patch in the centre + sharp color blocks in the corners.
  ctx.fillStyle = '#e4b394';
  ctx.fillRect(Math.floor(w * 0.3), Math.floor(h * 0.2), Math.floor(w * 0.4), Math.floor(h * 0.6));
  ctx.fillStyle = '#c88c6c';
  ctx.fillRect(Math.floor(w * 0.38), Math.floor(h * 0.3), Math.floor(w * 0.24), Math.floor(h * 0.12));
  ctx.fillStyle = '#d9483b';
  ctx.fillRect(20, 20, 140, 100);
  ctx.fillStyle = '#2d9d5f';
  ctx.fillRect(w - 160, 20, 140, 100);
  ctx.fillStyle = '#3164d8';
  ctx.fillRect(20, h - 120, 140, 100);
  return canvas;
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

describe('unified GPU beauty + NV12 pipeline', () => {
  const typical = toEffectUniforms({ ...DEFAULT_BEAUTY, enabled: true })!;
  const warmStrong = toEffectUniforms({
    enabled: true,
    smoothing: 60,
    whiten: 40,
    rosy: 30,
    clarity: 25,
    filter: 'warm',
    intensity: 80,
  })!;

  it.each([
    ['identity uniforms', IDENTITY],
    ['typical beauty (DEFAULT_BEAUTY enabled)', typical],
    ['warm strong preset', warmStrong],
  ])('matches CPU reference NV12 on %s (Y mean <= 1, max <= 3)', (_name, uniforms) => {
    const src = testFrame();
    const srcRgba = src.getContext('2d')!.getImageData(0, 0, FRAME.width, FRAME.height).data;
    const expectedRgba = applyEffectCpu(srcRgba, FRAME.width, FRAME.height, uniforms);
    const expectedNv12 = new Uint8Array(NV12_BYTES);
    rgbaToNv12(expectedRgba, FRAME.width, FRAME.height, expectedNv12);

    const comp = createCompositor(undefined, { idleWarmup: false });
    try {
      comp.setSource({ kind: 'camera', picture: src });
      comp.setEffect(uniforms);
      const actualNv12 = new Uint8Array(NV12_BYTES);
      const info = comp.readFrame(actualNv12);
      expect(info.readout).toBe('gpu');
      expect(comp.effectStatus).toBe('ok');

      const ySize = FRAME.width * FRAME.height;
      const yStats = planeStats(actualNv12, expectedNv12, 0, ySize);
      const uvStats = planeStats(actualNv12, expectedNv12, ySize, NV12_BYTES);
      expect(yStats.mean).toBeLessThanOrEqual(1);
      expect(yStats.max).toBeLessThanOrEqual(3);
      expect(uvStats.mean).toBeLessThanOrEqual(1);
      expect(uvStats.max).toBeLessThanOrEqual(3);
    } finally {
      comp.dispose();
    }
  });

  it('produces the exact same filtered frame and orientation on preview and NV12', () => {
    const src = testFrame();
    const comp = createCompositor(undefined, { idleWarmup: false });
    try {
      comp.setSource({ kind: 'camera', picture: src });
      comp.setEffect(typical);
      const nv12 = new Uint8Array(NV12_BYTES);
      const info = comp.readFrame(nv12);
      expect(info.readout).toBe('gpu');

      // Convert the preview canvas via CPU rgbaToNv12; it must match the GPU NV12 output byte-for-byte.
      const previewData = comp.canvas.getContext('2d')!.getImageData(0, 0, FRAME.width, FRAME.height).data;
      const previewNv12 = new Uint8Array(NV12_BYTES);
      rgbaToNv12(previewData, FRAME.width, FRAME.height, previewNv12);
      const yStats = planeStats(nv12, previewNv12, 0, FRAME.width * FRAME.height);
      const uvStats = planeStats(nv12, previewNv12, FRAME.width * FRAME.height, NV12_BYTES);
      expect(yStats.max).toBe(0);
      expect(uvStats.max).toBe(0);

      // Verify orientation is not vertically flipped: top-left block stays reddish, bottom-left stays bluish.
      const tl = comp.canvas.getContext('2d')!.getImageData(60, 60, 1, 1).data;
      const bl = comp.canvas.getContext('2d')!.getImageData(60, FRAME.height - 60, 1, 1).data;
      expect(tl[0]!).toBeGreaterThan(tl[2]! + 60);
      expect(bl[2]!).toBeGreaterThan(bl[0]! + 60);
    } finally {
      comp.dispose();
    }
  });
});
