import { afterAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BEAUTY, toEffectUniforms } from '../beauty/beauty';
import { applyEffectCpu } from './effect-reference';

// Regression test for real portrait 720x1280 output (FRAME = 720x1280, PACKED = 180x1920, H = 1280).
// ORIENTATION is read from localStorage at module load time, so set it before importing orientation/layout/compositor.
const ORIENTATION_KEY = 'avtryon.orientation';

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

  it('crops the central portrait strip before scaling a landscape source', async () => {
    localStorage.setItem(ORIENTATION_KEY, 'portrait');
    const { createCompositor, NV12_BYTES } = await import('./compositor');
    const source = document.createElement('canvas');
    source.width = 1920;
    source.height = 1080;
    const ctx = source.getContext('2d')!;
    ctx.fillStyle = 'red';
    ctx.fillRect(0, 0, 1920, 1080);
    ctx.fillStyle = 'green';
    ctx.fillRect(656, 0, 606, 540);
    ctx.fillStyle = 'blue';
    ctx.fillRect(656, 540, 606, 540);
    const comp = createCompositor(undefined, { idleWarmup: false });
    try {
      comp.setSource({ kind: 'camera', picture: source });
      expect(comp.readFrame(new Uint8Array(NV12_BYTES)).readout).toBe('gpu');
      const preview = comp.canvas.getContext('2d')!;
      expect([...preview.getImageData(5, 10, 1, 1).data]).toEqual([0, 128, 0, 255]);
      expect([...preview.getImageData(715, 1240, 1, 1).data]).toEqual([0, 0, 255, 255]);
    } finally {
      comp.dispose();
    }
  });

  it('scales GPU clarity by the current camera or result crop, not the uncropped picture', async () => {
    localStorage.setItem(ORIENTATION_KEY, 'portrait');
    const { createCompositor, NV12_BYTES } = await import('./compositor');
    const locations = vi.spyOn(WebGL2RenderingContext.prototype, 'getUniformLocation');
    const uniforms = vi.spyOn(WebGL2RenderingContext.prototype, 'uniform1f');
    const comp = createCompositor(undefined, { idleWarmup: false });
    try {
      const effect = toEffectUniforms({ ...DEFAULT_BEAUTY, enabled: true, clarity: 100 })!;
      comp.setEffect(effect);
      const out = new Uint8Array(NV12_BYTES);
      for (const [kind, width, height, short] of [
        ['camera', 1920, 1080, 606], ['result', 1280, 720, 404], ['result', 1080, 1920, 1080],
      ] as const) {
        uniforms.mockClear();
        comp.setSource({ kind, picture: portraitFrame(width, height) });
        expect(comp.readFrame(out).readout).toBe('gpu');
        const index = locations.mock.calls.findIndex(([, name]) => name === 'u_clarity');
        const location = locations.mock.results[index]?.value;
        expect(location).toBeInstanceOf(WebGLUniformLocation);
        expect(uniforms.mock.calls.find(([at]) => at === location)?.[1]).toBeCloseTo(effect.clarity * short / 1080, 6);
      }
    } finally {
      comp.dispose();
      locations.mockRestore();
      uniforms.mockRestore();
    }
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
