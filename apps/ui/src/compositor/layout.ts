export type Size = { readonly width: number; readonly height: number };
export type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

import { ORIENTATION, frameFor } from '../orientation';

// Every frame that leaves the app is this size: 1280x720, or 720x1280 in portrait.
export const FRAME: Size = frameFor(ORIENTATION);

export const UI_FONT = "'Microsoft YaHei', 'PingFang SC', sans-serif";

/** Largest rect with the source's aspect ratio that fits inside dst, centred (letterbox or pillarbox). */
export function fitContain(src: Size, dst: Size): Rect {
  if (src.width <= 0 || src.height <= 0) return { x: 0, y: 0, width: 0, height: 0 };
  const scale = Math.min(dst.width / src.width, dst.height / src.height);
  const width = Math.round(src.width * scale);
  const height = Math.round(src.height * scale);
  return { x: Math.floor((dst.width - width) / 2), y: Math.floor((dst.height - height) / 2), width, height };
}
