import { describe, expect, it } from 'vitest';
import { createCompositor } from './compositor';
import { FRAME } from './layout';
import { NV12_BYTES } from './nv12';

function solid(color: string, width = FRAME.width, height = FRAME.height): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width; c.height = height;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = color; ctx.fillRect(0, 0, width, height);
  return c;
}

describe('compositor overlays', () => {
  it('draws PiP and AI label only on result frames and sends the same pixels to the CPU readout', () => {
    const comp = createCompositor(undefined, { idleWarmup: false, readout: 'cpu' });
    const out = new Uint8Array(NV12_BYTES);
    const result = solid('#102040');
    const pip = solid('#20c040', 320, 180);
    comp.setSource({ kind: 'result', picture: result });
    comp.setOverlay({ pip: { picture: pip, centerX: 0.82, centerY: 0.8 }, aiLabel: { text: 'AI生成', centerX: 0.5, centerY: 0.07, fontRatio: 0.04, color: '#FF453A' } });
    comp.readFrame(out);
    const ctx = comp.canvas.getContext('2d')!;
    const labelPixel = [...ctx.getImageData(Math.round(FRAME.width * 0.5), Math.round(FRAME.height * 0.07), 1, 1).data];
    const pipPixel = [...ctx.getImageData(Math.round(FRAME.width * 0.82), Math.round(FRAME.height * 0.8), 1, 1).data];
    const bg = [...ctx.getImageData(20, 20, 1, 1).data];
    expect(bg.slice(0, 3)).toEqual([0x10, 0x20, 0x40]);
    expect(pipPixel.slice(0, 3)).toEqual([0x20, 0xc0, 0x40]);
    expect(labelPixel.slice(0, 3)).not.toEqual([0x10, 0x20, 0x40]);

    // A camera frame has no AI overlays.
    comp.setSource({ kind: 'camera', picture: solid('#102040') });
    comp.readFrame(out);
    expect([...ctx.getImageData(Math.round(FRAME.width * 0.82), Math.round(FRAME.height * 0.8), 1, 1).data.slice(0, 3)]).toEqual([0x10, 0x20, 0x40]);
    comp.dispose();
  });

  it('uses the GPU encoder path with overlays and still shows them on the preview canvas', () => {
    const comp = createCompositor(undefined, { idleWarmup: false });
    const out = new Uint8Array(NV12_BYTES);
    comp.setSource({ kind: 'result', picture: solid('#102040') });
    comp.setOverlay({ pip: { picture: solid('#20c040', 320, 180), centerX: 0.82, centerY: 0.8 }, aiLabel: { text: 'AI生成', centerX: 0.5, centerY: 0.07, fontRatio: 0.04, color: '#FF453A' } });
    const info = comp.readFrame(out);
    expect(info.readout).toBe('gpu');
    const ctx = comp.canvas.getContext('2d')!;
    expect([...ctx.getImageData(Math.round(FRAME.width * 0.82), Math.round(FRAME.height * 0.8), 1, 1).data.slice(0, 3)]).toEqual([0x20, 0xc0, 0x40]);
    expect([...ctx.getImageData(Math.round(FRAME.width * 0.5), Math.round(FRAME.height * 0.07), 1, 1).data.slice(0, 3)]).not.toEqual([0x10, 0x20, 0x40]);
    comp.dispose();
  });
});
