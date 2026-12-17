import type { RealtimeExternalFrameSink, RealtimeExternalVideoSource, RealtimeVideoFormat } from '@xmaxai/web-sdk';

// Hands the frames the page already shows to the SDK, instead of the camera track: given the track, the RTC layer
// would reset its capture settings under our own preview (after shanshang apps/device/src/views/cameraFrameSource.ts).

const MAX_CONSECUTIVE_ERRORS = 10;

export function createFrameSource(video: HTMLVideoElement, videoFormat: RealtimeVideoFormat): RealtimeExternalVideoSource {
  let sink: RealtimeExternalFrameSink | undefined;
  let callback: number | undefined;
  let lastSent = -Infinity;
  let timestamp = 0;
  let errors = 0;

  function stop(): void {
    if (callback !== undefined) video.cancelVideoFrameCallback(callback);
    callback = undefined;
    sink = undefined;
  }

  function send(now: number): void {
    callback = undefined;
    const target = sink;
    if (!target?.isRequestingFrames) return;
    if (video.readyState >= 2 && video.videoWidth > 0 && now - lastSent >= 1000 / videoFormat.fps - 1) {
      let frame: VideoFrame | undefined;
      try {
        timestamp = Math.max(timestamp + 1, Math.round(now * 1000));
        frame = new VideoFrame(video, { timestamp, displayWidth: videoFormat.width, displayHeight: videoFormat.height });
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
