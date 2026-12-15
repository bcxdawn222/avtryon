import { describe, expect, it } from 'vitest';
import { FRAME, fitContain } from './layout';

describe('fitContain', () => {
  it('keeps a 16:9 source full frame', () => {
    expect(fitContain({ width: 1920, height: 1080 }, FRAME)).toEqual({ x: 0, y: 0, width: 1280, height: 720 });
  });

  it('pillarboxes a 4:3 camera', () => {
    expect(fitContain({ width: 640, height: 480 }, FRAME)).toEqual({ x: 160, y: 0, width: 960, height: 720 });
  });

  it('letterboxes an ultra-wide source', () => {
    expect(fitContain({ width: 2560, height: 1080 }, FRAME)).toEqual({ x: 0, y: 90, width: 1280, height: 540 });
  });

  it('pillarboxes a portrait phone picture', () => {
    expect(fitContain({ width: 1080, height: 1920 }, FRAME)).toEqual({ x: 437, y: 0, width: 405, height: 720 });
  });

  it('returns an empty rect for a source with no size', () => {
    expect(fitContain({ width: 0, height: 0 }, FRAME)).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });
});
