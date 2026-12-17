import type { RealtimeExternalFrameSink, RealtimeExternalVideoSource, RealtimeVideoFormat } from '@xmaxai/web-sdk';
import { ORIENTATION, cropFor } from '../orientation';
import { uploadSize, type Size } from './format';

// Hands the frames the page already shows to the SDK, instead of the camera track: given the track, the RTC layer
// would reset its capture settings under our own preview (after shanshang apps/device/src/views/cameraFrameSource.ts).

const MAX_CONSECUTIVE_ERRORS = 10;

export function cameraUploadSize(source: Size, supported: readonly Size[], orientation = ORIENTATION): Size {
  const { width, height } = source;
  const scale = Math.min(1, 1280 / Math.max(width, height), 720 / Math.min(width, height));
  return uploadSize(cropFor(orientation, { width: Math.round(width * scale), height: Math.round(height * scale) }), supported);
}

export function createFrameSource(video: HTMLVideoElement, videoFormat: RealtimeVideoFormat): RealtimeExternalVideoSource {
  let sink: RealtimeExternalFrameSink | undefined;
  let callback: number | undefined;
  let lastSent = -Infinity;
  let timestamp = 0;
  let errors = 0;
  let resize: OffscreenCanvasRenderingContext2D | undefined;

  function stop(): void {
    if (callback !== undefined) video.cancelVideoFrameCallback(callback);
    callback = undefined;
    sink = undefined;
    resize = undefined;
  }

  function send(now: number): void {
    callback = undefined;
    const target = sink;
    if (!target?.isRequestingFrames) return;
    if (video.readyState >= 2 && video.videoWidth > 0 && now - lastSent >= 1000 / videoFormat.fps - 1) {
      let frame: VideoFrame | undefined;
      try {
        timestamp = Math.max(timestamp + 1, Math.round(now * 1000));
        // Portrait sends the centred 9:16 strip, the same crop the output shows (orientation.ts).
        const visibleRect = cropFor(ORIENTATION, { width: video.videoWidth, height: video.videoHeight });
        const { width, height } = videoFormat;
        if (visibleRect.width > width || visibleRect.height > height) {
          resize ??= new OffscreenCanvas(width, height).getContext('2d', { alpha: false })!;
          resize.imageSmoothingQuality = 'high';
          resize.drawImage(video, visibleRect.x, visibleRect.y, visibleRect.width, visibleRect.height, 0, 0, width, height);
          frame = new VideoFrame(resize.canvas, { timestamp });
        } else {
          frame = new VideoFrame(video, { timestamp, visibleRect, displayWidth: width, displayHeight: height });
        }
        target.pushVideo(frame);
        lastSent = now;
        errors = 0;
      } catch (error) {
        if (++errors >= MAX_CONSECUTIVE_ERRORS) {
          stop();
          target.reportError(error instanceof Error ? error : new Error('camera frame not sent'));
          return;
        }
      } finally {
        frame?.close();
      }
    }
    callback = video.requestVideoFrameCallback(send);
  }

  return {
    videoFormat,
    async start(target) {
      if (sink) throw new Error('frame source already started');
      sink = target;
      lastSent = -Infinity;
      errors = 0;
      callback = video.requestVideoFrameCallback(send);
    },
    async stop() {
      stop();
    },
  };
}
