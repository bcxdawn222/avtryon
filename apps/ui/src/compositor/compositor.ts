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

/** Optional on-air layers. They are drawn only on try-on result frames, after the beauty effect. */
export type OverlayConfig = {
  readonly aiLabel?: {
    readonly text: string;
    readonly centerX: number;
    readonly centerY: number;
    readonly fontRatio: number;
    readonly color: string;
  } | null;
  readonly pip?: {
    readonly picture: Picture;
    readonly centerX: number;
    readonly centerY: number;
  } | null;
};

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
  /** Set or clear the on-air AI label and original-camera picture-in-picture. */
  setOverlay(overlay: OverlayConfig | null): void;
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
  let overlay: OverlayConfig | null = null;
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
    drawOverlays(ctx);
    ctx.restore();
    return { seq, drawn };
  }

  function renderFrame(): FrameInfo {
    if (source.kind !== 'card' && pictureReady() && (options.readout !== 'cpu' || effect)) {
      const rendered = ensureGpu()?.renderEffect(source.picture, effect);
      if (rendered) {
        ctx.drawImage(rendered, 0, 0);
        drawOverlays(ctx);
        previewDirty = false;
        hasUnshownFiltered = false;
        return { seq: ++seq, drawn: source.kind };
      }
      setEffectStatus('unavailable');
    }
    return compose2d();
  }

  function hasOverlay(): boolean {
    return source.kind === 'result' && pictureReady() && Boolean(overlay?.aiLabel || overlay?.pip);
  }

  function drawOverlays(target: CanvasRenderingContext2D): void {
    if (source.kind !== 'result' || !pictureReady() || !overlay) return;
    if (overlay.pip) drawPip(target, overlay.pip.picture, overlay.pip.centerX, overlay.pip.centerY);
    if (overlay.aiLabel) drawAiLabel(target, overlay.aiLabel);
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
    setOverlay(next) {
      overlay = next;
      if (next?.aiLabel || next?.pip) previewDirty = true;
    },
    renderFrame,
    readFrame(out) {
      if (hasOverlay()) {
        // Overlays live in the 2D canvas. Render the filtered picture and the layers there, then encode that canvas
        // (GPU upload when available, CPU readout otherwise), so the preview and virtual camera see the same pixels.
        const info = renderFrame();
        const pipe = options.readout !== 'cpu' ? ensureGpu() : null;
        if (pipe && !pipe.isContextLost() && pipe.hasNv12) {
          const result = pipe.convert(canvas, out, null, false);
          if (result.ok) return { ...info, readout: 'gpu' };
          if (!pipe.isContextLost()) dropGpu();
        }
        const image = ctx.getImageData(0, 0, FRAME.width, FRAME.height);
        rgbaToNv12(image.data, FRAME.width, FRAME.height, out);
        return { ...info, readout: 'cpu' };
      }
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
      overlay = null;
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

function clamp(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawPip(ctx: CanvasRenderingContext2D, picture: Picture, centerX: number, centerY: number): void {
  const size = pictureSize(picture);
  if (size.width <= 0 || size.height <= 0) return;
  const maxW = FRAME.width * 0.28;
  const maxH = FRAME.height * 0.28;
  const scale = Math.min(maxW / size.width, maxH / size.height);
  const width = Math.max(1, Math.round(size.width * scale));
  const height = Math.max(1, Math.round(size.height * scale));
  const margin = Math.max(8, Math.round(FRAME.width * 0.012));
  const cx = clamp(centerX * FRAME.width, margin + width / 2, FRAME.width - margin - width / 2);
  const cy = clamp(centerY * FRAME.height, margin + height / 2, FRAME.height - margin - height / 2);
  const x = Math.round(cx - width / 2);
  const y = Math.round(cy - height / 2);
  const radius = Math.max(6, Math.round(Math.min(width, height) * 0.08));
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = Math.max(8, FRAME.width * 0.01);
  ctx.shadowOffsetY = 3;
  roundedRect(ctx, x, y, width, height, radius);
  ctx.fillStyle = '#000000';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.save();
  roundedRect(ctx, x, y, width, height, radius);
  ctx.clip();
  ctx.drawImage(picture, x, y, width, height);
  ctx.restore();
  roundedRect(ctx, x + 0.75, y + 0.75, width - 1.5, height - 1.5, radius);
  ctx.strokeStyle = 'rgba(255,255,255,0.88)';
  ctx.lineWidth = Math.max(1.5, FRAME.width * 0.0018);
  ctx.stroke();
  const fontSize = Math.max(11, Math.round(FRAME.width * 0.012));
  ctx.font = `600 ${fontSize}px "Microsoft YaHei", "PingFang SC", sans-serif`;
  const text = '原相机';
  const textW = ctx.measureText(text).width;
  const pillX = x + Math.max(4, Math.round(fontSize * 0.45));
  const pillY = y + Math.max(4, Math.round(fontSize * 0.45));
  const pillW = textW + fontSize;
  const pillH = fontSize + Math.round(fontSize * 0.55);
  roundedRect(ctx, pillX, pillY, pillW, pillH, pillH / 2);
  ctx.fillStyle = 'rgba(0,0,0,0.65)';
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, pillX + fontSize / 2, pillY + pillH / 2 + 0.5);
  ctx.restore();
}

function drawAiLabel(
  ctx: CanvasRenderingContext2D,
  label: { readonly text: string; readonly centerX: number; readonly centerY: number; readonly fontRatio: number; readonly color: string },
): void {
  const text = label.text.trim();
  if (!text) return;
  const ratio = clamp(label.fontRatio, 0.02, 0.085);
  const fontSize = Math.max(12, Math.round(FRAME.width * ratio));
  const paddingX = Math.round(fontSize * 0.55);
  const paddingY = Math.round(fontSize * 0.28);
  ctx.save();
  ctx.font = `600 ${fontSize}px "Microsoft YaHei", "PingFang SC", sans-serif`;
  const textW = Math.ceil(ctx.measureText(text).width);
  const boxW = textW + paddingX * 2;
  const boxH = fontSize + paddingY * 2;
  const margin = Math.max(6, Math.round(FRAME.width * 0.012));
  const cx = clamp(label.centerX * FRAME.width, margin + boxW / 2, FRAME.width - margin - boxW / 2);
  const cy = clamp(label.centerY * FRAME.height, margin + boxH / 2, FRAME.height - margin - boxH / 2);
  const x = Math.round(cx - boxW / 2);
  const y = Math.round(cy - boxH / 2);
  roundedRect(ctx, x, y, boxW, boxH, Math.max(4, Math.round(fontSize * 0.35)));
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fill();
  ctx.fillStyle = /^#[0-9a-fA-F]{6}$/.test(label.color) ? label.color : '#F5F5F7';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + paddingX, y + paddingY + fontSize * 0.52);
  ctx.restore();
}
