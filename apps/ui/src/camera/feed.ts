import { watch, type Ref } from 'vue';
import type { Source } from '../compositor/compositor';
import type { TryonStatus } from '../tryon/tryon';
import type { Camera, CameraStatus } from './camera';
import { monitorCamera } from './quality';

// The output follows the camera and try-on status here, outside any component, whichever tab is open.

/** Plays the open camera; the output and the try-on upload both read it. */
export const cameraVideo = createVideo();

function createVideo(): HTMLVideoElement {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  return video;
}

const card = (c: 'connecting' | 'paused'): Source => ({ kind: 'card', card: c });

export function sourceFor(
  camera: CameraStatus,
  tryon: TryonStatus,
  showOriginalOnDrop: boolean,
  videos: { readonly camera: HTMLVideoElement; readonly result: HTMLVideoElement },
): Source {
  if (camera.kind === 'opening') return card('connecting');
  if (camera.kind !== 'on') return card('paused');
  if (tryon.kind === 'starting') return card('connecting');
  if (tryon.kind === 'on' && tryon.fresh) return { kind: 'result', picture: videos.result };
  if (tryon.kind === 'off' && tryon.paused) return card('paused');
  if (tryon.kind !== 'off' && !showOriginalOnDrop) return card('paused');
  return { kind: 'camera', picture: videos.camera };
}

export type FeedDeps = {
  readonly camera: Pick<Camera, 'status'>;
  readonly tryon: { readonly status: Ref<TryonStatus>; readonly resultVideo: HTMLVideoElement };
  readonly showOriginalOnDrop: Ref<boolean>;
  readonly video?: HTMLVideoElement;
  readonly setSource: (source: Source) => void;
};

export function startFeed({ camera, tryon, showOriginalOnDrop, video = cameraVideo, setSource }: FeedDeps): void {
  watch(camera.status, (status, _previous, onCleanup) => {
    if (status.kind !== 'on') {
      video.srcObject = null;
      return;
    }
    video.srcObject = status.stream;
    const track = status.stream.getVideoTracks()[0];
    if (track) onCleanup(monitorCamera(video, track));
    video.play().catch((error: unknown) => console.warn('camera preview did not start:', error));
  }, { immediate: true, flush: 'sync' });
  watch(
    [camera.status, tryon.status, showOriginalOnDrop],
    ([c, t, original]) => setSource(sourceFor(c, t, original, { camera: video, result: tryon.resultVideo })),
    { immediate: true, flush: 'sync' },
  );
}
