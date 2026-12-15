import { describe, expect, it } from 'vitest';
import { createCompositor, type Source } from './compositor';
import { LABEL_RECT } from './label';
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

// Every kind of input, including a picture painted in the label box's own colour.
const inputs: Record<string, Source> = {
  'camera white': { kind: 'camera', picture: solid('#ffffff') },
  'camera 4:3 noise': { kind: 'camera', picture: noise(640, 480) },
  'camera without frames': { kind: 'camera', picture: document.createElement('video') },
  'result in label colour': { kind: 'result', picture: solid('#16181d') },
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
  return { comp, info, nv12, rgba: labelRgba(comp.canvas) };
}

function labelRgba(canvas: HTMLCanvasElement): Uint8ClampedArray {
  const { x, y, width, height } = LABEL_RECT;
  return canvas.getContext('2d')!.getImageData(x, y, width, height).data;
}

function labelLuma(nv12: Uint8Array): Uint8Array {
  const { x, y, width, height } = LABEL_RECT;
  const out = new Uint8Array(width * height);
  for (let r = 0; r < height; r += 1) {
    const start = (y + r) * FRAME.width + x;
    out.set(nv12.subarray(start, start + width), r * width);
  }
  return out;
}

function differing(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let n = Math.abs(a.length - b.length);
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) if (a[i] !== b[i]) n += 1;
  return n;
}

const at = (canvas: HTMLCanvasElement, x: number, y: number) => [...canvas.getContext('2d')!.getImageData(x, y, 1, 1).data];

describe('AI label', () => {
  const reference = run(inputs['card paused']!);

  it.each(Object.keys(inputs))('is pixel-identical on %s (canvas and NV12)', (name) => {
    const r = run(inputs[name]!);
    expect(differing(r.rgba, reference.rgba)).toBe(0);
    expect(differing(labelLuma(r.nv12), labelLuma(reference.nv12))).toBe(0);
  });

  it('is an opaque box with real text in it', () => {
    const px = reference.rgba;
    let text = 0;
    let seeThrough = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] !== 255) seeThrough += 1;
      if (px[i]! > 200 && px[i + 1]! > 200 && px[i + 2]! > 200) text += 1;
    }
    expect(seeThrough).toBe(0);
    expect(text).toBeGreaterThan(100);
    expect([...px.subarray(0, 4)]).toEqual([0x16, 0x18, 0x1d, 255]);
  });

  it('stays identical while the test card counter runs', () => {
    const comp = createCompositor();
    comp.setSource(inputs['card test']!);
    for (let i = 0; i < 30; i += 1) {
      comp.renderFrame();
      expect(differing(labelRgba(comp.canvas), reference.rgba)).toBe(0);
    }
  });
});

describe('compositor', () => {
  it('draws the source around the label', () => {
    expect(at(run(inputs['camera white']!).comp.canvas, 640, 400)).toEqual([255, 255, 255, 255]);
    expect(at(run(inputs['camera 4:3 noise']!).comp.canvas, 10, 360)).toEqual([0, 0, 0, 255]);
  });

  it('shows the connecting card while the camera has no frames', () => {
    expect(run(inputs['camera without frames']!).info.drawn).toBe('connecting');
    expect(run(inputs['result in label colour']!).info.drawn).toBe('result');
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
});
