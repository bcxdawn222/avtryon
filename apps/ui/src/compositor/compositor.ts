import { drawCard, type Card } from './cards';
import { ORIENTATION, cropFor } from '../orientation';
import { FRAME, fitContain, type Size } from './layout';
import { rgbaToNv12 } from './nv12';
import type { EffectUniforms } from '../beauty/beauty';

export { NV12_BYTES } from './nv12';
import { createGpuNv12, type GpuNv12, type GpuNv12Options } from './nv12-gpu';

// The only place pixels are changed (avtryon-code layering). 2D compositing handles cards, crop and camera draw; when
// beauty is on, a single WebGL2 context uploads the 2D canvas once, runs the beauty shader into an FBO, packs NV12
// directly from that FBO, and blits the same filtered RGBA result back to the preview canvas only when visible.
// While the preview is hidden with beauty on, 2D drawing goes to an offscreen stage canvas so the hidden preview keeps
// a filtered frame, and visibility/resize listeners blit the latest filtered FBO before the first paint after showing.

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
  // GPU-backed, so no willReadFrequently. Video draws stay on the GPU and the GPU readout copies the canvas texture.
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('2D canvas is not available');
  const ctx: CanvasRenderingContext2D = context;

  let stageCanvas: HTMLCanvasElement | null = null;
  let stageCtx: CanvasRenderingContext2D | null = null;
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

  function getStage(): { readonly canvas: HTMLCanvasElement; readonly ctx: CanvasRenderingContext2D } {
    if (stageCanvas && stageCtx) return { canvas: stageCanvas, ctx: stageCtx };
    const offscreen = document.createElement('canvas');
    offscreen.width = FRAME.width;
    offscreen.height = FRAME.height;
    const offCtx = offscreen.getContext('2d', { alpha: false });
    if (!offCtx) return { canvas, ctx };
    stageCanvas = offscreen;
    stageCtx = offCtx;
    return { canvas: offscreen, ctx: offCtx };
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

  function compose2d(targetCtx: CanvasRenderingContext2D): FrameInfo {
    seq += 1;
    targetCtx.save();
    const drawn = drawSource(targetCtx, source, seq);
    targetCtx.restore();
    return { seq, drawn };
  }

  function applyPreviewEffect(activeEffect: EffectUniforms): void {
    const pipeline = ensureGpu();
    if (!pipeline || pipeline.isContextLost()) {
      setEffectStatus('unavailable');
      return;
    }
    const filtered = pipeline.renderEffect(canvas, activeEffect);
    if (filtered) {
      ctx.drawImage(filtered, 0, 0);
      previewDirty = false;
      hasUnshownFiltered = false;
    } else if (pipeline.isContextLost()) {
      hasUnshownFiltered = false;
      setEffectStatus('unavailable');
    } else {
      hadNonLostFailure = true;
      setEffectStatus('unavailable');
    }
  }

  function renderFrame(): FrameInfo {
    const info = compose2d(ctx);
    if (effect && (info.drawn === 'camera' || info.drawn === 'result')) {
      applyPreviewEffect(effect);
    } else {
      hasUnshownFiltered = false;
    }
    return info;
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
      const wantEffect = willApplyEffect(source, effect);
      // A layout read; only the filtered path needs it (beauty off never uses visible).
      const visible = wantEffect ? isPreviewVisible(canvas) : true;
      const pipeline = options.readout !== 'cpu' ? ensureGpu() : null;
      const canFilterOnGpu = Boolean(wantEffect && pipeline && pipeline.hasNv12 && pipeline.hasEffect && !pipeline.isContextLost());
      // Keep the hidden preview canvas holding its last filtered frame by composing into an offscreen stage canvas.
      const useStage = canFilterOnGpu && !visible;
      const target = useStage ? getStage() : { canvas, ctx };
      const info = compose2d(target.ctx);
      const activeEffect = effect && (info.drawn === 'camera' || info.drawn === 'result') ? effect : null;

      if (options.readout !== 'cpu') {
        if (pipeline && pipeline.hasNv12 && !pipeline.isContextLost()) {
          const needPreview = activeEffect !== null && (visible || previewDirty);
          const result = pipeline.convert(target.canvas, out, activeEffect, needPreview);
          if (result.ok) {
            if (result.previewCanvas) {
              ctx.drawImage(result.previewCanvas, 0, 0);
              previewDirty = false;
              hasUnshownFiltered = false;
            } else if (result.effectApplied) {
              hasUnshownFiltered = true;
            } else {
              hasUnshownFiltered = false;
            }
            return { ...info, readout: 'gpu' };
          }
          if (pipeline.isContextLost()) {
            hasUnshownFiltered = false;
            setEffectStatus('unavailable');
          } else {
            dropGpu();
          }
        } else if (pipeline && !pipeline.isContextLost() && !pipeline.hasNv12) {
          dropGpu();
        } else if (pipeline?.isContextLost()) {
          hasUnshownFiltered = false;
          setEffectStatus('unavailable');
        }
      } else if (activeEffect) {
        applyPreviewEffect(activeEffect);
      }

      if (target.canvas !== canvas) ctx.drawImage(target.canvas, 0, 0);
      const image = target.ctx.getImageData(0, 0, FRAME.width, FRAME.height);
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
      if (stageCanvas) {
        stageCanvas.width = 0;
        stageCanvas.height = 0;
        stageCanvas = null;
        stageCtx = null;
      }
      statusListeners.clear();
    },
  };
}

function willApplyEffect(source: Source, currentEffect: EffectUniforms | null): boolean {
  if (!currentEffect || source.kind === 'card') return false;
  const size = pictureSize(source.picture);
  return size.width > 0 && size.height > 0;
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
