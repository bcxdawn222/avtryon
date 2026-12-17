import previewAssetUrl from '../assets/filter-preview.png';
import { FILTERS, type BeautyParams, type FilterId, type FilterPreset } from './beauty';

export type BuiltinPreset = {
  readonly id: string;
  readonly name: string;
  readonly params: BeautyParams;
};

export type CustomPreset = {
  readonly id: string;
  readonly name: string;
  readonly params: BeautyParams;
};

/**
 * Five built-in one-click beauty presets.
 * Parameters select from the existing beauty sliders and filter color-grading parameters
 * (smoothing, whiten, rosy, clarity, plus brightness/contrast/saturation/temperature/tint/vignette/fade/grain via filter + intensity).
 */
export const BUILTIN_PRESETS: readonly BuiltinPreset[] = [
  {
    // 自然：保留真实肤质与轻度红润，日常视频通话耐看不假面。
    id: 'builtin-natural',
    name: '自然',
    params: { smoothing: 32, whiten: 16, rosy: 12, clarity: 14, filter: 'natural', intensity: 40 },
  },
  {
    // 冷白：高美白配清冷色调去黄提亮，呈现通透冷白皮质感。
    id: 'builtin-cool-white',
    name: '冷白',
    params: { smoothing: 52, whiten: 64, rosy: 6, clarity: 18, filter: 'cool', intensity: 60 },
  },
  {
    // 奶油：高磨皮低锐化叠加暖柔光感，打造柔和细腻的奶油肌。
    id: 'builtin-creamy',
    name: '奶油',
    params: { smoothing: 72, whiten: 44, rosy: 22, clarity: 4, filter: 'warm', intensity: 55 },
  },
  {
    // 元气：高红润配明亮清新色彩，气色饱满、画面轻快有活力。
    id: 'builtin-energetic',
    name: '元气',
    params: { smoothing: 40, whiten: 28, rosy: 46, clarity: 22, filter: 'fresh', intensity: 80 },
  },
  {
    // 直播：均衡磨皮与高清晰度提轮廓，长时间开播通透立体不偏色。
    id: 'builtin-live',
    name: '直播',
    params: { smoothing: 58, whiten: 36, rosy: 20, clarity: 42, filter: 'natural', intensity: 70 },
  },
];

export function sameBeautyParams(a: BeautyParams, b: BeautyParams): boolean {
  return (
    a.smoothing === b.smoothing &&
    a.whiten === b.whiten &&
    a.rosy === b.rosy &&
    a.clarity === b.clarity &&
    a.filter === b.filter &&
    a.intensity === b.intensity
  );
}

const THUMB_SIZE = 64;
let cachedThumbnails: Promise<Record<FilterId, string>> | null = null;

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** CPU reference implementation of the filter color pass (matches compositor/effect.ts color grading math). */
export function applyFilterToImageData(source: ImageData, filter: FilterPreset): ImageData {
  const { width, height, data } = source;
  const out = new Uint8ClampedArray(data.length);
  if (filter.id === 'none') {
    out.set(data);
    return new ImageData(out, width, height);
  }

  for (let y = 0; y < height; y += 1) {
    const v = (y + 0.5) / height - 0.5;
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      let r = data[i]! / 255;
      let g = data[i + 1]! / 255;
      let b = data[i + 2]! / 255;

      r = (r - 0.5) * filter.contrast + 0.5 + filter.brightness;
      g = (g - 0.5) * filter.contrast + 0.5 + filter.brightness;
      b = (b - 0.5) * filter.contrast + 0.5 + filter.brightness;

      const luma = r * 0.299 + g * 0.587 + b * 0.114;
      r = luma + (r - luma) * filter.saturation;
      g = luma + (g - luma) * filter.saturation;
      b = luma + (b - luma) * filter.saturation;

      r += filter.temperature * 0.09 - filter.tint * 0.02;
      g += filter.tint * 0.05;
      b -= filter.temperature * 0.09 + filter.tint * 0.02;

      if (filter.fade !== 0) {
        r += (r * 0.82 + 0.18 - r) * filter.fade;
        g += (g * 0.82 + 0.18 - g) * filter.fade;
        b += (b * 0.82 + 0.18 - b) * filter.fade;
      }

      if (filter.vignette !== 0) {
        const u = (x + 0.5) / width - 0.5;
        const factor = 1 - filter.vignette * smoothstep(0.35, 0.85, Math.hypot(u, v));
        r *= factor;
        g *= factor;
        b *= factor;
      }

      if (filter.grain !== 0) {
        const raw = Math.sin((x + 0.5) * 12.9898 + (height - y - 0.5) * 78.233) * 43758.5453;
        const noise = (raw - Math.floor(raw) - 0.5) * filter.grain * 0.12;
        r += noise;
        g += noise;
        b += noise;
      }

      out[i] = Math.round(clamp01(r) * 255);
      out[i + 1] = Math.round(clamp01(g) * 255);
      out[i + 2] = Math.round(clamp01(b) * 255);
      out[i + 3] = data[i + 3]!;
    }
  }
  return new ImageData(out, width, height);
}

/** Draws a fallback 64x64 gradient + swatch test canvas if the bundled preview image fails to load. */
function createFallbackSourceCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = THUMB_SIZE;
  canvas.height = THUMB_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const grad = ctx.createLinearGradient(0, 0, THUMB_SIZE, THUMB_SIZE);
  grad.addColorStop(0, '#f4d3c2');
  grad.addColorStop(0.5, '#d9b8c4');
  grad.addColorStop(1, '#7ea8b8');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, THUMB_SIZE, THUMB_SIZE);
  const swatches = ['#f2b8a0', '#6bb7c7', '#e88b9c', '#f5dca8'];
  swatches.forEach((color, idx) => {
    ctx.fillStyle = color;
    ctx.fillRect(8 + idx * 12, 42, 10, 14);
  });
  return canvas;
}

/** Renders a data URL preview for every filter from a small source canvas. */
export function renderFilterThumbnails(sourceCanvas: HTMLCanvasElement): Record<FilterId, string> {
  const work = document.createElement('canvas');
  work.width = THUMB_SIZE;
  work.height = THUMB_SIZE;
  const ctx = work.getContext('2d', { willReadFrequently: true });
  const result = {} as Record<FilterId, string>;
  if (!ctx) {
    for (const filter of FILTERS) result[filter.id] = '';
    return result;
  }
  ctx.drawImage(sourceCanvas, 0, 0, THUMB_SIZE, THUMB_SIZE);
  const base = ctx.getImageData(0, 0, THUMB_SIZE, THUMB_SIZE);
  for (const filter of FILTERS) {
    ctx.putImageData(applyFilterToImageData(base, filter), 0, 0);
    result[filter.id] = work.toDataURL('image/png');
  }
  return result;
}

function loadSourceCanvas(): Promise<HTMLCanvasElement> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = THUMB_SIZE;
      canvas.height = THUMB_SIZE;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(createFallbackSourceCanvas());
        return;
      }
      ctx.drawImage(img, 0, 0, THUMB_SIZE, THUMB_SIZE);
      resolve(canvas);
    };
    img.onerror = () => resolve(createFallbackSourceCanvas());
    img.src = previewAssetUrl;
  });
}

/** Generates filter preview thumbnails once and caches the result for the session. */
export function loadFilterThumbnails(): Promise<Record<FilterId, string>> {
  if (!cachedThumbnails) {
    cachedThumbnails = loadSourceCanvas().then((canvas) => renderFilterThumbnails(canvas));
  }
  return cachedThumbnails;
}
