import { drawCard, type Card } from './cards';
import { ORIENTATION, cropFor } from '../orientation';
import { FRAME, fitContain, type Size } from './layout';
import { rgbaToNv12 } from './nv12';
import type { EffectUniforms } from '../beauty/beauty';

export { NV12_BYTES } from './nv12';
import { createGpuNv12, type GpuNv12, type GpuNv12Options } from './nv12-gpu';

export type Picture = HTMLVideoElement | HTMLCanvasElement | ImageBitmap;

export type Source =
  | { readonly kind: 'camera'; readonly picture: Picture }
  | { readonly kind: 'result'; readonly picture: Picture }
  | { readonly kind: 'card'; readonly card: Card };

export type FrameInfo = { readonly seq: number; readonly drawn: 'camera' | 'result' | Card };

/** gpu: WebGL2 converts the canvas to NV12 (fast); cpu: getImageData + rgbaToNv12 (fallback and reference). */
export type Readout = 'gpu' | 'cpu';

/** ok: GPU beauty/filter pipeline is ready (or not yet failed); unavailable: WebGL2 or shader failed, output is unfiltered. */
export type EffectStatus = 'ok' | 'unavailable';

export type CompositorOptions = {
  readonly readout?: Readout;
  /** Schedule WebGL2 context & shader warmup when the browser is idle (default true for gpu readout). */
  readonly idleWarmup?: boolean;
  /** Advanced/test hook for the shared WebGL2 pipeline. */
  readonly gpu?: GpuNv12Options;
};

export interface Compositor {
  /** Preview canvas; frames for other apps come only from readFrame. */
  readonly canvas: HTMLCanvasElement;
  /** Whether the GPU beauty/filter shader is available on this machine. */
  readonly effectStatus: EffectStatus;
  /** Subscribe to effectStatus changes; returns an unsubscribe callback. */
  onEffectStatus(listener: (status: EffectStatus) => void): () => void;
  /** Pre-create the WebGL2 context and compile shaders ahead of the first beauty/NV12 frame. */
  warmup(): void;
  setSource(source: Source): void;
  /** Null removes the effect; otherwise camera and result frames get this effect before readout. */
  setEffect(effect: EffectUniforms | null): void;
  /** Draw the next frame for the local preview. */
  renderFrame(): FrameInfo;
  /** Draw the next frame and read it out as NV12 into out (NV12_BYTES long). */
  readFrame(out: Uint8Array): FrameInfo & { readonly readout: Readout };
  /** Release the WebGL2 context, observers and any pending idle warmup. */
  dispose(): void;
}

export function createCompositor(
  canvas: HTMLCanvasElement = document.createElement('canvas'),
  options: CompositorOptions = {},
): Compositor {
  canvas.width = FRAME.width;
  canvas.height = FRAME.height;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('2D canvas is not available');
  const ctx: CanvasRenderingContext2D = context;

  let gpu: GpuNv12 | null | undefined;
  let effectStatus: EffectStatus = 'ok';
  const statusListeners = new Set<(status: EffectStatus) => void>();
  let source: Source = { kind: 'card', card: 'connecting' };
  let seq = 0;
  let effect: EffectUniforms | null = null;
  let previewDirty = false;
  let hasUnshownFiltered = false;
  let hadNonLostFailure = false;
  let nonLostRetriesLeft = 1;
  let cancelIdle: (() => void) | null = null;
  let disposed = false;

  function setEffectStatus(next: EffectStatus): void {
    if (effectStatus === next) return;
    effectStatus = next;
    for (const listener of statusListeners) listener(next);
  }

  function clearIdle(): void {
    if (!cancelIdle) return;
    cancelIdle();
    cancelIdle = null;
  }

  function ensureGpu(): GpuNv12 | null {
    if (disposed) return null;
    if (gpu !== undefined) return gpu;
    clearIdle();
    gpu = createGpuNv12({
      ...options.gpu,
      onContextLost() {
        hasUnshownFiltered = false;
        setEffectStatus('unavailable');
        options.gpu?.onContextLost?.();
      },
      onContextRestored(state) {
        hasUnshownFiltered = false;
        const ok = state.hasEffect && (options.readout === 'cpu' || state.hasNv12);
        if (ok) {
          hadNonLostFailure = false;
          nonLostRetriesLeft = 1;
          setEffectStatus('ok');
        } else {
          hadNonLostFailure = true;
          setEffectStatus('unavailable');
        }
        options.gpu?.onContextRestored?.(state);
      },
    });
    const healthy = Boolean(gpu && gpu.hasEffect && (options.readout === 'cpu' || gpu.hasNv12));
    if (healthy) {
      hadNonLostFailure = false;
      nonLostRetriesLeft = 1;
      setEffectStatus('ok');
    } else {
      hadNonLostFailure = true;
      setEffectStatus('unavailable');
    }
    return gpu;
  }

  function dropGpu(): void {
    if (gpu) gpu.dispose();
    gpu = null;
    hasUnshownFiltered = false;
    hadNonLostFailure = true;
    setEffectStatus('unavailable');
  }

  function maybeRetryGpu(): void {
    if (disposed || !hadNonLostFailure || nonLostRetriesLeft <= 0) return;
    if (gpu?.isContextLost()) return;
    nonLostRetriesLeft -= 1;
    if (gpu) gpu.dispose();
    gpu = undefined;
    ensureGpu();
  }

  function warmup(): void {
    if (disposed) return;
    if (gpu === undefined) ensureGpu();
    else maybeRetryGpu();
  }

  function flushLatestPreview(): void {
    if (disposed || !hasUnshownFiltered || !effect || !isPreviewVisible(canvas)) return;
    const filtered = gpu?.blitLastEffect() ?? null;
    if (!filtered) return;
    ctx.drawImage(filtered, 0, 0);
    hasUnshownFiltered = false;
    previewDirty = false;
  }

  const onVisibilityChange = (): void => flushLatestPreview();
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => flushLatestPreview())
    : null;
  resizeObserver?.observe(canvas);

  if (options.readout !== 'cpu' && options.idleWarmup !== false) {
    cancelIdle = scheduleIdle(() => {
      cancelIdle = null;
      warmup();
    });
  }

  function pictureReady(): boolean {
    if (source.kind === 'card') return false;
    const size = pictureSize(source.picture);
    return size.width > 0 && size.height > 0;
  }

  function compose2d(): FrameInfo {
    hasUnshownFiltered = false;
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const drawn = drawSource(ctx, source, ++seq);
    ctx.restore();
    return { seq, drawn };
  }

  function renderFrame(): FrameInfo {
    if (source.kind !== 'card' && pictureReady() && (options.readout !== 'cpu' || effect)) {
      const rendered = ensureGpu()?.renderEffect(source.picture, effect);
      if (rendered) {
        ctx.drawImage(rendered, 0, 0);
        previewDirty = false;
        hasUnshownFiltered = false;
        return { seq: ++seq, drawn: source.kind };
      }
      setEffectStatus('unavailable');
    }
    return compose2d();
  }

  return {
    canvas,
    get effectStatus() {
      return effectStatus;
    },
    onEffectStatus(listener) {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
    warmup,
    setSource(next) {
      source = next;
    },
    setEffect(next) {
      effect = next;
      previewDirty = next !== null;
      if (!next) hasUnshownFiltered = false;
      else maybeRetryGpu();
    },
    renderFrame,
    readFrame(out) {
      const pipeline = options.readout !== 'cpu' ? ensureGpu() : null;
      let info: FrameInfo | undefined;
      if (pipeline && !pipeline.isContextLost() && pipeline.hasNv12 && pipeline.hasEffect) {
        const picture = source.kind !== 'card' && pictureReady() ? source.picture : null;
        if (!picture) info = compose2d();
        const active = picture ? effect : null;
        const show = picture !== null && (!active || previewDirty || isPreviewVisible(canvas));
        const result = pipeline.convert(picture ?? canvas, out, active, show);
        if (result.ok) {
          if (result.previewCanvas) {
            ctx.drawImage(result.previewCanvas, 0, 0);
            previewDirty = false;
          }
          hasUnshownFiltered = result.effectApplied && !show;
          if (info) return { ...info, readout: 'gpu' };
          return { seq: ++seq, drawn: source.kind === 'card' ? source.card : source.kind, readout: 'gpu' };
        }
        if (!pipeline.isContextLost()) dropGpu();
      }
      info ??= options.readout === 'cpu' ? renderFrame() : compose2d();
      const image = ctx.getImageData(0, 0, FRAME.width, FRAME.height);
      rgbaToNv12(image.data, FRAME.width, FRAME.height, out);
      return { ...info, readout: 'cpu' };
    },
    dispose() {
      disposed = true;
      clearIdle();
      resizeObserver?.disconnect();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (gpu) gpu.dispose();
      gpu = null;
      statusListeners.clear();
    },
  };
}

function isPreviewVisible(canvas: HTMLCanvasElement): boolean {
  if (typeof document !== 'undefined' && document.hidden) return false;
  if (!canvas.isConnected) return true;
  return canvas.getClientRects().length > 0;
}

function scheduleIdle(task: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(() => task());
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(task, 0);
  return () => clearTimeout(id);
}

function drawSource(ctx: CanvasRenderingContext2D, source: Source, seq: number): FrameInfo['drawn'] {
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, FRAME.width, FRAME.height);
  if (source.kind === 'card') {
    drawCard(ctx, source.card, seq);
    return source.card;
  }
  const size = pictureSize(source.picture);
  if (size.width === 0 || size.height === 0) {
    // Camera or result not producing frames yet.
    drawCard(ctx, 'connecting', seq);
    return 'connecting';
  }
  // Portrait shows the centred 9:16 strip of a camera picture (the crop Xmax gets too); landscape fits it whole.
  const c = cropFor(ORIENTATION, size);
  const r = fitContain(c, FRAME);
  ctx.drawImage(source.picture, c.x, c.y, c.width, c.height, r.x, r.y, r.width, r.height);
  return source.kind;
}

function pictureSize(picture: Picture): Size {
  if (picture instanceof HTMLVideoElement) return { width: picture.videoWidth, height: picture.videoHeight };
  return { width: picture.width, height: picture.height };
}
