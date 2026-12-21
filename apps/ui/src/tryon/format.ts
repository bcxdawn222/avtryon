// What is sent to Xmax: the camera picture scaled into the supported format closest to its shape, never upscaled.
// Desktop targets the 30 fps camera cadence. Keep the mobile upload budget unchanged.

export type Size = { readonly width: number; readonly height: number };

export const UPLOAD_FPS = __API_BASE__ === '/avtryon/api' ? 24 : 30;
export const UPLOAD_KBPS = 3000;

// Keep the target cadence instead of rounding every interval up to a whole camera frame.
// Tolerate a little capture jitter; after a stall accept one current frame, never a burst.
export function createUploadPacer(fps: number) {
  const interval = 1000 / fps;
  let nextDue = -Infinity;
  return (now: number) => {
    if (now < nextDue - interval / 5) return false;
    nextDue = (now - nextDue >= interval ? now : nextDue) + interval;
    return true;
  };
}

const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);

export function uploadSize(source: Size, supported: readonly Size[]): Size {
  if (supported.length === 0) throw new Error('model has no video formats');
  const width = source.width || 1280;
  const height = source.height || 720;
  const aspect = width / height;
  const target = supported.reduce((best, f) =>
    Math.abs(Math.log(f.width / f.height / aspect)) < Math.abs(Math.log(best.width / best.height / aspect)) ? f : best);
  const scale = Math.min(1, target.width / width, target.height / height);
  return { width: even(width * scale), height: even(height * scale) };
}
