import type { RealtimeExternalFrameSink, RealtimeExternalVideoSource, RealtimeVideoFormat } from '@xmaxai/web-sdk';
import { ORIENTATION, cropFor, frameFor, isPortrait, type Orientation } from '../orientation';
import { createUploadPacer, uploadSize, type Size } from './format';

// Hands the frames the page already shows to the SDK, instead of the camera track: given the track, the RTC layer
// would reset its capture settings under our own preview (after shanshang apps/device/src/views/cameraFrameSource.ts).

declare const MediaStreamTrackProcessor: {
  new(options: { track: MediaStreamTrack; maxBufferSize: number }): { readable: ReadableStream<VideoFrame> };
};

const MAX_CONSECUTIVE_ERRORS = 10;

const isDesktopPortrait = (orientation: Orientation) => __API_BASE__ !== '/avtryon/api' && isPortrait(orientation);
const uploadScale = (width: number, height: number) => Math.min(1, 1280 / Math.max(width, height), 720 / Math.min(width, height));

export function cameraUploadSize(source: Size, supported: readonly Size[], orientation = ORIENTATION): Size {
  const { width, height } = source;
  if (isDesktopPortrait(orientation) && width > height) {
    // The canvas can crop at fractional pixels; keep exact 9:16 until limiting and aligning for the SDK.
    const portrait = frameFor(orientation);
    const visibleWidth = height * portrait.width / portrait.height;
    const scale = uploadScale(visibleWidth, height);
    const limited = uploadSize({ width: visibleWidth * scale, height: height * scale }, supported);
    return { width: limited.width - limited.width % 4, height: limited.height - limited.height % 4 };
  }
  const scale = uploadScale(width, height);
  return uploadSize(cropFor(orientation, { width: Math.round(width * scale), height: Math.round(height * scale) }), supported);
}

function ready(video: HTMLVideoElement): boolean {
  return video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
}

export function drawingContext({ width, height }: Size) {
  if (typeof OffscreenCanvas === 'function') {
    const context = new OffscreenCanvas(width, height).getContext('2d', { alpha: false });
    if (context) return context;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('无法绘制摄像头画面');
  return context;
}

export function createFrameSource(video: HTMLVideoElement, videoFormat: RealtimeVideoFormat) {
  let sink: RealtimeExternalFrameSink | undefined;
  let callback: number | undefined;
  let reader: ReadableStreamDefaultReader<VideoFrame> | undefined;
  let lastSent = -Infinity;
  let desktopDue: ((now: number) => boolean) | undefined;
  let timestamp = 0;
  let errors = 0;
  let errorLimit = MAX_CONSECUTIVE_ERRORS;
  let resize: ReturnType<typeof drawingContext> | undefined;
  let preservePortrait = isDesktopPortrait(ORIENTATION) && video.videoWidth > video.videoHeight;

  function uploadFrame(input: HTMLVideoElement | VideoFrame): VideoFrame {
    const { width, height } = videoFormat;
    const size = input instanceof HTMLVideoElement
      ? { width: input.videoWidth, height: input.videoHeight }
      : { width: input.displayWidth, height: input.displayHeight };
    const crop = cropFor(ORIENTATION, size);
    // visibleRect uses coded pixels. Only pass through an upright full frame; draw all other crops in preview space.
    if (!resize && input instanceof HTMLVideoElement && size.width === width && size.height === height
      && crop.width === width && crop.height === height) {
      const direct = new VideoFrame(input, { timestamp });
      const upright = 'rotation' in direct && direct.rotation === 0 && 'flip' in direct && !direct.flip;
      if (upright && direct.codedWidth === width && direct.codedHeight === height
        && direct.displayWidth === width && direct.displayHeight === height) return direct;
      direct.close();
    }
    resize ??= drawingContext(videoFormat);
    resize.imageSmoothingQuality = 'high';
    if (isDesktopPortrait(ORIENTATION) && size.width > size.height) preservePortrait = true;
    if (preservePortrait) {
      // Trim to the aligned canvas ratio, then scale both axes equally. If the source shrinks mid-session,
      // keep the SDK's fixed canvas but centre the unscaled crop instead of stretching or enlarging it.
      const scale = Math.min(size.width / width, size.height / height);
      const drawn = Math.min(1, scale);
      if (drawn < 1) resize.clearRect(0, 0, width, height);
      resize.drawImage(input, (size.width - width * scale) / 2, (size.height - height * scale) / 2,
        width * scale, height * scale, width * (1 - drawn) / 2, height * (1 - drawn) / 2, width * drawn, height * drawn);
    } else {
      resize.drawImage(input, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
    }
    return new VideoFrame(resize.canvas, { timestamp });
  }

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
    if (desktopDue ? desktopDue(now) : now - lastSent >= 1000 / videoFormat.fps - 1) {
      let frame: VideoFrame | undefined;
      try {
        timestamp = Math.max(timestamp + 1, Math.round(now * 1000));
        frame = uploadFrame(input);
        target.pushVideo(frame);
        lastSent = now;
        errors = 0;
      } catch (error) {
        if (++errors >= errorLimit) {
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
    if (ready(video)) push(now, video);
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
    async start(target, limit = MAX_CONSECUTIVE_ERRORS) {
      if (sink) throw new Error('frame source already started');
      sink = target;
      lastSent = -Infinity;
      if (__API_BASE__ !== '/avtryon/api') desktopDue = createUploadPacer(videoFormat.fps);
      errors = 0;
      errorLimit = limit;
      const track = video.srcObject instanceof MediaStream ? video.srcObject.getVideoTracks()[0] : undefined;
      if (__API_BASE__ === '/avtryon/api' && track && typeof MediaStreamTrackProcessor === 'function') void readTrack(track);
      else callback = video.requestVideoFrameCallback(send);
    },
    async stop() {
      stop();
    },
  } satisfies RealtimeExternalVideoSource;
}

// The ticket supplies the model. Exercise the actual capture and conversion path before opening its paid session.
export async function prepareFrameSource(
  video: HTMLVideoElement, formatFor: (size: Size) => RealtimeVideoFormat, signal: AbortSignal,
): Promise<RealtimeExternalVideoSource> {
  signal.throwIfAborted();
  let source: RealtimeExternalVideoSource | undefined;
  const pending = new AbortController();
  const timeout = setTimeout(() => pending.abort(new Error('等待摄像头首帧超时')), 5000);
  const cancel = () => pending.abort(signal.reason);
  signal.addEventListener('abort', cancel);
  try {
    return await new Promise<RealtimeExternalVideoSource>((resolve, reject) => {
      pending.signal.addEventListener('abort', () => reject(pending.signal.reason));
      function check(): void {
        if (source || !ready(video)) return;
        try {
          const videoFormat = formatFor({ width: video.videoWidth, height: video.videoHeight });
          const probe = createFrameSource(video, videoFormat);
          source = probe;
          void probe.start({
            videoFormat, isRequestingFrames: true, pushAudio() {},
            pushVideo() { resolve(probe); },
            reportError() { reject(new Error('无法处理摄像头首帧，请重新打开摄像头')); },
          }, 1).catch(reject);
        } catch (error) {
          reject(error);
        }
      }
      video.addEventListener('loadeddata', check, { signal: pending.signal });
      video.addEventListener('resize', check, { signal: pending.signal });
      check();
    });
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
    pending.abort();
    await source?.stop();
  }
}
