// Landscape 1280x720 or portrait 720x1280 (Douyin live is portrait). Fixed for the page's lifetime: the compositor, its
// GPU converter and the frame ring header are sized at load, so changing it reloads the page.

export type Orientation = 'landscape' | 'portrait';

export const ORIENTATION_KEY = 'avtryon.orientation';

export function readOrientation(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): Orientation {
  try {
    return storage?.getItem(ORIENTATION_KEY) === 'portrait' ? 'portrait' : 'landscape';
  } catch {
    return 'landscape';
  }
}

export const ORIENTATION: Orientation = readOrientation();

/** The output frame for an orientation; both have the same NV12 byte count, so the frame ring keeps its slots. */
export const frameFor = (o: Orientation) => (o === 'portrait' ? { width: 720, height: 1280 } : { width: 1280, height: 720 });

/**
 * The part of a camera picture the output shows: all of it in landscape (letterboxed if needed), the centred 9:16
 * strip in portrait, so what goes to Xmax and what the passthrough shows are the same crop.
 */
export function cropFor(o: Orientation, source: { width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const { width, height } = source;
  if (o === 'landscape' || width <= 0 || height <= 0) return { x: 0, y: 0, width, height };
  const target = 9 / 16;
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
