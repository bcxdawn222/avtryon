import { reactive, watch } from 'vue';

// Live beauty and color filters. They are applied by the output compositor, so the camera feed sent to Xmax stays
// untouched while the preview and avtryon Camera receive the processed picture.

export type FilterId = 'none' | 'natural' | 'fresh' | 'warm' | 'cool' | 'film' | 'mono' | 'cyber';

export type FilterPreset = {
  readonly id: FilterId;
  readonly name: string;
  readonly brightness: number;
  readonly contrast: number;
  readonly saturation: number;
  readonly temperature: number;
  readonly tint: number;
  readonly vignette: number;
  readonly fade: number;
  readonly grain: number;
};

export const FILTERS: readonly FilterPreset[] = [
  { id: 'none', name: '原图', brightness: 0, contrast: 1, saturation: 1, temperature: 0, tint: 0, vignette: 0, fade: 0, grain: 0 },
  { id: 'natural', name: '自然', brightness: 0.02, contrast: 1.03, saturation: 1.08, temperature: 0.05, tint: 0, vignette: 0.08, fade: 0.02, grain: 0.02 },
  { id: 'fresh', name: '清新', brightness: 0.04, contrast: 1.02, saturation: 1.14, temperature: -0.06, tint: -0.03, vignette: 0.03, fade: 0.03, grain: 0 },
  { id: 'warm', name: '暖阳', brightness: 0.03, contrast: 1.05, saturation: 1.1, temperature: 0.2, tint: 0.02, vignette: 0.1, fade: 0.02, grain: 0.02 },
  { id: 'cool', name: '冷调', brightness: 0, contrast: 1.08, saturation: 1.02, temperature: -0.18, tint: 0.06, vignette: 0.12, fade: 0.02, grain: 0 },
  { id: 'film', name: '胶片', brightness: -0.02, contrast: 1.12, saturation: 0.86, temperature: 0.08, tint: 0.02, vignette: 0.22, fade: 0.1, grain: 0.08 },
  { id: 'mono', name: '黑白', brightness: 0, contrast: 1.14, saturation: 0, temperature: 0, tint: 0, vignette: 0.16, fade: 0.03, grain: 0.05 },
  { id: 'cyber', name: '赛博', brightness: 0.01, contrast: 1.18, saturation: 1.28, temperature: -0.12, tint: -0.08, vignette: 0.18, fade: 0, grain: 0.03 },
];

export type BeautyState = {
  enabled: boolean;
  smoothing: number;
  whiten: number;
  rosy: number;
  clarity: number;
  filter: FilterId;
  intensity: number;
};

export type BeautyParams = Omit<BeautyState, 'enabled'>;

export type EffectUniforms = {
  readonly smoothing: number;
  readonly whiten: number;
  readonly rosy: number;
  readonly clarity: number;
  readonly brightness: number;
  readonly contrast: number;
  readonly saturation: number;
  readonly temperature: number;
  readonly tint: number;
  readonly vignette: number;
  readonly fade: number;
  readonly grain: number;
};

export const BEAUTY_KEY = 'avtryon.beauty';

export const DEFAULT_BEAUTY: BeautyState = {
  enabled: false,
  smoothing: 35,
  whiten: 20,
  rosy: 12,
  clarity: 15,
  filter: 'natural',
  intensity: 55,
};

const SLIDERS = ['smoothing', 'whiten', 'rosy', 'clarity', 'intensity'] as const;

function clampScore(value: unknown, fallback: number): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(100, Math.max(0, Math.round(number)));
}

/** Reads any stored value back into a complete, valid state. */
export function normalizeBeauty(value: unknown): BeautyState {
  const input = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
  const filter = FILTERS.some((f) => f.id === input.filter) ? input.filter as FilterId : DEFAULT_BEAUTY.filter;
  const state: BeautyState = {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : DEFAULT_BEAUTY.enabled,
    smoothing: clampScore(input.smoothing, DEFAULT_BEAUTY.smoothing),
    whiten: clampScore(input.whiten, DEFAULT_BEAUTY.whiten),
    rosy: clampScore(input.rosy, DEFAULT_BEAUTY.rosy),
    clarity: clampScore(input.clarity, DEFAULT_BEAUTY.clarity),
    filter,
    intensity: clampScore(input.intensity, DEFAULT_BEAUTY.intensity),
  };
  for (const key of SLIDERS) state[key] = clampScore(state[key], DEFAULT_BEAUTY[key]);
  return state;
}

export function readBeauty(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): BeautyState {
  try {
    const text = storage?.getItem(BEAUTY_KEY);
    return normalizeBeauty(text ? JSON.parse(text) : null);
  } catch {
    return { ...DEFAULT_BEAUTY };
  }
}

export function writeBeauty(state: BeautyState, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(BEAUTY_KEY, JSON.stringify(state));
  } catch {
    // Storage can be unavailable in private mode; the current settings still apply.
  }
}

/** Null means the compositor can skip the effect pass entirely. */
export function toEffectUniforms(state: BeautyState): EffectUniforms | null {
  if (!state.enabled) return null;
  const preset = FILTERS.find((f) => f.id === state.filter) ?? FILTERS[0]!;
  const strength = preset.id === 'none' ? 0 : clampScore(state.intensity, DEFAULT_BEAUTY.intensity) / 100;
  const beauty = {
    smoothing: (clampScore(state.smoothing, 0) / 100) * 0.8,
    whiten: clampScore(state.whiten, 0) / 100,
    rosy: clampScore(state.rosy, 0) / 100,
    clarity: (clampScore(state.clarity, 0) / 100) * 0.8,
  };
  if (beauty.smoothing === 0 && beauty.whiten === 0 && beauty.rosy === 0 && beauty.clarity === 0 && strength === 0) return null;
  return {
    ...beauty,
    brightness: preset.brightness * strength,
    contrast: 1 + (preset.contrast - 1) * strength,
    saturation: 1 + (preset.saturation - 1) * strength,
    temperature: preset.temperature * strength,
    tint: preset.tint * strength,
    vignette: preset.vignette * strength,
    fade: preset.fade * strength,
    grain: preset.grain * strength,
  };
}

export const beauty = reactive<BeautyState>(readBeauty());

watch(beauty, (value) => writeBeauty(value), { deep: true });

export function resetBeauty(): void {
  Object.assign(beauty, DEFAULT_BEAUTY);
}

export function quickBeauty(): void {
  Object.assign(beauty, {
    enabled: true,
    smoothing: 45,
    whiten: 25,
    rosy: 15,
    clarity: 12,
    filter: 'natural',
    intensity: 55,
  } satisfies BeautyState);
}
