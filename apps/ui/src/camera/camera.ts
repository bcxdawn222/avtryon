import { computed, shallowRef, type ComputedRef } from 'vue';
import { configureCamera } from './quality';

// The only place the page opens a camera (lint camera_boundary). avtryon's own virtual camera is never an input: its
// picture is our output, so reading it would loop.

export type CameraDevices = Pick<MediaDevices, 'getUserMedia' | 'enumerateDevices'>;
export type CameraInfo = { readonly deviceId: string; readonly label: string };
export type CameraFailure = 'denied' | 'notFound' | 'busy' | 'other';

export type CameraStatus =
  | { readonly kind: 'off' }
  | { readonly kind: 'opening' }
  | { readonly kind: 'on'; readonly stream: MediaStream; readonly deviceId: string; readonly label: string }
  | { readonly kind: 'failed'; readonly reason: CameraFailure }
  /** The track ended without us stopping it: unplugged, or taken by the system. */
  | { readonly kind: 'lost'; readonly label: string };

export interface Camera {
  readonly status: ComputedRef<CameraStatus>;
  /** Opens deviceId, or the default camera, closing whatever was open. Device errors end in status 'failed'. */
  open(deviceId?: string): Promise<void>;
  /** Video inputs other than avtryon's own camera. Labels stay empty until the camera was opened once. */
  devices(): Promise<CameraInfo[]>;
  close(): void;
}

const OWN_CAMERA = /^avtryon Camera\b/;
export const isOwnCamera = (label: string): boolean => OWN_CAMERA.test(label);

export function createCamera(media: () => CameraDevices = () => navigator.mediaDevices): Camera {
  const status = shallowRef<CameraStatus>({ kind: 'off' });
  // Bumped by every open and close, so a request that comes back after a newer open or a close is dropped.
  let ticket = 0;

  function close(): void {
    ticket += 1;
    if (status.value.kind === 'on') stopTracks(status.value.stream);
    status.value = { kind: 'off' };
  }

  async function devices(): Promise<CameraInfo[]> {
    const all = await media().enumerateDevices();
    return all
      .filter((d) => d.kind === 'videoinput' && !isOwnCamera(d.label))
      .map((d) => ({ deviceId: d.deviceId, label: d.label }));
  }

  async function request(deviceId?: string): Promise<MediaStream> {
    const requested = ticket;
    const device = deviceId ? { deviceId: { exact: deviceId } } : {};
    for (const [width, height] of [[1920, 1080], [1280, 720]] as const) {
      try {
        return await media().getUserMedia({
          audio: false,
          video: { ...device, width: { ideal: width }, height: { ideal: height }, frameRate: { min: 24, ideal: 30 } },
        });
      } catch (error) {
        if (requested !== ticket || !isConstraintFailure(error)) throw error;
      }
    }
    return media().getUserMedia({ audio: false, video: device });
  }

  function adopt(stream: MediaStream): void {
    const track = stream.getVideoTracks()[0];
    const label = track?.label ?? '';
    status.value = { kind: 'on', stream, deviceId: track?.getSettings().deviceId ?? '', label };
    // stop() does not fire 'ended', so this only sees tracks we did not stop.
    track?.addEventListener('ended', () => {
      if (status.value.kind === 'on' && status.value.stream === stream) {
        stopTracks(stream);
        status.value = { kind: 'lost', label };
      }
    });
  }

  async function open(deviceId?: string): Promise<void> {
    close();
    const mine = ticket;
    const current = () => mine === ticket;
    status.value = { kind: 'opening' };
    let stream: MediaStream | null = null;
    try {
      stream = await requestRemembered(deviceId);
      if (current() && isOwnCamera(labelOf(stream))) {
        stopTracks(stream);
        stream = null;
        const other = (await devices())[0];
        if (!current()) return;
        if (!other) throw new DOMException('only avtryon Camera is available', 'NotFoundError');
        stream = await request(other.deviceId);
      }
      const track = stream.getVideoTracks()[0];
      if (current() && track) await configureCamera(track, current);
    } catch (error) {
      if (stream) stopTracks(stream);
      if (current()) status.value = { kind: 'failed', reason: failureOf(error) };
      return;
    }
    if (!current()) {
      stopTracks(stream);
      return;
    }
    adopt(stream);
  }

  // A remembered camera that is gone (unplugged, renamed) falls back to the default one.
  async function requestRemembered(deviceId?: string): Promise<MediaStream> {
    const requested = ticket;
    try {
      return await request(deviceId);
    } catch (error) {
      if (requested === ticket && deviceId && failureOf(error) === 'notFound') {
        return request();
      }
      throw error;
    }
  }

  return { status: computed(() => status.value), open, devices, close };
}

function isConstraintFailure(error: unknown): boolean {
  const name = error instanceof DOMException || error instanceof Error ? error.name : '';
  return name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError';
}

function labelOf(stream: MediaStream): string {
  return stream.getVideoTracks()[0]?.label ?? '';
}

function failureOf(error: unknown): CameraFailure {
  const name = error instanceof DOMException || error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || isConstraintFailure(error)) return 'notFound';
  if (name === 'NotReadableError' || name === 'AbortError') return 'busy';
  return 'other';
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

export const camera = createCamera();
