import { describe, expect, it } from 'vitest';
import { DEFAULT_BEAUTY, toEffectUniforms, type EffectUniforms } from '../beauty/beauty';
import { createCompositor } from './compositor';
import { applyEffectCpu } from './effect-reference';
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

  it('feathers whitening inside the skin edge without lifting gray or blue pixels', () => {
    const src = testFrame();
    const ctx = src.getContext('2d')!;
    ctx.fillStyle = '#3164d8';
    ctx.fillRect(0, 0, 100, 100);
    ctx.fillStyle = '#e4b394';
    ctx.fillRect(100, 0, 100, 100);
    ctx.fillStyle = '#808080';
    ctx.fillRect(200, 0, 100, 100);
    ctx.fillStyle = '#eeeeee';
    ctx.fillRect(250, 0, 50, 100);
    ctx.fillStyle = '#d2c5b8';
    ctx.fillRect(300, 0, 50, 100);
    ctx.fillStyle = '#e1c7a5';
    ctx.fillRect(350, 0, 50, 100);
    const comp = createCompositor(undefined, { idleWarmup: false });
    try {
      comp.setSource({ kind: 'camera', picture: src });
      comp.setEffect({ ...IDENTITY, whiten: 1, rosy: 1 });
      expect(comp.readFrame(new Uint8Array(NV12_BYTES)).readout).toBe('gpu');
      const row = comp.canvas.getContext('2d')!.getImageData(0, 50, 400, 1).data;
      expect([...row.slice(99 * 4, 100 * 4)]).toEqual([49, 100, 216, 255]);
      expect([...row.slice(200 * 4, 201 * 4)]).toEqual([128, 128, 128, 255]);
      expect([...row.slice(275 * 4, 276 * 4)]).toEqual([238, 238, 238, 255]);
      expect([...row.slice(325 * 4, 326 * 4)]).toEqual([210, 197, 184, 255]);
      expect([...row.slice(375 * 4, 376 * 4)]).toEqual([225, 199, 165, 255]);
      const blue = (x: number) => row[x * 4 + 2]!;
      expect(blue(100)).toBeGreaterThan(148);
      expect(blue(100)).toBeLessThan(blue(101));
      expect(blue(101)).toBeLessThan(blue(102));
      expect(blue(102)).toBe(188);
    } finally {
      comp.dispose();
    }
  });

  it('limits non-skin smoothing to 10% while smoothing skin texture', () => {
    const src = testFrame();
    const ctx = src.getContext('2d')!;
    ctx.fillStyle = '#969696';
    ctx.fillRect(0, 0, 100, 100);
    ctx.fillStyle = '#787878';
    ctx.fillRect(50, 50, 1, 1);
    ctx.fillStyle = '#e4b394';
    ctx.fillRect(100, 0, 100, 100);
    ctx.fillStyle = '#c69576';
    ctx.fillRect(150, 50, 1, 1);
    ctx.fillStyle = '#101010';
    ctx.fillRect(170, 40, 1, 20);
    const comp = createCompositor(undefined, { idleWarmup: false });
    try {
      comp.setSource({ kind: 'camera', picture: src });
      comp.setEffect({ ...IDENTITY, smoothing: 1 });
      expect(comp.readFrame(new Uint8Array(NV12_BYTES)).readout).toBe('gpu');
      const row = comp.canvas.getContext('2d')!.getImageData(0, 50, 200, 1).data;
      expect(row[50 * 4]! - 120).toBeLessThanOrEqual(2);
      expect(row[150 * 4]! - 198).toBeGreaterThan(10);
      expect(row[170 * 4]!).toBeLessThanOrEqual(18);
      expect(row[169 * 4]!).toBeGreaterThanOrEqual(225);
    } finally {
      comp.dispose();
    }
  });

  it('limits only luma detail and adapts to the current stream, including try-on results', () => {
    const comp = createCompositor(undefined, { idleWarmup: false });
    const detail = (height: number, kind: 'camera' | 'result') => {
      const source = testFrame(height * 16 / 9, height);
      const ctx = source.getContext('2d')!;
      ctx.fillStyle = '#787878';
      ctx.fillRect(0, 0, source.width, source.height);
      ctx.fillStyle = '#9a9086';
      ctx.fillRect(source.width / 2, 0, source.width / 2, source.height);
      comp.setSource({ kind, picture: source });
      const read = (clarity: number) => {
        comp.setEffect({ ...IDENTITY, clarity });
        expect(comp.readFrame(new Uint8Array(NV12_BYTES)).readout).toBe('gpu');
        return comp.canvas.getContext('2d')!.getImageData(640, 300, 1, 1).data;
      };
      const raw = read(0);
      const sharp = read(1);
      const delta = [0, 1, 2].map(channel => sharp[channel]! - raw[channel]!);
      expect(Math.max(...delta) - Math.min(...delta)).toBeLessThanOrEqual(1);
      expect(Math.max(...delta)).toBeLessThanOrEqual(7);
      return delta[0]!;
    };
    try {
      const full = detail(1080, 'camera');
      expect(full).toBeGreaterThan(0);
      expect(detail(360, 'result')).toBeLessThan(full);
      expect(detail(1080, 'result')).toBe(full);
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
