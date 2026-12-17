import { describe, expect, it } from 'vitest';
import { uploadSize } from './format';

// x2.1, as supportedVideoFormats('x2.1') reports it.
const X21 = [
  { width: 1920, height: 1080 },
  { width: 1080, height: 1920 },
  { width: 1408, height: 1408 },
  { width: 1152, height: 1536 },
  { width: 1536, height: 1152 },
];

describe('upload size', () => {
  it('a 720p laptop camera goes as it is', () => expect(uploadSize({ width: 1280, height: 720 }, X21)).toEqual({ width: 1280, height: 720 }));
  it('a 4K camera is scaled into 1920x1080', () => expect(uploadSize({ width: 3840, height: 2160 }, X21)).toEqual({ width: 1920, height: 1080 }));
  it('4:3 picks the 4:3 format', () => expect(uploadSize({ width: 2048, height: 1536 }, X21)).toEqual({ width: 1536, height: 1152 }));
  it('portrait picks portrait', () => expect(uploadSize({ width: 1080, height: 1920 }, X21)).toEqual({ width: 1080, height: 1920 }));
  it('odd sizes become even', () => expect(uploadSize({ width: 641, height: 361 }, X21)).toEqual({ width: 640, height: 360 }));
});
