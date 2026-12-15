import { FRAME } from './layout';

// NV12: full-size Y plane, then one interleaved U,V pair per 2x2 block. The virtual camera publishes this format.
export const NV12_BYTES = (FRAME.width * FRAME.height * 3) / 2;

/**
 * RGBA (canvas order) to NV12, BT.709 limited range (Y 16-235, UV 16-240), the usual matrix for HD webcams.
 * Integer coefficients are the BT.709 ones scaled by 65536. They are exact for the primaries and at most 1 off on .5 ties.
 * Each UV row of coefficients sums to 0 so grey stays at 128.
 * Width and height must be even.
 */
function luma(r: number, g: number, b: number): number {
  return ((11966 * r + 40254 * g + 4064 * b + 32768) >> 16) + 16;
}

export function rgbaToNv12(rgba: Uint8ClampedArray, width: number, height: number, out: Uint8Array): void {
  const ySize = width * height;
  if (width % 2 !== 0 || height % 2 !== 0) throw new Error(`NV12 needs even sides, got ${width}x${height}`);
  if (rgba.length < ySize * 4 || out.length < (ySize * 3) / 2) throw new Error('NV12 buffer too small');
  const stride = width * 4;
  let uv = ySize;
  for (let row = 0; row < height; row += 2) {
    let p0 = row * stride;
    let p1 = p0 + stride;
    let y0 = row * width;
    let y1 = y0 + width;
    for (let col = 0; col < width; col += 2) {
      const r00 = rgba[p0]!, g00 = rgba[p0 + 1]!, b00 = rgba[p0 + 2]!;
      const r01 = rgba[p0 + 4]!, g01 = rgba[p0 + 5]!, b01 = rgba[p0 + 6]!;
      const r10 = rgba[p1]!, g10 = rgba[p1 + 1]!, b10 = rgba[p1 + 2]!;
      const r11 = rgba[p1 + 4]!, g11 = rgba[p1 + 5]!, b11 = rgba[p1 + 6]!;
      out[y0] = luma(r00, g00, b00);
      out[y0 + 1] = luma(r01, g01, b01);
      out[y1] = luma(r10, g10, b10);
      out[y1 + 1] = luma(r11, g11, b11);
      const r = r00 + r01 + r10 + r11;
      const g = g00 + g01 + g10 + g11;
      const b = b00 + b01 + b10 + b11;
      // r, g, b are sums of 4 pixels, so shift 2 more bits to average them.
      out[uv] = ((-6596 * r - 22188 * g + 28784 * b + 131072) >> 18) + 128;
      out[uv + 1] = ((28784 * r - 26145 * g - 2639 * b + 131072) >> 18) + 128;
      uv += 2;
      p0 += 8;
      p1 += 8;
      y0 += 2;
      y1 += 2;
    }
  }
}
