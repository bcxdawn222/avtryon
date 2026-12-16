import { describe, expect, it } from 'vitest';
import { createFreshness } from './freshness';

describe('freshness', () => {
  it('waits for the first frame, goes stale after 1 s, needs 3 frames to recover', () => {
    const f = createFreshness();
    expect(f.check(5000)).toBe('waiting');
    expect(f.frame(0)).toBe('fresh');
    expect(f.check(1000)).toBe('fresh');
    expect(f.check(1001)).toBe('stale');
    expect(f.frame(1100)).toBe('stale');
    expect(f.frame(1140)).toBe('stale');
    expect(f.frame(1180)).toBe('fresh');
    expect(f.check(2000)).toBe('fresh');
  });
});
