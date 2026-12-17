import { describe, expect, it } from 'vitest';
import { shallowRef, computed } from 'vue';
import type { Source } from '../compositor/compositor';
import type { Camera, CameraStatus } from './camera';
import { startCameraFeed } from './feed';

function fakeCamera() {
  const status = shallowRef<CameraStatus>({ kind: 'off' });
  const camera: Camera = { status: computed(() => status.value), open: async () => {}, devices: async () => [], close: () => {} };
  return { camera, status };
}

const describeSource = (s: Source | undefined) => (s?.kind === 'card' ? s.card : s?.kind);

describe('camera feed', () => {
  it('shows the camera only while it is on; every other state takes the person off at once', () => {
    const { camera, status } = fakeCamera();
    const shown: Source[] = [];
    startCameraFeed(camera, (s) => shown.push(s));
    expect(describeSource(shown.at(-1))).toBe('paused');
    status.value = { kind: 'opening' };
    expect(describeSource(shown.at(-1))).toBe('connecting');
    const stream = document.createElement('canvas').captureStream(1);
    status.value = { kind: 'on', stream, deviceId: 'cam-1', label: 'Integrated Camera' };
    const on = shown.at(-1);
    expect(on?.kind).toBe('camera');
    const video = on?.kind === 'camera' ? (on.picture as HTMLVideoElement) : null;
    expect(video?.srcObject).toBe(stream);
    for (const next of [{ kind: 'off' }, { kind: 'lost', label: 'x' }, { kind: 'failed', reason: 'busy' }] as CameraStatus[]) {
      status.value = { kind: 'on', stream, deviceId: 'cam-1', label: 'Integrated Camera' };
      status.value = next;
      expect(describeSource(shown.at(-1)), next.kind).toBe('paused');
      expect(video?.srcObject, next.kind).toBeNull();
    }
  });
});
