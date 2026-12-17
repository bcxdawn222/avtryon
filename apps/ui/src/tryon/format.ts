// What is sent to Xmax: the camera picture scaled into the supported format closest to its shape, never upscaled.
// Frame rate and bitrate as shanshang's try-on (24 fps, 3000 kbps), which is tuned on the same model.

export type Size = { readonly width: number; readonly height: number };

export const UPLOAD_FPS = 24;
export const UPLOAD_KBPS = 3000;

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
