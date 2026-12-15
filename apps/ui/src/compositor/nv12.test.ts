import { describe, expect, it } from 'vitest';
import { rgbaToNv12 } from './nv12';

function solid(r: number, g: number, b: number, width = 4, height = 2): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([r, g, b, 255], i);
  return data;
}

function convert(rgba: Uint8ClampedArray, width = 4, height = 2): { y: number[]; uv: number[] } {
  const out = new Uint8Array((width * height * 3) / 2);
  rgbaToNv12(rgba, width, height, out);
  return { y: [...out.subarray(0, width * height)], uv: [...out.subarray(width * height)] };
}

describe('rgbaToNv12 (BT.709 limited range)', () => {
  it.each([
    ['black', [0, 0, 0], 16, 128, 128],
    ['white', [255, 255, 255], 235, 128, 128],
    ['grey', [128, 128, 128], 126, 128, 128],
    ['red', [255, 0, 0], 63, 102, 240],
    ['green', [0, 255, 0], 173, 42, 26],
    ['blue', [0, 0, 255], 32, 240, 118],
  ] as const)('%s', (_name, [r, g, b], y, u, v) => {
    const { y: ys, uv } = convert(solid(r, g, b));
    expect(new Set(ys)).toEqual(new Set([y]));
    expect(uv).toEqual([u, v, u, v]);
  });

  it('averages chroma over each 2x2 block and keeps luma per pixel', () => {
    // Left 2x2 block black, right 2x2 block white.
    const rgba = solid(0, 0, 0);
    for (const px of [2, 3, 6, 7]) rgba.set([255, 255, 255, 255], px * 4);
    const { y, uv } = convert(rgba);
    expect(y).toEqual([16, 16, 235, 235, 16, 16, 235, 235]);
    expect(uv).toEqual([128, 128, 128, 128]);
  });

  it('rejects odd sides', () => {
    expect(() => rgbaToNv12(solid(0, 0, 0, 3, 2), 3, 2, new Uint8Array(9))).toThrow(/even/);
  });
});
