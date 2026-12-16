import { computed, shallowRef, type ComputedRef } from 'vue';
import { consent as appConsent, type Consent, type Grant } from '../consent/consent';

// The only place the page opens a camera (lint camera_boundary). Every open needs a currently valid Grant, checked
// before the request and again when the stream arrives; revoking consent stops every track at once.

export type CameraDevices = Pick<MediaDevices, 'getUserMedia'>;

export interface Camera {
  readonly stream: ComputedRef<MediaStream | null>;
  /** Opens the camera (deviceId, or the default one), closing any stream open before. */
  open(grant: Grant, deviceId?: string): Promise<MediaStream>;
  close(): void;
}

export function createCamera(consent: Consent, media: () => CameraDevices = () => navigator.mediaDevices): Camera {
  const stream = shallowRef<MediaStream | null>(null);
  // Bumped by every open and close, so a request that comes back after a newer open or a close is dropped.
  let ticket = 0;

  function close(): void {
    ticket += 1;
    stopTracks(stream.value);
    stream.value = null;
  }

  async function open(grant: Grant, deviceId?: string): Promise<MediaStream> {
    if (!consent.isValid(grant)) throw new Error('camera needs current consent');
    close();
    const mine = ticket;
    const opened = await media().getUserMedia({
      audio: false,
      video: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
    });
    if (mine !== ticket || !consent.isValid(grant)) {
      stopTracks(opened);
      throw new Error('camera closed while opening');
    }
    stream.value = opened;
    return opened;
  }

  consent.onRevoke(close);
  return { stream: computed(() => stream.value), open, close };
}

function stopTracks(stream: MediaStream | null): void {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

export const camera = createCamera(appConsent);
