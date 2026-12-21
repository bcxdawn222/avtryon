import { reactive, watch } from 'vue';
import { FRAME } from './compositor/layout';

// On-air layers burned into the result by the compositor. Positions are normalized to the output frame, so the
// preview drag handles and the pixels sent to the virtual camera use the same coordinates.

export type OverlayState = {
  aiVisible: boolean;
  aiText: string;
  aiX: number;
  aiY: number;
  aiFontRatio: number;
  aiColor: string;
  showPip: boolean;
  pipX: number;
  pipY: number;
};

export const OVERLAY_KEY = 'avtryon.overlay';
export const AI_FONT_MIN = 0.012;
export const AI_FONT_MAX = 0.085;
const DEFAULT_OVERLAY: OverlayState = {
  aiVisible: true,
  aiText: 'AI生成',
  aiX: 0.08,
  aiY: 0.075,
  aiFontRatio: 0.024,
  aiColor: '#F5F5F7',
  showPip: false,
  pipX: 0.82,
  pipY: 0.8,
};

const clamp = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, n));
};

const hexColor = (value: unknown, fallback: string): string =>
  typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toUpperCase() : fallback;

/** Validates stored settings; unknown or broken fields fall back one by one. */
export function cleanOverlay(value: Partial<OverlayState> | null | undefined): OverlayState {
  const v = value ?? {};
  // Earlier builds saved the old default 0.04; treat it as the old default so the smaller label applies after update.
  const fontRatio = v.aiFontRatio === 0.04 ? DEFAULT_OVERLAY.aiFontRatio : v.aiFontRatio;
  // Move the old top-centre default to the top-left corner; a deliberately moved label keeps its saved position.
  const oldCentre = v.aiX === 0.5 && v.aiY === 0.07;
  const aiX = oldCentre ? DEFAULT_OVERLAY.aiX : v.aiX;
  const aiY = oldCentre ? DEFAULT_OVERLAY.aiY : v.aiY;
  return {
    aiVisible: typeof v.aiVisible === 'boolean' ? v.aiVisible : DEFAULT_OVERLAY.aiVisible,
    aiText: typeof v.aiText === 'string' ? v.aiText.slice(0, 24) : DEFAULT_OVERLAY.aiText,
    aiX: clamp(aiX, 0.02, 0.98, DEFAULT_OVERLAY.aiX),
    aiY: clamp(aiY, 0.02, 0.98, DEFAULT_OVERLAY.aiY),
    aiFontRatio: clamp(fontRatio, AI_FONT_MIN, AI_FONT_MAX, DEFAULT_OVERLAY.aiFontRatio),
    aiColor: hexColor(v.aiColor, DEFAULT_OVERLAY.aiColor),
    showPip: typeof v.showPip === 'boolean' ? v.showPip : DEFAULT_OVERLAY.showPip,
    pipX: clamp(v.pipX, 0.1, 0.9, DEFAULT_OVERLAY.pipX),
    pipY: clamp(v.pipY, 0.1, 0.9, DEFAULT_OVERLAY.pipY),
  };
}

export function readOverlay(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): OverlayState {
  try {
    const raw = storage?.getItem(OVERLAY_KEY);
    return cleanOverlay(raw ? (JSON.parse(raw) as Partial<OverlayState>) : null);
  } catch {
    return { ...DEFAULT_OVERLAY };
  }
}

export const overlay = reactive<OverlayState>(readOverlay());
watch(overlay, (v) => {
  try {
    globalThis.localStorage?.setItem(OVERLAY_KEY, JSON.stringify(v));
  } catch {
    // storage can be unavailable in private mode / tests
  }
}, { deep: true });

export function resetOverlay(): void {
  Object.assign(overlay, DEFAULT_OVERLAY);
}

/** Bounding box estimate of the AI label, normalized to the frame; used for pointer hit tests. */
export function labelBox(state: Pick<OverlayState, 'aiX' | 'aiY' | 'aiText' | 'aiFontRatio'>): { x: number; y: number; width: number; height: number } {
  const fontSize = FRAME.width * state.aiFontRatio;
  const chars = Array.from(state.aiText.trim() || 'AI生成').reduce((sum, ch) => sum + (ch.charCodeAt(0) > 0x7f ? 1 : 0.58), 0);
  const width = chars * fontSize + fontSize * 1.1;
  const height = fontSize * 1.56;
  return { x: state.aiX - width / FRAME.width / 2, y: state.aiY - height / FRAME.height / 2, width: width / FRAME.width, height: height / FRAME.height };
}

/** Bounding box of the original-camera PiP assuming the usual 16:9 camera; also for hit tests only. */
export function pipBox(state: Pick<OverlayState, 'pipX' | 'pipY'>): { x: number; y: number; width: number; height: number } {
  const aspect = 16 / 9;
  const maxW = FRAME.width * 0.28;
  const maxH = FRAME.height * 0.28;
  const width = Math.min(maxW, maxH * aspect);
  const height = width / aspect;
  return { x: state.pipX - width / FRAME.width / 2, y: state.pipY - height / FRAME.height / 2, width: width / FRAME.width, height: height / FRAME.height };
}

export function hitOverlay(nx: number, ny: number, state: OverlayState): 'label' | 'pip' | null {
  const inside = (b: { x: number; y: number; width: number; height: number }) =>
    nx >= b.x && nx <= b.x + b.width && ny >= b.y && ny <= b.y + b.height;
  if (state.aiVisible && inside(labelBox(state))) return 'label';
  if (state.showPip && inside(pipBox(state))) return 'pip';
  return null;
}
