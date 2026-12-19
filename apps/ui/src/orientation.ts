// Output frame choices: 16:9 at 720p/1080p, 4:3 at 1536x1152, and 9:16 at 720p/1080p. Fixed for the page's lifetime:
// the compositor, its GPU converter and the frame ring header are sized at load, so changing it reloads the page.

export type Orientation = 'landscape' | 'landscapeFhd' | 'classic' | 'portrait' | 'portraitFhd';

const ORIENTATIONS: readonly Orientation[] = ['landscape', 'landscapeFhd', 'classic', 'portrait', 'portraitFhd'];

export const ORIENTATION_KEY = 'avtryon.orientation';

export function readOrientation(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): Orientation {
  try {
    const saved = storage?.getItem(ORIENTATION_KEY);
    return ORIENTATIONS.includes(saved as Orientation) ? (saved as Orientation) : 'landscape';
  } catch {
    return 'landscape';
  }
}

export const ORIENTATION: Orientation = __API_BASE__ === '/avtryon/api' ? 'landscape' : readOrientation();

export const isPortrait = (o: Orientation): boolean => o === 'portrait' || o === 'portraitFhd';

/** The output frame for an orientation. The frame ring reserves 1920x1080 bytes per slot for all of them. */
export function frameFor(o: Orientation): { width: number; height: number } {
  switch (o) {
    case 'landscapeFhd': return { width: 1920, height: 1080 };
    case 'classic': return { width: 1536, height: 1152 };
    case 'portrait': return { width: 720, height: 1280 };
    case 'portraitFhd': return { width: 1080, height: 1920 };
    default: return { width: 1280, height: 720 };
  }
}

/**
 * The part of a camera picture the output shows: all of it in 16:9 landscape (letterboxed if needed), the centred
 * target-aspect crop for portrait and 4:3, so what goes to Xmax and what the passthrough shows are the same crop.
 */
export function cropFor(o: Orientation, source: { width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const { width, height } = source;
  if (o === 'landscape' || o === 'landscapeFhd' || width <= 0 || height <= 0) return { x: 0, y: 0, width, height };
  const target = frameFor(o).width / frameFor(o).height;
  if (width / height > target) {
    const w = Math.max(2, Math.floor((height * target) / 2) * 2);
    return { x: Math.floor((width - w) / 4) * 2, y: 0, width: w, height };
  }
  const h = Math.max(2, Math.floor(width / target / 2) * 2);
  return { x: 0, y: Math.floor((height - h) / 4) * 2, width, height: h };
}

export function setOrientation(o: Orientation, storage: Pick<Storage, 'setItem'> = localStorage): void {
  storage.setItem(ORIENTATION_KEY, o);
}
