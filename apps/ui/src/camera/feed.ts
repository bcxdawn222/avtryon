import { watch } from 'vue';
import type { Source } from '../compositor/compositor';
import type { Camera, CameraStatus } from './camera';

// The output follows the camera status here, outside any component: revoking consent unmounts the preview, and the
// person must leave the output at that moment whichever tab is open.

export function sourceFor(status: CameraStatus, video: HTMLVideoElement): Source {
  if (status.kind === 'on') return { kind: 'camera', picture: video };
  if (status.kind === 'opening') return { kind: 'card', card: 'connecting' };
  return { kind: 'card', card: 'paused' };
}

export function startCameraFeed(camera: Camera, setSource: (source: Source) => void): void {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  watch(
    camera.status,
    (status) => {
      setSource(sourceFor(status, video));
      if (status.kind !== 'on') {
        video.srcObject = null;
        return;
      }
      video.srcObject = status.stream;
      video.play().catch((error: unknown) => console.warn('camera preview did not start:', error));
    },
    { immediate: true, flush: 'sync' },
  );
}
