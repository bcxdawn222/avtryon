import type { RealtimeExternalFrameSink, RealtimeExternalVideoSource, RealtimeVideoFormat } from '@xmaxai/web-sdk';
import { ORIENTATION, cropFor } from '../orientation';
import { uploadSize, type Size } from './format';

// Hands the frames the page already shows to the SDK, instead of the camera track: given the track, the RTC layer
// would reset its capture settings under our own preview (after shanshang apps/device/src/views/cameraFrameSource.ts).

declare const MediaStreamTrackProcessor: {
  new(options: { track: MediaStreamTrack; maxBufferSize: number }): { readable: ReadableStream<VideoFrame> };
};

const MAX_CONSECUTIVE_ERRORS = 10;

export function cameraUploadSize(source: Size, supported: readonly Size[], orientation = ORIENTATION): Size {
  const { width, height } = source;
  const scale = Math.min(1, 1280 / Math.max(width, height), 720 / Math.min(width, height));
  return uploadSize(cropFor(orientation, { width: Math.round(width * scale), height: Math.round(height * scale) }), supported);
}

export function createFrameSource(video: HTMLVideoElement, videoFormat: RealtimeVideoFormat): RealtimeExternalVideoSource {
  let sink: RealtimeExternalFrameSink | undefined;
  let callback: number | undefined;
  let reader: ReadableStreamDefaultReader<VideoFrame> | undefined;
  let lastSent = -Infinity;
  let timestamp = 0;
  let errors = 0;
  let resize: OffscreenCanvasRenderingContext2D | undefined;

  function stop(): void {
    if (callback !== undefined) video.cancelVideoFrameCallback(callback);
    callback = undefined;
    const active = reader;
    reader = undefined;
    if (active) void active.cancel().catch(() => undefined);
    sink = undefined;
    resize = undefined;
  }

  function push(now: number, input: HTMLVideoElement | VideoFrame): void {
    const target = sink;
    if (!target?.isRequestingFrames) return;
    if (now - lastSent >= 1000 / videoFormat.fps - 1) {
      let frame: VideoFrame | undefined;
      try {
        timestamp = Math.max(timestamp + 1, Math.round(now * 1000));
        // Portrait sends the centred 9:16 strip, the same crop the output shows (orientation.ts).
        const visibleRect = cropFor(ORIENTATION, input instanceof HTMLVideoElement
          ? { width: input.videoWidth, height: input.videoHeight }
          : { width: input.displayWidth, height: input.displayHeight });
        const { width, height } = videoFormat;
        if (input instanceof VideoFrame || visibleRect.width > width || visibleRect.height > height) {
          resize ??= new OffscreenCanvas(width, height).getContext('2d', { alpha: false })!;
          resize.imageSmoothingQuality = 'high';
          resize.drawImage(input, visibleRect.x, visibleRect.y, visibleRect.width, visibleRect.height, 0, 0, width, height);
          frame = new VideoFrame(resize.canvas, { timestamp });
        } else {
          frame = new VideoFrame(input, { timestamp, visibleRect, displayWidth: width, displayHeight: height });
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
  }

  function send(now: number): void {
    callback = undefined;
    if (video.readyState >= 2 && video.videoWidth > 0) push(now, video);
    if (sink?.isRequestingFrames) callback = video.requestVideoFrameCallback(send);
  }

  // Hidden tabs may stop presenting the preview. Read the same camera track independently of page paints.
  async function readTrack(track: MediaStreamTrack): Promise<void> {
    let active: typeof reader;
    try {
      active = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader();
      reader = active;
      while (reader === active && sink?.isRequestingFrames) {
        const { value, done } = await active.read();
        if (done) break;
        try {
          if (reader === active) push(performance.now(), value);
        } finally {
          value.close();
        }
      }
    } catch {
      // Some browsers expose the processor but do not support this track type. Resume the preview path.
      if (reader === active && sink?.isRequestingFrames) callback = video.requestVideoFrameCallback(send);
    } finally {
      if (reader === active) reader = undefined;
      active?.releaseLock();
    }
  }

  return {
    videoFormat,
    async start(target) {
      if (sink) throw new Error('frame source already started');
      sink = target;
      lastSent = -Infinity;
      errors = 0;
      const track = video.srcObject instanceof MediaStream ? video.srcObject.getVideoTracks()[0] : undefined;
      if (__API_BASE__ === '/avtryon/api' && track && typeof MediaStreamTrackProcessor === 'function') void readTrack(track);
      else callback = video.requestVideoFrameCallback(send);
    },
    async stop() {
      stop();
    },
  };
}
