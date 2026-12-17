import { describe, expect, it } from 'vitest';
import { DEFAULT_BEAUTY, toEffectUniforms } from '../beauty/beauty';
import { createCompositor, type Source } from './compositor';
import { FRAME } from './layout';
import { NV12_BYTES } from './nv12';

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
  });
});
