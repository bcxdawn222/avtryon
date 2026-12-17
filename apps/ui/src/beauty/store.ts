import {
  DEFAULT_BEAUTY,
  FILTERS,
  normalizeBeauty,
  type BeautyParams,
  type BeautyState,
  type EffectUniforms,
  type FilterId,
} from './beauty';
import { BUILTIN_PRESETS, sameBeautyParams, type CustomPreset } from './presets';

export type CompareSource = 'pointer' | 'keyboard';

export interface CompareController {
  readonly active: boolean;
  start(source: CompareSource): boolean;
  end(source: CompareSource): boolean;
  cancelAll(): boolean;
}

/** Coordinates temporary original-image comparison across pointer hold, Space hold, and blur/unmount recovery. */
export function createCompareController(
  setEffect: (effect: EffectUniforms | null) => void,
  getCurrentEffect: () => EffectUniforms | null,
): CompareController {
  const held = new Set<CompareSource>();
  let applied = false;

  function sync(): boolean {
    const next = held.size > 0;
    if (next && !applied) {
      applied = true;
      setEffect(null);
    } else if (!next && applied) {
      applied = false;
      setEffect(getCurrentEffect());
    }
    return applied;
  }

  return {
    get active() {
      return applied;
    },
    start(source) {
      held.add(source);
      return sync();
    },
    end(source) {
      if (!held.delete(source)) return applied;
      return sync();
    },
    cancelAll() {
      if (held.size === 0 && !applied) return false;
      held.clear();
      return sync();
    },
  };
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export const BEAUTY_STORAGE_PREFIX = 'avtryon.beauty.';
export const FILTER_INTENSITIES_KEY = `${BEAUTY_STORAGE_PREFIX}intensities`;
export const CUSTOM_PRESETS_KEY = `${BEAUTY_STORAGE_PREFIX}presets`;

export const MAX_CUSTOM_PRESETS = 8;
export const MIN_PRESET_NAME_LENGTH = 1;
export const MAX_PRESET_NAME_LENGTH = 12;

export type FilterIntensityMap = Partial<Record<Exclude<FilterId, 'none'>, number>>;

export type PresetNameValidation =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly message: string };

export type SavePresetResult =
  | { readonly ok: true; readonly preset: CustomPreset }
  | { readonly ok: false; readonly reason: 'invalid_name' | 'limit_reached'; readonly message: string };

export interface BeautyStore {
  getFilterIntensity(filter: FilterId): number;
  setFilterIntensity(filter: FilterId, intensity: number): number;
  getIntensities(): FilterIntensityMap;
  selectFilter(state: BeautyState, nextFilter: FilterId): BeautyState;
  applyPreset(state: BeautyState, params: BeautyParams): BeautyState;
  listCustomPresets(): CustomPreset[];
  saveCustomPreset(name: string, params: BeautyParams): SavePresetResult;
  deleteCustomPreset(id: string): boolean;
  findMatchingPresetId(state: BeautyState): string | null;
}

const VALID_FILTERS = new Set<string>(FILTERS.map((f) => f.id));

function clampScore(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)));
}

function toBeautyParams(value: unknown): BeautyParams {
  const normalized = normalizeBeauty(value);
  return {
    smoothing: normalized.smoothing,
    whiten: normalized.whiten,
    rosy: normalized.rosy,
    clarity: normalized.clarity,
    filter: normalized.filter,
    intensity: normalized.intensity,
  };
}

export function validatePresetName(raw: string): PresetNameValidation {
  const trimmed = raw.trim();
  const length = [...trimmed].length;
  if (length < MIN_PRESET_NAME_LENGTH || length > MAX_PRESET_NAME_LENGTH) {
    return { ok: false, message: `预设名称需为 ${MIN_PRESET_NAME_LENGTH}～${MAX_PRESET_NAME_LENGTH} 个字` };
  }
  return { ok: true, name: trimmed };
}

export function readFilterIntensities(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): FilterIntensityMap {
  try {
    const text = storage?.getItem(FILTER_INTENSITIES_KEY);
    if (!text) return {};
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: FilterIntensityMap = {};
    for (const [key, raw] of Object.entries(parsed as Record<string, unknown>)) {
      if (key === 'none' || !VALID_FILTERS.has(key)) continue;
      if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
      out[key as Exclude<FilterId, 'none'>] = clampScore(raw);
    }
    return out;
  } catch {
    return {};
  }
}

export function writeFilterIntensities(
  intensities: FilterIntensityMap,
  storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(FILTER_INTENSITIES_KEY, JSON.stringify(intensities));
  } catch {
    // Storage may be unavailable or full; in-memory state still works.
  }
}

export function readCustomPresets(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): CustomPreset[] {
  try {
    const text = storage?.getItem(CUSTOM_PRESETS_KEY);
    if (!text) return [];
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return [];
    const out: CustomPreset[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (out.length >= MAX_CUSTOM_PRESETS) break;
      if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
      const record = item as Record<string, unknown>;
      if (typeof record.id !== 'string' || !record.id.trim() || seen.has(record.id)) continue;
      if (typeof record.name !== 'string') continue;
      const checkedName = validatePresetName(record.name);
      if (!checkedName.ok) continue;
      if (typeof record.params !== 'object' || record.params === null || Array.isArray(record.params)) continue;
      seen.add(record.id);
      out.push({
        id: record.id,
        name: checkedName.name,
        params: toBeautyParams(record.params),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function writeCustomPresets(
  presets: readonly CustomPreset[],
  storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(CUSTOM_PRESETS_KEY, JSON.stringify(presets));
  } catch {
    // Storage may be unavailable or full; in-memory state still works.
  }
}

export function createBeautyStore(storage: StorageLike | undefined = globalThis.localStorage): BeautyStore {
  const intensities: FilterIntensityMap = readFilterIntensities(storage);
  const customPresets: CustomPreset[] = readCustomPresets(storage);
  let idCounter = 1;

  function nextPresetId(): string {
    let candidate = `custom-${Date.now()}-${idCounter++}`;
    while (customPresets.some((p) => p.id === candidate)) {
      candidate = `custom-${Date.now()}-${idCounter++}`;
    }
    return candidate;
  }

  function getFilterIntensity(filter: FilterId): number {
    if (filter === 'none') return 0;
    return intensities[filter] ?? DEFAULT_BEAUTY.intensity;
  }

  function setFilterIntensity(filter: FilterId, intensity: number): number {
    const safe = Number.isFinite(intensity) ? clampScore(intensity) : DEFAULT_BEAUTY.intensity;
    if (filter === 'none') return safe;
    intensities[filter] = safe;
    writeFilterIntensities(intensities, storage);
    return safe;
  }

  function selectFilter(state: BeautyState, nextFilter: FilterId): BeautyState {
    if (state.filter !== 'none') {
      setFilterIntensity(state.filter, state.intensity);
    }
    const target: FilterId = VALID_FILTERS.has(nextFilter) ? nextFilter : DEFAULT_BEAUTY.filter;
    const nextIntensity = target === 'none' ? state.intensity : getFilterIntensity(target);
    return { ...state, filter: target, intensity: nextIntensity };
  }

  function applyPreset(state: BeautyState, params: BeautyParams): BeautyState {
    const clean = toBeautyParams(params);
    if (clean.filter !== 'none') {
      setFilterIntensity(clean.filter, clean.intensity);
    }
    return { ...state, ...clean, enabled: true };
  }

  function listCustomPresets(): CustomPreset[] {
    return customPresets.map((p) => ({ id: p.id, name: p.name, params: { ...p.params } }));
  }

  function saveCustomPreset(name: string, params: BeautyParams): SavePresetResult {
    const checked = validatePresetName(name);
    if (!checked.ok) {
      return { ok: false, reason: 'invalid_name', message: checked.message };
    }
    if (customPresets.length >= MAX_CUSTOM_PRESETS) {
      return { ok: false, reason: 'limit_reached', message: `最多保存 ${MAX_CUSTOM_PRESETS} 个自定义预设` };
    }
    const preset: CustomPreset = {
      id: nextPresetId(),
      name: checked.name,
      params: toBeautyParams(params),
    };
    customPresets.push(preset);
    writeCustomPresets(customPresets, storage);
    return { ok: true, preset: { id: preset.id, name: preset.name, params: { ...preset.params } } };
  }

  function deleteCustomPreset(id: string): boolean {
    const index = customPresets.findIndex((p) => p.id === id);
    if (index === -1) return false;
    customPresets.splice(index, 1);
    writeCustomPresets(customPresets, storage);
    return true;
  }

  function findMatchingPresetId(state: BeautyState): string | null {
    const current: BeautyParams = {
      smoothing: state.smoothing,
      whiten: state.whiten,
      rosy: state.rosy,
      clarity: state.clarity,
      filter: state.filter,
      intensity: state.intensity,
    };
    for (const preset of BUILTIN_PRESETS) {
      if (sameBeautyParams(preset.params, current)) return preset.id;
    }
    for (const preset of customPresets) {
      if (sameBeautyParams(preset.params, current)) return preset.id;
    }
    return null;
  }

  return {
    getFilterIntensity,
    setFilterIntensity,
    getIntensities: () => ({ ...intensities }),
    selectFilter,
    applyPreset,
    listCustomPresets,
    saveCustomPreset,
    deleteCustomPreset,
    findMatchingPresetId,
  };
}

export const beautyStore = createBeautyStore();
