import { afterEach, describe, expect, it, vi } from 'vitest';
import { NV12_BYTES, createCompositor, type Compositor } from './compositor/compositor';
import { SHARED_SLOT_BYTES, writePausedCard } from './output';

// shanshang-dev review of W7: every shared buffer from the host wrote the paused card with a compositor that was never
// released, leaving a visibilitychange listener, a ResizeObserver and GPU textures behind each time.

const PAUSED_SLOT = 3;
const buffer = () => new Uint8Array((PAUSED_SLOT + 1) * SHARED_SLOT_BYTES);

afterEach(() => vi.restoreAllMocks());

describe('paused card', () => {
  it('leaves no visibility listener behind, however many buffers arrive', () => {
    const added = vi.spyOn(document, 'addEventListener');
    const removed = vi.spyOn(document, 'removeEventListener');
    const shared = buffer();
    writePausedCard(shared);
    writePausedCard(shared);
    const count = (spy: typeof added) => spy.mock.calls.filter(([type]) => type === 'visibilitychange').length;
    expect(count(added)).toBe(2);
    expect(count(removed)).toBe(2);
  const slot = shared.subarray(PAUSED_SLOT * SHARED_SLOT_BYTES);
    expect(slot.some((b) => b !== 0)).toBe(true);
  });

  it('releases the compositor even when the readout throws', () => {
    let disposed = 0;
    const make = ((canvas?: HTMLCanvasElement, options?: Parameters<typeof createCompositor>[1]) => {
      const real = createCompositor(canvas, options);
      return { ...real, readFrame: () => { throw new Error('gpu gone'); }, dispose: () => { disposed += 1; real.dispose(); } } as Compositor;
    }) as typeof createCompositor;
    expect(() => writePausedCard(buffer(), make)).toThrow('gpu gone');
    expect(disposed).toBe(1);
  });
});
