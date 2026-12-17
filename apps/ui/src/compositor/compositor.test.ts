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

const MONO = toEffectUniforms({
  ...DEFAULT_BEAUTY,
  enabled: true,
  filter: 'mono',
  intensity: 100,
  smoothing: 0,
  whiten: 0,
  rosy: 0,
  clarity: 0,
})!;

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
  const comp = createCompositor(undefined, { idleWarmup: false });
  comp.setSource(source);
  const nv12 = new Uint8Array(NV12_BYTES);
  const info = comp.readFrame(nv12);
  comp.dispose();
  return { comp, info, nv12 };
}

function differing(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let n = Math.abs(a.length - b.length);
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) if (a[i] !== b[i]) n += 1;
  return n;
}

const at = (canvas: HTMLCanvasElement, x: number, y: number) => [...canvas.getContext('2d')!.getImageData(x, y, 1, 1).data];

const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

describe('compositor', () => {
  it('uploads the native video, rebuilding mip levels on size changes and preserving NV12 preview parity', async () => {
    const video = document.createElement('video');
    video.muted = true;
    const comp = createCompositor(undefined, { idleWarmup: false });
    const storage = vi.spyOn(WebGL2RenderingContext.prototype, 'texStorage2D');
    const upload = vi.spyOn(WebGL2RenderingContext.prototype, 'texSubImage2D');
    const mip = vi.spyOn(WebGL2RenderingContext.prototype, 'generateMipmap');
    const actual = new Uint8Array(NV12_BYTES);
    const expected = new Uint8Array(NV12_BYTES);
    try {
      comp.setSource({ kind: 'camera', picture: video });
      for (const [width, height] of [[1920, 1080], [640, 360]] as const) {
        const source = solid('#dd5500', width, height);
        const stream = source.captureStream(30);
        video.srcObject = stream;
        try {
          await video.play();
          for (const effect of [null, MONO]) {
            comp.setEffect(effect);
            expect(comp.readFrame(actual).readout).toBe('gpu');
            expect(upload.mock.calls.at(-1)?.at(-1)).toBe(video);
            const image = comp.canvas.getContext('2d')!.getImageData(0, 0, FRAME.width, FRAME.height);
            rgbaToNv12(image.data, FRAME.width, FRAME.height, expected);
            expect(differing(actual, expected)).toBe(0);
          }
        } finally {
          stream.getTracks().forEach(track => track.stop());
          video.srcObject = null;
        }
      }
      expect(storage.mock.calls.map(call => [call[1], call[3], call[4]])).toContainEqual([11, 1920, 1080]);
      expect(storage.mock.calls.map(call => [call[1], call[3], call[4]])).toContainEqual([1, 640, 360]);
      expect(mip).toHaveBeenCalledTimes(2);
    } finally {
      comp.dispose();
      mip.mockRestore();
      upload.mockRestore();
      storage.mockRestore();
    }
  });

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

  it.each(['card test', 'camera white', 'camera 4:3 noise', 'result portrait noise'])('keeps GPU and CPU NV12 equal to their own preview on %s', (name) => {
    const gpu = createCompositor(undefined, { idleWarmup: false });
    const cpu = createCompositor(undefined, { readout: 'cpu' });
    try {
      gpu.setSource(inputs[name]!);
      cpu.setSource(inputs[name]!);
      const a = new Uint8Array(NV12_BYTES);
      const b = new Uint8Array(NV12_BYTES);
      expect(gpu.readFrame(a).readout).toBe('gpu');
      expect(cpu.readFrame(b).readout).toBe('cpu');
      const preview = new Uint8Array(NV12_BYTES);
      for (const [compositor, output] of [[gpu, a], [cpu, b]] as const) {
        const pixels = compositor.canvas.getContext('2d')!.getImageData(0, 0, FRAME.width, FRAME.height);
        rgbaToNv12(pixels.data, FRAME.width, FRAME.height, preview);
        expect(differing(preview, output)).toBe(0);
      }
      if (name === 'card test' || name === 'camera white') expect(differing(a, b)).toBe(0);
      else {
        let difference = 0;
        for (let index = 0; index < a.length; index++) difference += Math.abs(a[index]! - b[index]!);
        expect(difference / a.length).toBeLessThan(12);
      }
    } finally {
      gpu.dispose();
      cpu.dispose();
    }
  });

  it('counts frames across renderFrame and readFrame', () => {
    const comp = createCompositor(undefined, { idleWarmup: false });
    try {
      expect(comp.renderFrame().seq).toBe(1);
      expect(comp.readFrame(new Uint8Array(NV12_BYTES)).seq).toBe(2);
    } finally {
      comp.dispose();
    }
  });

  it('applies a color filter to camera frames and removes it when cleared', () => {
    const comp = createCompositor(undefined, { idleWarmup: false });
    try {
      comp.setSource({ kind: 'camera', picture: solid('#ff0000') });
      comp.setEffect(MONO);
      comp.renderFrame();
      const [r, g, b] = at(comp.canvas, FRAME.width / 2, FRAME.height / 2);
      expect(Math.abs(r! - g!)).toBeLessThanOrEqual(2);
      expect(Math.abs(g! - b!)).toBeLessThanOrEqual(2);
      expect(r).toBeLessThan(255);

      comp.setEffect(null);
      comp.renderFrame();
      expect(at(comp.canvas, FRAME.width / 2, FRAME.height / 2)).toEqual([255, 0, 0, 255]);
    } finally {
      comp.dispose();
    }
  });

  it('keeps the hidden preview filtered and flushes the latest filtered frame before the first paint after showing', async () => {
    const box = document.createElement('div');
    box.style.display = 'none';
    const comp = createCompositor(undefined, { idleWarmup: false });
    box.append(comp.canvas);
    document.body.append(box);
    try {
      comp.setSource({ kind: 'camera', picture: solid('#ff0000') });
      comp.setEffect(MONO);
      const firstHiddenNv12 = new Uint8Array(NV12_BYTES);
      expect(comp.readFrame(firstHiddenNv12).readout).toBe('gpu');
      const [r1, g1, b1] = at(comp.canvas, FRAME.width / 2, FRAME.height / 2);
      expect(Math.abs(r1! - g1!)).toBeLessThanOrEqual(2);
      expect(Math.abs(g1! - b1!)).toBeLessThanOrEqual(2);

      // Switch to green while hidden: NV12 updates, blit is skipped, and hidden preview stays filtered (never raw green).
      comp.setSource({ kind: 'camera', picture: solid('#00ff00') });
      const secondHiddenNv12 = new Uint8Array(NV12_BYTES);
      expect(comp.readFrame(secondHiddenNv12).readout).toBe('gpu');
      const uvOffset = FRAME.width * FRAME.height;
      expect(Math.abs(secondHiddenNv12[uvOffset]! - 128)).toBeLessThanOrEqual(2);
      expect(Math.abs(secondHiddenNv12[uvOffset + 1]! - 128)).toBeLessThanOrEqual(2);
      // Hidden canvas kept the earlier filtered grey (red luma) instead of being overwritten with unfiltered green.
      expect(at(comp.canvas, FRAME.width / 2, FRAME.height / 2)).toEqual([r1, g1, b1, 255]);

      // Show preview WITHOUT calling readFrame: synchronously it is already filtered, and on the first painted frame
      // ResizeObserver has flushed the latest filtered green frame (matching secondHiddenNv12 byte-for-byte).
      box.style.display = 'block';
      const [rs, gs, bs] = at(comp.canvas, FRAME.width / 2, FRAME.height / 2);
      expect(Math.abs(rs! - gs!)).toBeLessThanOrEqual(2);
      expect(Math.abs(gs! - bs!)).toBeLessThanOrEqual(2);

      await nextPaint();
      const [rp, gp, bp] = at(comp.canvas, FRAME.width / 2, FRAME.height / 2);
      expect(Math.abs(rp! - gp!)).toBeLessThanOrEqual(2);
      expect(Math.abs(gp! - bp!)).toBeLessThanOrEqual(2);
      expect(rp!).toBeGreaterThan(r1! + 40);
      const fromPreview = new Uint8Array(NV12_BYTES);
      rgbaToNv12(comp.canvas.getContext('2d')!.getImageData(0, 0, FRAME.width, FRAME.height).data, FRAME.width, FRAME.height, fromPreview);
      expect(differing(secondHiddenNv12, fromPreview)).toBe(0);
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

      comp.setEffect(MONO);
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

  it('recovers GPU readout and filtered output after webglcontextlost and webglcontextrestored', async () => {
    let capturedGl: WebGL2RenderingContext | null = null;
    const orig = HTMLCanvasElement.prototype.getContext;
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      type: string,
      opts?: unknown,
    ) {
      const ctx = orig.call(this, type as '2d', opts as CanvasRenderingContext2DSettings);
      if (type === 'webgl2' && ctx) capturedGl = ctx as unknown as WebGL2RenderingContext;
      return ctx;
    } as typeof HTMLCanvasElement.prototype.getContext);

    const comp = createCompositor(undefined, { idleWarmup: false });
    const statuses: EffectStatus[] = [];
    comp.onEffectStatus((s) => statuses.push(s));
    try {
      comp.setSource({ kind: 'camera', picture: solid('#ff0000') });
      comp.setEffect(MONO);
      const before = new Uint8Array(NV12_BYTES);
      expect(comp.readFrame(before).readout).toBe('gpu');
      expect(comp.effectStatus).toBe('ok');
      expect(capturedGl).not.toBeNull();

      const loseExt = capturedGl!.getExtension('WEBGL_lose_context');
      expect(loseExt).not.toBeNull();

      const waitStatus = (target: EffectStatus, label: string) =>
        new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`timed out waiting for ${label} (current=${comp.effectStatus}, lost=${capturedGl?.isContextLost()})`)), 3000);
          const off = comp.onEffectStatus((s) => {
            if (s === target) { clearTimeout(timer); off(); resolve(); }
          });
        });

      const lostDone = waitStatus('unavailable', 'webglcontextlost');
      loseExt!.loseContext();
      await lostDone;
      // Yield a macrotask so Blink finishes DispatchContextLostEvent (reading defaultPrevented) before restoreContext().
      await new Promise((r) => setTimeout(r, 0));

      expect(comp.effectStatus).toBe('unavailable');
      const whileLost = new Uint8Array(NV12_BYTES);
      expect(comp.readFrame(whileLost).readout).toBe('cpu');
      expect(at(comp.canvas, FRAME.width / 2, FRAME.height / 2)).toEqual([255, 0, 0, 255]);

      const restoredDone = waitStatus('ok', 'webglcontextrestored');
      loseExt!.restoreContext();
      await restoredDone;

      expect(comp.effectStatus).toBe('ok');
      expect(statuses).toEqual(['unavailable', 'ok']);
      const after = new Uint8Array(NV12_BYTES);
      expect(comp.readFrame(after).readout).toBe('gpu');
      expect(differing(before, after)).toBe(0);
    } finally {
      comp.dispose();
      spy.mockRestore();
    }
  });

  it('allows one rebuild attempt on warmup or setEffect after a non-lost failure, then stops retrying', () => {
    const orig = HTMLCanvasElement.prototype.getContext;
    let glCalls = 0;
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      type: string,
      opts?: unknown,
    ) {
      if (type === 'webgl2') {
        glCalls += 1;
        if (glCalls === 1) return null;
      }
      return orig.call(this, type as '2d', opts as CanvasRenderingContext2DSettings);
    } as typeof HTMLCanvasElement.prototype.getContext);

    const comp = createCompositor(undefined, { idleWarmup: false });
    try {
      comp.warmup();
      expect(comp.effectStatus).toBe('unavailable');
      expect(glCalls).toBe(1);

      comp.setSource({ kind: 'camera', picture: solid('#ff0000') });
      const cpuOut = new Uint8Array(NV12_BYTES);
      expect(comp.readFrame(cpuOut).readout).toBe('cpu');
      expect(glCalls).toBe(1);

      // Next setEffect triggers the one rebuild attempt, which now succeeds.
      comp.setEffect(MONO);
      expect(glCalls).toBe(2);
      expect(comp.effectStatus).toBe('ok');
      const gpuOut = new Uint8Array(NV12_BYTES);
      expect(comp.readFrame(gpuOut).readout).toBe('gpu');
      expect(differing(cpuOut, gpuOut)).toBeGreaterThan(0);

      // Persistent non-lost failure: retries at most once on warmup/setEffect, then stops.
      glCalls = 0;
      spy.mockImplementation(function (this: HTMLCanvasElement, type: string, opts?: unknown) {
        if (type === 'webgl2') {
          glCalls += 1;
          return null;
        }
        return orig.call(this, type as '2d', opts as CanvasRenderingContext2DSettings);
      } as typeof HTMLCanvasElement.prototype.getContext);
      const persistent = createCompositor(undefined, { idleWarmup: false });
      try {
        persistent.warmup();
        expect(glCalls).toBe(1);
        persistent.warmup(); // 1 rebuild attempt
        expect(glCalls).toBe(2);
        persistent.warmup(); // capped, no further retries
        persistent.setEffect(MONO);
        expect(glCalls).toBe(2);
        expect(persistent.effectStatus).toBe('unavailable');
      } finally {
        persistent.dispose();
      }
    } finally {
      comp.dispose();
      spy.mockRestore();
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
      comp.setEffect(MONO);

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

  it('falls back to CPU readout when WebGL2 or the NV12 shader is unavailable', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const comp = createCompositor(undefined, {
      idleWarmup: false,
      gpu: { nv12FragmentSource: 'invalid nv12 glsl' },
    });
    try {
      comp.setSource({ kind: 'camera', picture: solid('#ff0000') });
      comp.setEffect(MONO);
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

  it('explicitly unbinds and deletes every GL resource on dispose and partial init failure without WEBGL_lose_context', () => {
    const orig = HTMLCanvasElement.prototype.getContext;
    const tracked: {
      gl: WebGL2RenderingContext;
      created: { tex: Set<unknown>; fbo: Set<unknown>; prog: Set<unknown>; shader: Set<unknown>; vao: Set<unknown> };
      deleted: { tex: Set<unknown>; fbo: Set<unknown>; prog: Set<unknown>; shader: Set<unknown>; vao: Set<unknown> };
      unbound: { prog: boolean; vao: boolean; fbo: boolean; tex: boolean };
      loseRequested: number;
    }[] = [];

    let failFbo = false;
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      type: string,
      opts?: unknown,
    ) {
      const ctx = orig.call(this, type as '2d', opts as CanvasRenderingContext2DSettings);
      if (type !== 'webgl2' || !ctx) return ctx;
      const gl = ctx as unknown as WebGL2RenderingContext;
      const rec = {
        gl,
        created: { tex: new Set(), fbo: new Set(), prog: new Set(), shader: new Set(), vao: new Set() },
        deleted: { tex: new Set(), fbo: new Set(), prog: new Set(), shader: new Set(), vao: new Set() },
        unbound: { prog: false, vao: false, fbo: false, tex: false },
        loseRequested: 0,
      };
      tracked.push(rec);

      const origGetExt = gl.getExtension.bind(gl);
      vi.spyOn(gl, 'getExtension').mockImplementation((name: string) => {
        if (name === 'WEBGL_lose_context') {
          rec.loseRequested += 1;
          return null;
        }
        return origGetExt(name);
      });
      if (failFbo) {
        vi.spyOn(gl, 'checkFramebufferStatus').mockReturnValue(gl.FRAMEBUFFER_INCOMPLETE_ATTACHMENT);
      }

      const wrapCreate = <K extends keyof typeof rec.created>(
        method: 'createTexture' | 'createFramebuffer' | 'createProgram' | 'createShader' | 'createVertexArray',
        bucket: K,
      ) => {
        const fn = gl[method].bind(gl) as (...args: unknown[]) => unknown;
        vi.spyOn(gl, method).mockImplementation(((...args: unknown[]) => {
          const obj = fn(...args);
          if (obj) rec.created[bucket].add(obj);
          return obj;
        }) as never);
      };
      const wrapDelete = <K extends keyof typeof rec.deleted>(
        method: 'deleteTexture' | 'deleteFramebuffer' | 'deleteProgram' | 'deleteShader' | 'deleteVertexArray',
        bucket: K,
      ) => {
        const fn = gl[method].bind(gl) as (obj: unknown) => void;
        vi.spyOn(gl, method).mockImplementation(((obj: unknown) => {
          if (obj) rec.deleted[bucket].add(obj);
          fn(obj);
        }) as never);
      };

      wrapCreate('createTexture', 'tex');
      wrapCreate('createFramebuffer', 'fbo');
      wrapCreate('createProgram', 'prog');
      wrapCreate('createShader', 'shader');
      wrapCreate('createVertexArray', 'vao');
      wrapDelete('deleteTexture', 'tex');
      wrapDelete('deleteFramebuffer', 'fbo');
      wrapDelete('deleteProgram', 'prog');
      wrapDelete('deleteShader', 'shader');
      wrapDelete('deleteVertexArray', 'vao');

      const origUseProgram = gl.useProgram.bind(gl);
      vi.spyOn(gl, 'useProgram').mockImplementation((p) => { if (p === null) rec.unbound.prog = true; origUseProgram(p); });
      const origBindVao = gl.bindVertexArray.bind(gl);
      vi.spyOn(gl, 'bindVertexArray').mockImplementation((v) => { if (v === null) rec.unbound.vao = true; origBindVao(v); });
      const origBindFbo = gl.bindFramebuffer.bind(gl);
      vi.spyOn(gl, 'bindFramebuffer').mockImplementation((t, f) => { if (f === null) rec.unbound.fbo = true; origBindFbo(t, f); });
      const origBindTex = gl.bindTexture.bind(gl);
      vi.spyOn(gl, 'bindTexture').mockImplementation((t, tx) => { if (tx === null) rec.unbound.tex = true; origBindTex(t, tx); });
      return ctx;
    } as typeof HTMLCanvasElement.prototype.getContext);

    try {
      // 1) Normal lifecycle -> explicit dispose with WEBGL_lose_context stubbed to null.
      const comp = createCompositor(undefined, { idleWarmup: false });
      comp.setSource({ kind: 'camera', picture: solid('#ff0000') });
      comp.setEffect(MONO);
      expect(comp.readFrame(new Uint8Array(NV12_BYTES)).readout).toBe('gpu');
      comp.dispose();

      const normal = tracked[0]!;
      expect(normal.loseRequested).toBe(0);
      expect(normal.unbound).toEqual({ prog: true, vao: true, fbo: true, tex: true });
      expect(normal.created.tex.size).toBe(3);
      expect(normal.deleted.tex).toEqual(normal.created.tex);
      expect(normal.created.fbo.size).toBe(2);
      expect(normal.deleted.fbo).toEqual(normal.created.fbo);
      expect(normal.created.prog.size).toBe(2);
      expect(normal.deleted.prog).toEqual(normal.created.prog);
      expect(normal.created.shader.size).toBe(4);
      expect(normal.deleted.shader).toEqual(normal.created.shader);
      expect(normal.created.vao.size).toBe(1);
      expect(normal.deleted.vao).toEqual(normal.created.vao);

      // 2) Partial init failure -> cleans up every allocated resource without WEBGL_lose_context.
      failFbo = true;
      const partial = createCompositor(undefined, { idleWarmup: false });
      partial.warmup();
      expect(partial.effectStatus).toBe('unavailable');
      partial.dispose();

      const failed = tracked[1]!;
      expect(failed.loseRequested).toBe(0);
      expect(failed.deleted.tex).toEqual(failed.created.tex);
      expect(failed.deleted.fbo).toEqual(failed.created.fbo);
      expect(failed.deleted.prog).toEqual(failed.created.prog);
      expect(failed.deleted.shader).toEqual(failed.created.shader);
      expect(failed.deleted.vao).toEqual(failed.created.vao);
    } finally {
      spy.mockRestore();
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
