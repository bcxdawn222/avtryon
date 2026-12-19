import { ref, watch } from 'vue';
import { beauty, toEffectUniforms } from './beauty/beauty';
import { cameraVideo } from './camera/feed';
import { NV12_BYTES, createCompositor, type FrameInfo, type Readout, type Source } from './compositor/compositor';
import { postToHost } from './host';
import { overlay } from './overlay';

// The one compositor and the 30 fps output loop. The preview shows compositor.canvas; in the host, every frame goes
// through readFrame into the shared buffer the host posted, and the host copies it into the frame ring.
// Shared buffer: slots 0-2 take frames in turn, slot 3 holds the paused card so rotating frames never overwrite it.
// Timing uses setTimeout, not requestAnimationFrame: rAF stops while the window is minimized, which is normal while
// streaming. The host turns off background timer throttling for the page.

const FRAME_MS = 1000 / 30;
const FRAME_SLOTS = 3;
const PAUSED_SLOT = 3;
/** Host shared buffer: every slot has room for 1920x1080 NV12, even when the active frame is smaller. */
export const SHARED_SLOT_BYTES = (1920 * 1080 * 3) / 2;

export const compositor = createCompositor();
watch(beauty, () => compositor.setEffect(toEffectUniforms(beauty)), { deep: true, immediate: true });
watch(overlay, () => {
  compositor.setOverlay({
    aiLabel: overlay.aiVisible ? {
      text: overlay.aiText, centerX: overlay.aiX, centerY: overlay.aiY,
      fontRatio: overlay.aiFontRatio, color: overlay.aiColor,
    } : null,
    pip: overlay.showPip ? { picture: cameraVideo, centerX: overlay.pipX, centerY: overlay.pipY } : null,
  });
}, { deep: true, immediate: true });
export const readout = ref<Readout | null>(null);
export const sharedWithHost = ref(false);
/** What the last frame showed: the camera, a try-on result, or which card. */
export const drawn = ref<FrameInfo['drawn'] | null>(null);

let shared: Uint8Array | null = null;
let sent = 0;
let next = 0;
let started = false;

export function setSource(source: Source): void {
  compositor.setSource(source);
}

export function startOutput(): void {
  if (started) return;
  started = true;
  window.chrome?.webview?.addEventListener('sharedbufferreceived', (event) => {
    const buffer = new Uint8Array(event.getBuffer());
    if (buffer.length < (PAUSED_SLOT + 1) * SHARED_SLOT_BYTES) throw new Error(`shared buffer too small: ${buffer.length}`);
    shared = buffer;
    sharedWithHost.value = true;
    sendPausedCard(buffer);
  });
  next = performance.now();
  setTimeout(tick, 0);
}

function slotOf(buffer: Uint8Array, slot: number): Uint8Array {
  const start = slot * SHARED_SLOT_BYTES;
  return buffer.subarray(start, start + NV12_BYTES);
}

/**
 * Writes the paused card into its slot with a one-off compositor, released even when the readout throws: a compositor
 * holds a visibility listener, a ResizeObserver and GPU textures, and this runs on every shared buffer the host sends.
 */
export function writePausedCard(buffer: Uint8Array, make: typeof createCompositor = createCompositor): void {
  const paused = make(undefined, { idleWarmup: false });
  try {
    paused.setSource({ kind: 'card', card: 'paused' });
    paused.readFrame(slotOf(buffer, PAUSED_SLOT));
  } finally {
    paused.dispose();
  }
}

function sendPausedCard(buffer: Uint8Array): void {
  writePausedCard(buffer);
  postToHost({ t: 'pausedCard', slot: PAUSED_SLOT });
}

function tick(): void {
  const now = performance.now();
  // Fell far behind (debugger, sleep): start the beat again instead of sending a burst.
  if (now - next > FRAME_MS * 3) next = now;
  try {
    emit();
  } catch (error) {
    // No frame goes out; the camera shows the paused card after a second without frames.
    console.error('frame not sent:', error);
    postToHost({ t: 'frameError' });
  }
  next += FRAME_MS;
  setTimeout(tick, Math.max(0, next - performance.now()));
}

function emit(): void {
  if (!shared) {
    drawn.value = compositor.renderFrame().drawn;
    return;
  }
  const slot = sent % FRAME_SLOTS;
  const info = compositor.readFrame(slotOf(shared, slot));
  readout.value = info.readout;
  drawn.value = info.drawn;
  sent += 1;
  postToHost({ t: 'frame', seq: info.seq >>> 0, slot, at: performance.timeOrigin + performance.now() });
}
