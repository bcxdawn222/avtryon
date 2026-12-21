import { describe, expect, it } from 'vitest';
import { computed, ref, shallowRef } from 'vue';
import type { Source } from '../compositor/compositor';
import { garmentLook } from '../tryon/look';
import type { TryonStatus } from '../tryon/tryon';
import type { CameraStatus } from './camera';
import { startFeed } from './feed';

const look = garmentLook({ id: 'g1', name: '外套', url: 'https://cdn.example/g1.jpg' });
const stream = () => document.createElement('canvas').captureStream(1);
const on: CameraStatus = { kind: 'on', stream: stream(), deviceId: 'cam-1', label: 'Integrated Camera' };
const what = (s: Source | undefined) => (s?.kind === 'card' ? s.card : s?.kind);

function setup() {
  const cameraStatus = shallowRef<CameraStatus>({ kind: 'off' });
  const tryonStatus = shallowRef<TryonStatus>({ kind: 'off' });
  const showOriginalOnDrop = ref(false);
  const video = document.createElement('video');
  const resultVideo = document.createElement('video');
  const shown: Source[] = [];
  startFeed({
    camera: { status: computed(() => cameraStatus.value) },
    tryon: { status: tryonStatus, resultVideo },
    showOriginalOnDrop, video, setSource: (s) => shown.push(s),
  });
  return { cameraStatus, tryonStatus, showOriginalOnDrop, video, resultVideo, last: () => shown.at(-1) };
}

describe('output feed', () => {
  it('shows the person only while the camera is on; every other camera state takes them off at once', () => {
    const { cameraStatus, video, last } = setup();
    expect(what(last())).toBe('paused');
    cameraStatus.value = { kind: 'opening' };
    expect(what(last())).toBe('connecting');
    cameraStatus.value = on;
    expect(last()).toEqual({ kind: 'camera', picture: video });
    expect(video.srcObject).toBe(on.stream);
    for (const next of [{ kind: 'off' }, { kind: 'lost', label: 'x' }, { kind: 'failed', reason: 'busy' }] as CameraStatus[]) {
      cameraStatus.value = on;
      cameraStatus.value = next;
      expect(what(last()), next.kind).toBe('paused');
      expect(video.srcObject, next.kind).toBeNull();
    }
  });

  it('try-on: connecting card before the first result, then the result', () => {
    const { cameraStatus, tryonStatus, resultVideo, last } = setup();
    cameraStatus.value = on;
    tryonStatus.value = { kind: 'starting', look };
    expect(what(last())).toBe('connecting');
    tryonStatus.value = { kind: 'on', look, fresh: true };
    expect(last()).toEqual({ kind: 'result', picture: resultVideo });
  });

  it('result stalls: paused card, or the camera picture only if the user agreed to it beforehand', () => {
    const { cameraStatus, tryonStatus, showOriginalOnDrop, video, last } = setup();
    cameraStatus.value = on;
    tryonStatus.value = { kind: 'on', look, fresh: false };
    expect(what(last())).toBe('paused');
    showOriginalOnDrop.value = true;
    expect(last()).toEqual({ kind: 'camera', picture: video });
  });

  it('keeps the camera out after an automatic stop, even when network fallback is on', () => {
    const { cameraStatus, tryonStatus, showOriginalOnDrop, last } = setup();
    cameraStatus.value = on;
    showOriginalOnDrop.value = true;
    tryonStatus.value = { kind: 'off', paused: true };
    expect(what(last())).toBe('paused');
    tryonStatus.value = { kind: 'off' };
    expect(what(last())).toBe('camera');
  });

  it('a failed generation stays paused unless original output was explicitly enabled', () => {
    const { cameraStatus, tryonStatus, showOriginalOnDrop, last } = setup();
    cameraStatus.value = on;
    tryonStatus.value = { kind: 'failed', message: 'x' };
    expect(what(last())).toBe('paused');
    showOriginalOnDrop.value = true;
    expect(what(last())).toBe('camera');
    tryonStatus.value = { kind: 'on', look, fresh: true };
    cameraStatus.value = { kind: 'off' };
    expect(what(last())).toBe('paused');
  });
});
