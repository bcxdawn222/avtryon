import { describe, expect, it } from 'vitest';
import { BEAUTY_KEY, DEFAULT_BEAUTY, FILTERS, normalizeBeauty, readBeauty, toEffectUniforms } from './beauty';

describe('beauty settings', () => {
  it('has a unique named filter for every id', () => {
    expect(new Set(FILTERS.map((f) => f.id)).size).toBe(FILTERS.length);
    expect(new Set(FILTERS.map((f) => f.name)).size).toBe(FILTERS.length);
    expect(FILTERS[0]).toMatchObject({ id: 'none', contrast: 1, saturation: 1 });
  });

  it('normalizes missing, invalid and out-of-range values', () => {
    expect(normalizeBeauty(null)).toEqual(DEFAULT_BEAUTY);
    const state = normalizeBeauty({
      enabled: true,
      smoothing: 500,
      whiten: -20,
      rosy: 'x',
      clarity: 33.6,
      filter: 'not-a-filter',
      intensity: NaN,
    });
    expect(state).toMatchObject({
      enabled: true,
      smoothing: 100,
      whiten: 0,
      rosy: DEFAULT_BEAUTY.rosy,
      clarity: 34,
      filter: DEFAULT_BEAUTY.filter,
      intensity: DEFAULT_BEAUTY.intensity,
    });
  });

  it('reads saved settings and ignores broken storage', () => {
    const saved = { ...DEFAULT_BEAUTY, enabled: true, filter: 'film', intensity: 70 };
    const storage = { getItem: (key: string) => (key === BEAUTY_KEY ? JSON.stringify(saved) : null) };
    expect(readBeauty(storage)).toEqual(saved);
    expect(readBeauty({ getItem: () => '{broken' })).toEqual(DEFAULT_BEAUTY);
  });

  it('produces no effect when disabled or everything is zero', () => {
    expect(toEffectUniforms(DEFAULT_BEAUTY)).toBeNull();
    expect(toEffectUniforms({ ...DEFAULT_BEAUTY, enabled: true, smoothing: 0, whiten: 0, rosy: 0, clarity: 0, filter: 'none' })).toBeNull();
  });

  it('scales the chosen filter by intensity', () => {
    const half = toEffectUniforms({
      ...DEFAULT_BEAUTY,
      enabled: true,
      smoothing: 0,
      whiten: 0,
      rosy: 0,
      clarity: 0,
      filter: 'mono',
      intensity: 50,
    });
    expect(half!.saturation).toBeCloseTo(0.5);
    expect(half!.contrast).toBeCloseTo(1.07);
    expect(half!.vignette).toBeCloseTo(0.08);
  });

  it('keeps beauty effects when the filter is none', () => {
    const effect = toEffectUniforms({ ...DEFAULT_BEAUTY, enabled: true, filter: 'none', smoothing: 50 });
    expect(effect).not.toBeNull();
    expect(effect!.smoothing).toBeGreaterThan(0);
    expect(effect!.saturation).toBe(1);
  });
});
