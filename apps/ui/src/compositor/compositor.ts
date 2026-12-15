import { drawCard, type Card } from './cards';
import { LABEL_RECT, LABEL_TEXT } from './label';
import { FRAME, UI_FONT, fitContain, type Size } from './layout';
import { rgbaToNv12 } from './nv12';

export { NV12_BYTES } from './nv12';
import { createGpuNv12, type GpuNv12 } from './nv12-gpu';

// The only place pixels are changed (avtryon-code layering). Every frame it produces carries the AI label:
// the label is copied in last inside renderFrame, and readFrame renders and reads in one synchronous call,
// so nothing can draw over the label between the two.
// The label is rendered once and copied with putImageData, which ignores transform, alpha, clip and compositing.
// Drawing text every frame is not stable: Chrome switches text antialiasing once an image is drawn on the canvas.
// readFrame also checks the label's Y bytes in every outgoing frame and throws rather than send a frame without them.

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
  /** 1280x720 preview canvas; frames for other apps come only from readFrame. */
  readonly canvas: HTMLCanvasElement;
  setSource(source: Source): void;
  /** Draw the next frame (source, then the label) for the local preview. */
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
  const label = renderLabel();
  const labelY = lumaOf(label);
  let gpu: GpuNv12 | null = options.readout === 'cpu' ? null : createGpuNv12();
  let source: Source = { kind: 'card', card: 'connecting' };
  let seq = 0;

  function renderFrame(): FrameInfo {
    seq += 1;
    ctx.save();
    const drawn = drawSource(ctx, source, seq);
    ctx.restore();
    ctx.putImageData(label, LABEL_RECT.x, LABEL_RECT.y);
    return { seq, drawn };
  }

  return {
    canvas,
    setSource(next) {
      source = next;
    },
    renderFrame,
    readFrame(out) {
      const info = renderFrame();
      if (gpu) {
        if (gpu.convert(canvas, out) && labelIntact(out, labelY)) return { ...info, readout: 'gpu' };
        // Lost context or a driver that changed the bytes: use the CPU readout from now on.
        gpu.dispose();
        gpu = null;
      }
      const image = ctx.getImageData(0, 0, FRAME.width, FRAME.height);
      rgbaToNv12(image.data, FRAME.width, FRAME.height, out);
      if (!labelIntact(out, labelY)) throw new Error('AI label bytes missing from the frame; frame withheld');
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
  const r = fitContain(size, FRAME);
  ctx.drawImage(source.picture, r.x, r.y, r.width, r.height);
  return source.kind;
}

function pictureSize(picture: Picture): Size {
  if (picture instanceof HTMLVideoElement) return { width: picture.videoWidth, height: picture.videoHeight };
  return { width: picture.width, height: picture.height };
}

function renderLabel(): ImageData {
  const { width, height } = LABEL_RECT;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas is not available');
  // Opaque box: whatever is underneath never shows through, so the label looks the same on every picture.
  ctx.fillStyle = '#16181d';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold 26px ${UI_FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(LABEL_TEXT, width / 2, height / 2 + 1, width - 16);
  return ctx.getImageData(0, 0, width, height);
}

/** Y plane of the label alone; LABEL_RECT starts on even coordinates, so these are its bytes in every frame. */
function lumaOf(image: ImageData): Uint8Array {
  const nv12 = new Uint8Array((image.width * image.height * 3) / 2);
  rgbaToNv12(image.data, image.width, image.height, nv12);
  return nv12.subarray(0, image.width * image.height);
}

function labelIntact(nv12: Uint8Array, expected: Uint8Array): boolean {
  const { x, y, width, height } = LABEL_RECT;
  for (let r = 0; r < height; r += 1) {
    const row = (y + r) * FRAME.width + x;
    for (let c = 0; c < width; c += 1) if (nv12[row + c] !== expected[r * width + c]) return false;
  }
  return true;
}
