import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_BEAUTY, FILTERS, toEffectUniforms, type BeautyParams, type BeautyState, type EffectUniforms } from './beauty';
import { applyFilterToImageData, BUILTIN_PRESETS, loadFilterThumbnails, renderFilterThumbnails, sameBeautyParams } from './presets';
import {
  BEAUTY_STORAGE_PREFIX,
  createBeautyStore,
  createCompareController,
  CUSTOM_PRESETS_KEY,
  FILTER_INTENSITIES_KEY,
  MAX_CUSTOM_PRESETS,
  readCustomPresets,
  readFilterIntensities,
  validatePresetName,
  type StorageLike,
} from './store';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe('beauty store: per-filter intensity memory', () => {
  it('uses avtryon.beauty. prefix for all persisted keys', () => {
    expect(FILTER_INTENSITIES_KEY.startsWith(BEAUTY_STORAGE_PREFIX)).toBe(true);
    expect(CUSTOM_PRESETS_KEY.startsWith(BEAUTY_STORAGE_PREFIX)).toBe(true);
  });

  it('remembers each filter intensity across switches and across store reloads', () => {
    const storage = createMemoryStorage();
    const store = createBeautyStore(storage);

    let state: BeautyState = { ...DEFAULT_BEAUTY, enabled: true, filter: 'natural', intensity: 55 };
    state = { ...state, intensity: 82 };
    store.setFilterIntensity(state.filter, state.intensity);

    state = store.selectFilter(state, 'film');
    expect(state.filter).toBe('film');
    expect(state.intensity).toBe(DEFAULT_BEAUTY.intensity);

    state = { ...state, intensity: 28 };
    state = store.selectFilter(state, 'cool');
    expect(state.filter).toBe('cool');
    expect(state.intensity).toBe(DEFAULT_BEAUTY.intensity);

    state = { ...state, intensity: 91 };
    state = store.selectFilter(state, 'natural');
    expect(state.filter).toBe('natural');
    expect(state.intensity).toBe(82);

    // Switching through 'none' must not lose the previous filter's intensity or store 'none'.
    state = store.selectFilter(state, 'none');
    expect(state.filter).toBe('none');
    state = store.selectFilter(state, 'film');
    expect(state.filter).toBe('film');
    expect(state.intensity).toBe(28);

    // Reloading from the same storage keeps all remembered intensities.
    const reloaded = createBeautyStore(storage);
    expect(reloaded.getFilterIntensity('natural')).toBe(82);
    expect(reloaded.getFilterIntensity('film')).toBe(28);
    expect(reloaded.getFilterIntensity('cool')).toBe(91);
    expect(reloaded.getIntensities()).toEqual({ natural: 82, film: 28, cool: 91 });
  });

  it('clamps and rounds intensities to 0..100', () => {
    const storage = createMemoryStorage();
    const store = createBeautyStore(storage);
    expect(store.setFilterIntensity('warm', 140)).toBe(100);
    expect(store.setFilterIntensity('cool', -15)).toBe(0);
    expect(store.setFilterIntensity('fresh', 44.6)).toBe(45);
    expect(store.setFilterIntensity('cyber', Number.NaN)).toBe(DEFAULT_BEAUTY.intensity);
    expect(store.getFilterIntensity('warm')).toBe(100);
    expect(store.getFilterIntensity('cool')).toBe(0);
    expect(store.getFilterIntensity('fresh')).toBe(45);
  });
});

describe('beauty store: built-in presets', () => {
  it('defines five distinct built-in presets with expected names and valid uniforms', () => {
    expect(BUILTIN_PRESETS.map((p) => p.name)).toEqual(['自然', '冷白', '奶油', '元气', '直播']);
    expect(new Set(BUILTIN_PRESETS.map((p) => p.id)).size).toBe(5);

    for (let i = 0; i < BUILTIN_PRESETS.length; i += 1) {
      const p = BUILTIN_PRESETS[i]!;
      const uniforms = toEffectUniforms({ enabled: true, ...p.params });
      expect(uniforms).not.toBeNull();
      for (let j = i + 1; j < BUILTIN_PRESETS.length; j += 1) {
        expect(sameBeautyParams(p.params, BUILTIN_PRESETS[j]!.params)).toBe(false);
      }
    }
  });

  it('applies a preset, updates remembered filter intensity, and detects active preset', () => {
    const storage = createMemoryStorage();
    const store = createBeautyStore(storage);
    const creamy = BUILTIN_PRESETS.find((p) => p.name === '奶油')!;

    const applied = store.applyPreset({ ...DEFAULT_BEAUTY, enabled: false }, creamy.params);
    expect(applied.enabled).toBe(true);
    expect(sameBeautyParams(applied, creamy.params)).toBe(true);
    expect(store.getFilterIntensity(creamy.params.filter)).toBe(creamy.params.intensity);
    expect(store.findMatchingPresetId(applied)).toBe(creamy.id);

    const tweaked: BeautyState = { ...applied, smoothing: applied.smoothing - 1 };
    expect(store.findMatchingPresetId(tweaked)).toBeNull();
  });
});

describe('beauty store: custom presets', () => {
  const sampleParams: BeautyParams = {
    smoothing: 48,
    whiten: 30,
    rosy: 18,
    clarity: 26,
    filter: 'film',
    intensity: 62,
  };

  it('validates preset names to 1..12 characters after trimming', () => {
    expect(validatePresetName('')).toMatchObject({ ok: false });
    expect(validatePresetName('   ')).toMatchObject({ ok: false });
    expect(validatePresetName('  夜间柔光  ')).toEqual({ ok: true, name: '夜间柔光' });
    expect(validatePresetName('一二三四五六七八九十甲乙')).toEqual({ ok: true, name: '一二三四五六七八九十甲乙' });
    expect(validatePresetName('一二三四五六七八九十甲乙丙')).toMatchObject({ ok: false });
  });

  it('saves, persists, enforces max 8 limit, and deletes custom presets', () => {
    const storage = createMemoryStorage();
    const store = createBeautyStore(storage);

    expect(store.saveCustomPreset('   ', sampleParams)).toMatchObject({ ok: false, reason: 'invalid_name' });
    expect(store.saveCustomPreset('超过十二个字的预设名称测试啦', sampleParams)).toMatchObject({
      ok: false,
      reason: 'invalid_name',
    });

    const ids: string[] = [];
    for (let i = 1; i <= MAX_CUSTOM_PRESETS; i += 1) {
      const res = store.saveCustomPreset(`预设${i}`, { ...sampleParams, smoothing: 10 * i });
      expect(res.ok).toBe(true);
      if (res.ok) ids.push(res.preset.id);
    }

    expect(store.listCustomPresets()).toHaveLength(MAX_CUSTOM_PRESETS);
    expect(store.saveCustomPreset('第九个', sampleParams)).toMatchObject({ ok: false, reason: 'limit_reached' });

    // Persists across reload.
    const reloaded = createBeautyStore(storage);
    expect(reloaded.listCustomPresets()).toHaveLength(MAX_CUSTOM_PRESETS);
    expect(reloaded.listCustomPresets()[0]?.name).toBe('预设1');

    // Deleting frees a slot and persists.
    expect(reloaded.deleteCustomPreset('non-existent')).toBe(false);
    expect(reloaded.deleteCustomPreset(ids[0]!)).toBe(true);
    expect(reloaded.listCustomPresets()).toHaveLength(MAX_CUSTOM_PRESETS - 1);

    const added = reloaded.saveCustomPreset('补位预设', sampleParams);
    expect(added.ok).toBe(true);
    expect(createBeautyStore(storage).listCustomPresets().map((p) => p.name)).toContain('补位预设');
  });

  it('normalizes out-of-range parameters when saving custom presets', () => {
    const storage = createMemoryStorage();
    const store = createBeautyStore(storage);
    const res = store.saveCustomPreset('边界测试', {
      smoothing: 200,
      whiten: -5,
      rosy: 12.6,
      clarity: Number.NaN,
      filter: 'film',
      intensity: 150,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.preset.params).toEqual({
        smoothing: 100,
        whiten: 0,
        rosy: 13,
        clarity: DEFAULT_BEAUTY.clarity,
        filter: 'film',
        intensity: 100,
      });
    }
  });
});

describe('beauty store: corrupt storage recovery', () => {
  it('recovers from invalid JSON and wrong root types', () => {
    expect(readFilterIntensities(createMemoryStorage({ [FILTER_INTENSITIES_KEY]: '{broken' }))).toEqual({});
    expect(readFilterIntensities(createMemoryStorage({ [FILTER_INTENSITIES_KEY]: '[1,2,3]' }))).toEqual({});
    expect(readFilterIntensities(createMemoryStorage({ [FILTER_INTENSITIES_KEY]: '"bad"' }))).toEqual({});

    expect(readCustomPresets(createMemoryStorage({ [CUSTOM_PRESETS_KEY]: '{broken' }))).toEqual([]);
    expect(readCustomPresets(createMemoryStorage({ [CUSTOM_PRESETS_KEY]: '{"id":"a"}' }))).toEqual([]);
    expect(readCustomPresets(createMemoryStorage({ [CUSTOM_PRESETS_KEY]: 'null' }))).toEqual([]);
  });

  it('salvages valid entries from partially corrupted data and caps custom presets at 8', () => {
    const storage = createMemoryStorage({
      [FILTER_INTENSITIES_KEY]: JSON.stringify({
        natural: 77.4,
        none: 50,
        unknown: 40,
        film: -20,
        cool: 180,
        warm: 'oops',
        fresh: null,
      }),
      [CUSTOM_PRESETS_KEY]: JSON.stringify([
        null,
        { id: '', name: '空id', params: {} },
        { id: 'p1', name: '  ', params: {} },
        { id: 'p2', name: '太长太长太长太长太长太长太长', params: {} },
        { id: 'p3', name: '无参数', params: 'bad' },
        { id: 'ok1', name: ' 可用一 ', params: { smoothing: 999, filter: 'invalid', intensity: -5 } },
        { id: 'ok1', name: '重复id', params: {} },
        ...Array.from({ length: 10 }, (_, idx) => ({
          id: `extra-${idx}`,
          name: `有效${idx}`,
          params: { smoothing: 30, whiten: 20, rosy: 10, clarity: 10, filter: 'natural', intensity: 50 },
        })),
      ]),
    });

    const intensities = readFilterIntensities(storage);
    expect(intensities).toEqual({ natural: 77, film: 0, cool: 100 });

    const presets = readCustomPresets(storage);
    expect(presets).toHaveLength(MAX_CUSTOM_PRESETS);
    expect(presets[0]).toEqual({
      id: 'ok1',
      name: '可用一',
      params: {
        smoothing: 100,
        whiten: DEFAULT_BEAUTY.whiten,
        rosy: DEFAULT_BEAUTY.rosy,
        clarity: DEFAULT_BEAUTY.clarity,
        filter: DEFAULT_BEAUTY.filter,
        intensity: 0,
      },
    });
  });

  it('does not crash when storage throws on read or write', () => {
    const throwing: StorageLike = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    const store = createBeautyStore(throwing);
    expect(store.getIntensities()).toEqual({});
    expect(store.listCustomPresets()).toEqual([]);
    expect(store.setFilterIntensity('film', 64)).toBe(64);
    expect(store.getFilterIntensity('film')).toBe(64);
    const saved = store.saveCustomPreset('离线预设', {
      smoothing: 40,
      whiten: 20,
      rosy: 10,
      clarity: 10,
      filter: 'natural',
      intensity: 55,
    });
    expect(saved.ok).toBe(true);
    expect(store.listCustomPresets()).toHaveLength(1);
  });
});

describe('compare original controller', () => {
  it('clears effect while held by pointer or keyboard and restores on release or blur', () => {
    const effect = toEffectUniforms({ ...DEFAULT_BEAUTY, enabled: true })!;
    const calls: (EffectUniforms | null)[] = [];
    const ctrl = createCompareController(
      (next) => calls.push(next),
      () => effect,
    );

    expect(ctrl.active).toBe(false);
    expect(ctrl.start('pointer')).toBe(true);
    expect(calls).toEqual([null]);

    // Holding keyboard while pointer is still held does not emit a duplicate null.
    expect(ctrl.start('keyboard')).toBe(true);
    expect(calls).toEqual([null]);

    // Releasing pointer while keyboard is still held keeps original preview active.
    expect(ctrl.end('pointer')).toBe(true);
    expect(calls).toEqual([null]);

    // Releasing keyboard restores the original effect.
    expect(ctrl.end('keyboard')).toBe(false);
    expect(calls).toEqual([null, effect]);

    // Window blur (cancelAll) always restores from any held source and is idempotent.
    ctrl.start('keyboard');
    expect(ctrl.cancelAll()).toBe(false);
    expect(ctrl.cancelAll()).toBe(false);
    expect(calls).toEqual([null, effect, null, effect]);
  });
});

describe('filter preview thumbnails', () => {
  it('renders distinct CPU reference previews for filters and caches loaded thumbnails', async () => {
    const base = new ImageData(new Uint8ClampedArray([220, 80, 90, 255, 180, 120, 90, 255]), 2, 1);
    const none = applyFilterToImageData(base, FILTERS.find((f) => f.id === 'none')!);
    expect([...none.data]).toEqual([...base.data]);

    const mono = applyFilterToImageData(base, FILTERS.find((f) => f.id === 'mono')!);
    expect(Math.abs(mono.data[0]! - mono.data[1]!)).toBeLessThanOrEqual(2);
    expect(Math.abs(mono.data[1]! - mono.data[2]!)).toBeLessThanOrEqual(2);

    const warm = applyFilterToImageData(base, FILTERS.find((f) => f.id === 'warm')!);
    const cool = applyFilterToImageData(base, FILTERS.find((f) => f.id === 'cool')!);
    expect(warm.data[0]! - warm.data[2]!).toBeGreaterThan(cool.data[0]! - cool.data[2]!);

    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = 64;
    srcCanvas.height = 64;
    const ctx = srcCanvas.getContext('2d')!;
    ctx.fillStyle = '#d89078';
    ctx.fillRect(0, 0, 64, 64);

    const rendered = renderFilterThumbnails(srcCanvas);
    for (const filter of FILTERS) {
      expect(rendered[filter.id]).toMatch(/^data:image\/png;base64,/);
    }

    const firstPromise = loadFilterThumbnails();
    const secondPromise = loadFilterThumbnails();
    expect(secondPromise).toBe(firstPromise);
    const loaded = await firstPromise;
    expect(Object.keys(loaded).sort()).toEqual(FILTERS.map((f) => f.id).sort());
    expect(loaded.mono).not.toBe(loaded.none);
  });

  it('uses spyable storage writes only when mutations occur', () => {
    const storage = createMemoryStorage();
    const setItem = vi.spyOn(storage, 'setItem');
    const store = createBeautyStore(storage);
    expect(setItem).not.toHaveBeenCalled();

    store.setFilterIntensity('natural', 60);
    expect(setItem).toHaveBeenCalledWith(FILTER_INTENSITIES_KEY, JSON.stringify({ natural: 60 }));
  });
});
