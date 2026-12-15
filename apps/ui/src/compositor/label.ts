import { FRAME, type Rect } from './layout';

// The visible AI label burned into every outgoing frame (docs/compliance.md section 6).
// Text, size and place are fixed on purpose: there is no option to move, shrink or skip it.
// Only constants live here; the drawing code is private to compositor.ts so no other path can produce a frame.
export const LABEL_TEXT = 'AI 合成';
export const LABEL_RECT: Rect = { x: FRAME.width - 24 - 136, y: 20, width: 136, height: 46 };
