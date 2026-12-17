import { drawCard, type Card } from './cards';
import { ORIENTATION, cropFor } from '../orientation';
import { FRAME, fitContain, type Size } from './layout';
import { rgbaToNv12 } from './nv12';
import type { EffectUniforms } from '../beauty/beauty';
import { createEffectPass, type EffectPass } from './effect';

export { NV12_BYTES } from './nv12';
import { createGpuNv12, type GpuNv12 } from './nv12-gpu';

// The only place pixels are changed (avtryon-code layering). renderFrame draws the selected source, runs the optional
// beauty/filter pass, and readFrame draws and reads that same frame in one synchronous call.

export type Picture = HTMLVideoElement | HTMLCanvasElement | ImageBitmap;

export type Source =
  | { readonly kind: 'camera'; readonly picture: Picture }
  | { readonly kind: 'result'; readonly picture: Picture }
  | { readonly kind: 'card'; readonly card: Card };

export type FrameInfo = { readonly seq: number; readonly drawn: 'camera' | 'result' | Card };

/** gpu: WebGL2 converts the canvas to NV12 (fast); cpu: getImageData + rgbaToNv12 (fallback and reference). */
export type Readout = 'gpu' | 'cpu';

export type CompositorOptions = { readonly readout?: Readout };

export interface Compositor {
  /** Preview canvas; frames for other apps come only from readFrame. */
  readonly canvas: HTMLCanvasElement;
  setSource(source: Source): void;
  /** Null removes the effect; otherwise camera and result frames get this effect before readout. */
  setEffect(effect: EffectUniforms | null): void;
  /** Draw the next frame for the local preview. */
  renderFrame(): FrameInfo;
  /** Draw the next frame and read it out as NV12 into out (NV12_BYTES long). */
  readFrame(out: Uint8Array): FrameInfo & { readonly readout: Readout };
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
  let gpu: GpuNv12 | null = options.readout === 'cpu' ? null : createGpuNv12();
  let source: Source = { kind: 'card', card: 'connecting' };
  let seq = 0;
  let effect: EffectUniforms | null = null;
  let effectPass: EffectPass | null | undefined;

  function renderFrame(): FrameInfo {
    seq += 1;
    ctx.save();
    const drawn = drawSource(ctx, source, seq);
    ctx.restore();
    if (effect && (drawn === 'camera' || drawn === 'result')) {
      if (effectPass === undefined) effectPass = createEffectPass();
      const filtered = effectPass?.render(canvas, effect);
      if (filtered) ctx.drawImage(filtered, 0, 0);
      else effectPass = null;
    }
    return { seq, drawn };
  }

  return {
    canvas,
    setSource(next) {
      source = next;
    },
    setEffect(next) {
      effect = next;
    },
    renderFrame,
    readFrame(out) {
      const info = renderFrame();
      if (gpu) {
        if (gpu.convert(canvas, out)) return { ...info, readout: 'gpu' };
        // Lost context or a driver that changed the bytes: use the CPU readout from now on.
        gpu.dispose();
        gpu = null;
      }
      const image = ctx.getImageData(0, 0, FRAME.width, FRAME.height);
      rgbaToNv12(image.data, FRAME.width, FRAME.height, out);
      return { ...info, readout: 'cpu' };
    },
  };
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
