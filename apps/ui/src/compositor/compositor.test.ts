import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_BEAUTY, toEffectUniforms } from '../beauty/beauty';
import { createCompositor, type EffectStatus, type Source } from './compositor';
import { FRAME } from './layout';
import { NV12_BYTES, rgbaToNv12 } from './nv12';

function canvasOf(w: number, h: number, paint: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  paint(c.getContext('2d')!);
  return c;
}

const solid = (color: string, w = 1280, h = 720) =>
  canvasOf(w, h, (ctx) => { ctx.fillStyle = color; ctx.fillRect(0, 0, w, h); });

const noise = (w: number, h: number) =>
  canvasOf(w, h, (ctx) => {
    const img = ctx.createImageData(w, h);
    let seed = 7;
    for (let i = 0; i < img.data.length; i += 1) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      img.data[i] = i % 4 === 3 ? 255 : seed >>> 24;
    }
    ctx.putImageData(img, 0, 0);
  });

// Every kind of input.
const inputs: Record<string, Source> = {
  'camera white': { kind: 'camera', picture: solid('#ffffff') },
  'camera 4:3 noise': { kind: 'camera', picture: noise(640, 480) },
  'camera without frames': { kind: 'camera', picture: document.createElement('video') },
  'result dark': { kind: 'result', picture: solid('#16181d') },
  'result portrait noise': { kind: 'result', picture: noise(360, 640) },
  'card test': { kind: 'card', card: 'test' },
  'card connecting': { kind: 'card', card: 'connecting' },
  'card paused': { kind: 'card', card: 'paused' },
};

function run(source: Source) {
  const comp = createCompositor();
  comp.setSource(source);
  const nv12 = new Uint8Array(NV12_BYTES);
  const info = comp.readFrame(nv12);
  return { comp, info, nv12 };
}

function differing(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let n = Math.abs(a.length - b.length);
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) if (a[i] !== b[i]) n += 1;
  return n;
}

const at = (canvas: HTMLCanvasElement, x: number, y: number) => [...canvas.getContext('2d')!.getImageData(x, y, 1, 1).data];

describe('compositor', () => {
  it('draws the whole frame without overlaying anything', () => {
    expect(at(run(inputs['camera white']!).comp.canvas, 640, 400)).toEqual([255, 255, 255, 255]);
    expect(at(run(inputs['camera white']!).comp.canvas, FRAME.width - 40, 40)).toEqual([255, 255, 255, 255]);
    expect(at(run(inputs['result dark']!).comp.canvas, FRAME.width - 40, 40)).toEqual([0x16, 0x18, 0x1d, 255]);
    expect(at(run(inputs['camera 4:3 noise']!).comp.canvas, 10, 360)).toEqual([0, 0, 0, 255]);
  });

  it('shows the connecting card while the camera has no frames', () => {
    expect(run(inputs['camera without frames']!).info.drawn).toBe('connecting');
    expect(run(inputs['result dark']!).info.drawn).toBe('result');
  });

  it.each(['card test', 'camera 4:3 noise', 'result portrait noise'])('GPU and CPU readout give equal NV12 on %s', (name) => {
    const gpu = createCompositor();
    const cpu = createCompositor(undefined, { readout: 'cpu' });
    gpu.setSource(inputs[name]!);
    cpu.setSource(inputs[name]!);
    const a = new Uint8Array(NV12_BYTES);
    const b = new Uint8Array(NV12_BYTES);
    expect(gpu.readFrame(a).readout).toBe('gpu');
    expect(cpu.readFrame(b).readout).toBe('cpu');
    expect(differing(a, b)).toBe(0);
  });

  it('counts frames across renderFrame and readFrame', () => {
    const comp = createCompositor();
    expect(comp.renderFrame().seq).toBe(1);
    expect(comp.readFrame(new Uint8Array(NV12_BYTES)).seq).toBe(2);
  });

  it('applies a color filter to camera frames and removes it when cleared', () => {
    const comp = createCompositor();
    comp.setSource({ kind: 'camera', picture: solid('#ff0000') });
    const mono = toEffectUniforms({
      ...DEFAULT_BEAUTY,
      enabled: true,
      filter: 'mono',
      intensity: 100,
      smoothing: 0,
      whiten: 0,
      rosy: 0,
      clarity: 0,
    });
    expect(mono).not.toBeNull();
    comp.setEffect(mono);
    comp.renderFrame();
    const [r, g, b] = at(comp.canvas, FRAME.width / 2, FRAME.height / 2);
    expect(Math.abs(r! - g!)).toBeLessThanOrEqual(2);
    expect(Math.abs(g! - b!)).toBeLessThanOrEqual(2);
    expect(r).toBeLessThan(255);

    comp.setEffect(null);
    comp.renderFrame();
    expect(at(comp.canvas, FRAME.width / 2, FRAME.height / 2)).toEqual([255, 0, 0, 255]);
    comp.dispose();
  });

  it('skips preview draw-back while hidden and resumes when visible', () => {
    const box = document.createElement('div');
    box.style.display = 'none';
    const comp = createCompositor(undefined, { idleWarmup: false });
    box.append(comp.canvas);
    document.body.append(box);
    try {
      const mono = toEffectUniforms({
        ...DEFAULT_BEAUTY,
        enabled: true,
        filter: 'mono',
        intensity: 100,
        smoothing: 0,
        whiten: 0,
        rosy: 0,
        clarity: 0,
      })!;
      comp.setSource({ kind: 'camera', picture: solid('#ff0000') });
      comp.setEffect(mono);

      const hiddenNv12 = new Uint8Array(NV12_BYTES);
      expect(comp.readFrame(hiddenNv12).readout).toBe('gpu');
      // NV12 output is monochrome (neutral chroma around 128), even though the hidden preview canvas was not copied back.
      const uvOffset = FRAME.width * FRAME.height;
      expect(Math.abs(hiddenNv12[uvOffset]! - 128)).toBeLessThanOrEqual(2);
      expect(Math.abs(hiddenNv12[uvOffset + 1]! - 128)).toBeLessThanOrEqual(2);
      expect(at(comp.canvas, FRAME.width / 2, FRAME.height / 2)).toEqual([255, 0, 0, 255]);

      // Once visible again, preview gets the exact same monochrome frame as NV12.
      box.style.display = 'block';
      const visibleNv12 = new Uint8Array(NV12_BYTES);
      expect(comp.readFrame(visibleNv12).readout).toBe('gpu');
      const [r, g, b] = at(comp.canvas, FRAME.width / 2, FRAME.height / 2);
      expect(Math.abs(r! - g!)).toBeLessThanOrEqual(2);
      expect(Math.abs(g! - b!)).toBeLessThanOrEqual(2);
      const fromPreview = new Uint8Array(NV12_BYTES);
      rgbaToNv12(comp.canvas.getContext('2d')!.getImageData(0, 0, FRAME.width, FRAME.height).data, FRAME.width, FRAME.height, fromPreview);
      expect(differing(visibleNv12, fromPreview)).toBe(0);
    } finally {
      comp.dispose();
      box.remove();
    }
  });

  it('toggles beauty off -> on -> off cleanly in the same WebGL2 context', () => {
    const comp = createCompositor(undefined, { idleWarmup: false });
    const cpu = createCompositor(undefined, { readout: 'cpu' });
    try {
      const source: Source = { kind: 'camera', picture: solid('#ff0000') };
      comp.setSource(source);
      cpu.setSource(source);
      const rawRef = new Uint8Array(NV12_BYTES);
      cpu.readFrame(rawRef);

      const off1 = new Uint8Array(NV12_BYTES);
      expect(comp.readFrame(off1).readout).toBe('gpu');
      expect(differing(off1, rawRef)).toBe(0);

      comp.setEffect(toEffectUniforms({ ...DEFAULT_BEAUTY, enabled: true, filter: 'mono', intensity: 100 })!);
      const on1 = new Uint8Array(NV12_BYTES);
      expect(comp.readFrame(on1).readout).toBe('gpu');
      expect(differing(on1, rawRef)).toBeGreaterThan(0);

      comp.setEffect(null);
      const off2 = new Uint8Array(NV12_BYTES);
      expect(comp.readFrame(off2).readout).toBe('gpu');
      expect(differing(off2, rawRef)).toBe(0);
    } finally {
      comp.dispose();
      cpu.dispose();
    }
  });

  it('marks effectStatus unavailable and outputs unfiltered frames when the beauty shader fails', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const comp = createCompositor(undefined, {
      idleWarmup: false,
      gpu: { effectFragmentSource: 'this is not valid glsl' },
    });
    const cpu = createCompositor(undefined, { readout: 'cpu' });
    const seen: EffectStatus[] = [];
    comp.onEffectStatus((s) => seen.push(s));
    try {
      comp.warmup();
      expect(comp.effectStatus).toBe('unavailable');
      expect(seen).toEqual(['unavailable']);

      const source: Source = { kind: 'camera', picture: solid('#ff0000') };
      comp.setSource(source);
      cpu.setSource(source);
      comp.setEffect(toEffectUniforms({ ...DEFAULT_BEAUTY, enabled: true, filter: 'mono', intensity: 100 })!);

      const out = new Uint8Array(NV12_BYTES);
      const expected = new Uint8Array(NV12_BYTES);
      comp.readFrame(out);
      cpu.readFrame(expected);
      expect(differing(out, expected)).toBe(0);
      expect(at(comp.canvas, FRAME.width / 2, FRAME.height / 2)).toEqual([255, 0, 0, 255]);
    } finally {
      comp.dispose();
      cpu.dispose();
      warn.mockRestore();
    }
  });

  it('falls back to CPU readout and unavailable effectStatus when WebGL2 is unavailable', () => {
    const orig = HTMLCanvasElement.prototype.getContext;
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      type: string,
      opts?: unknown,
    ) {
      if (type === 'webgl2') return null;
      return orig.call(this, type as '2d', opts as CanvasRenderingContext2DSettings);
    } as typeof HTMLCanvasElement.prototype.getContext);

    const comp = createCompositor(undefined, { idleWarmup: false });
    try {
      comp.setSource({ kind: 'camera', picture: solid('#ff0000') });
      comp.setEffect(toEffectUniforms({ ...DEFAULT_BEAUTY, enabled: true, filter: 'mono', intensity: 100 })!);
      const out = new Uint8Array(NV12_BYTES);
      const info = comp.readFrame(out);
      expect(info.readout).toBe('cpu');
      expect(comp.effectStatus).toBe('unavailable');
      expect(at(comp.canvas, FRAME.width / 2, FRAME.height / 2)).toEqual([255, 0, 0, 255]);
    } finally {
      comp.dispose();
      spy.mockRestore();
    }
  });

  it('falls back to CPU readout when the NV12 shader fails to compile', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const comp = createCompositor(undefined, {
      idleWarmup: false,
      gpu: { nv12FragmentSource: 'invalid nv12 glsl' },
    });
    try {
      comp.setSource({ kind: 'camera', picture: solid('#ff0000') });
      comp.setEffect(toEffectUniforms({ ...DEFAULT_BEAUTY, enabled: true, filter: 'mono', intensity: 100 })!);
      const out = new Uint8Array(NV12_BYTES);
      const info = comp.readFrame(out);
      expect(info.readout).toBe('cpu');
      expect(comp.effectStatus).toBe('unavailable');
      expect(at(comp.canvas, FRAME.width / 2, FRAME.height / 2)).toEqual([255, 0, 0, 255]);
    } finally {
      comp.dispose();
      warn.mockRestore();
    }
  });

  it('warms up shaders during idle before beauty is enabled', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const comp = createCompositor(undefined, {
      gpu: { effectFragmentSource: 'invalid glsl' },
    });
    try {
      const status = await new Promise<EffectStatus>((resolve) => {
        if (comp.effectStatus === 'unavailable') resolve('unavailable');
        else comp.onEffectStatus(resolve);
      });
      expect(status).toBe('unavailable');
    } finally {
      comp.dispose();
      warn.mockRestore();
    }
  });
});
