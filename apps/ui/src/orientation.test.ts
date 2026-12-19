import { describe, expect, it } from 'vitest';
import { cropFor, frameFor, readOrientation } from './orientation';

describe('orientation', () => {
  it('is landscape unless portrait was saved; a broken storage is landscape', () => {
    expect(readOrientation({ getItem: () => null })).toBe('landscape');
    expect(readOrientation({ getItem: () => 'portrait' })).toBe('portrait');
    expect(readOrientation({ getItem: () => 'sideways' })).toBe('landscape');
    expect(readOrientation({ getItem: () => { throw new Error('denied'); } })).toBe('landscape');
    expect(readOrientation(undefined)).toBe('landscape');
    expect(readOrientation({ getItem: () => 'landscapeFhd' })).toBe('landscapeFhd');
    expect(readOrientation({ getItem: () => 'classic' })).toBe('classic');
    expect(readOrientation({ getItem: () => 'portraitFhd' })).toBe('portraitFhd');
  });

  it('both frames hold the same NV12 bytes, so the ring never changes size', () => {
    const l = frameFor('landscape');
    const p = frameFor('portrait');
    expect(l).toEqual({ width: 1280, height: 720 });
    expect(p).toEqual({ width: 720, height: 1280 });
    expect(l.width * l.height).toBe(p.width * p.height);
  });

  it('offers 1080p and 4:3 frames supported by the vcam ring', () => {
    expect(frameFor('landscapeFhd')).toEqual({ width: 1920, height: 1080 });
    expect(frameFor('portraitFhd')).toEqual({ width: 1080, height: 1920 });
    expect(frameFor('classic')).toEqual({ width: 1536, height: 1152 });
  });

  it('portrait takes the centred 9:16 strip on even pixels; landscape takes everything', () => {
    expect(cropFor('landscape', { width: 1280, height: 720 })).toEqual({ x: 0, y: 0, width: 1280, height: 720 });
    expect(cropFor('portrait', { width: 1280, height: 720 })).toEqual({ x: 438, y: 0, width: 404, height: 720 });
    expect(cropFor('portrait', { width: 1920, height: 1080 })).toEqual({ x: 656, y: 0, width: 606, height: 1080 });
    expect(cropFor('portrait', { width: 1080, height: 1920 })).toEqual({ x: 0, y: 0, width: 1080, height: 1920 });
    expect(cropFor('portrait', { width: 0, height: 0 })).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(cropFor('landscapeFhd', { width: 1920, height: 1080 })).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
    expect(cropFor('classic', { width: 1280, height: 720 })).toEqual({ x: 160, y: 0, width: 960, height: 720 });
    expect(cropFor('portraitFhd', { width: 1920, height: 1080 })).toEqual({ x: 656, y: 0, width: 606, height: 1080 });
  });
});
