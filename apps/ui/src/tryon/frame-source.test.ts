import { RealtimeVideoFormat, XmaxClient } from '@xmaxai/web-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computed } from 'vue';
import type { Size } from './format';
import { cameraUploadSize, prepareFrameSource } from './frame-source';
import { openXmaxLink } from './link';
import { createTryon } from './tryon';

vi.mock(import('@xmaxai/web-sdk'), async original => ({ ...await original(), XmaxClient: vi.fn() }));

declare const MediaStreamTrackGenerator: {
  new(options: { kind: 'video' }): MediaStreamTrack & { writable: WritableStream<VideoFrame> };
};

const formatFor = (size: Size) => new RealtimeVideoFormat({
  ...cameraUploadSize(size, [{ width: 1280, height: 720 }, { width: 720, height: 1280 }]), fps: 24,
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('camera upload', () => {
  it.each([
    { width: 320, height: 180, rotation: 0, offscreen: true },
    { width: 180, height: 320, rotation: 0, offscreen: true },
    { width: 320, height: 180, rotation: 90, offscreen: true },
    { width: 320, height: 180, rotation: 270, offscreen: false },
    { width: 1920, height: 1080, rotation: 90, offscreen: true },
  ])('sends upright pixels for $width × $height rotated $rotation°, offscreen=$offscreen', async ({ width, height, rotation, offscreen }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'red';
    ctx.fillRect(0, 0, width / 2, height);
    ctx.fillStyle = 'blue';
    ctx.fillRect(width / 2, 0, width / 2, height);
    const track = new MediaStreamTrackGenerator({ kind: 'video' });
    const writer = track.writable.getWriter();
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = new MediaStream([track]);
    document.body.append(video);
    const timer = setInterval(() => {
      const init = { timestamp: Math.round(performance.now() * 1000), rotation };
      void writer.write(new VideoFrame(canvas, init));
    }, 45);
    if (!offscreen) vi.stubGlobal('OffscreenCanvas', undefined);
    const pending = prepareFrameSource(video, formatFor, new AbortController().signal);
    try {
      await video.play();
      const source = await pending;
      const expected = rotation ? [Math.min(height, 720), Math.min(width, 1280)] : [width, height];
      expect([video.videoWidth, video.videoHeight]).toEqual(rotation ? [height, width] : [width, height]);
      const output = document.createElement('canvas').getContext('2d')!;
      try {
        let sent: VideoFrame | undefined;
        const dimensions = await new Promise<number[]>((resolve, reject) => {
          void source.start({
            videoFormat: source.videoFormat, isRequestingFrames: true, reportError: reject, pushAudio() {},
            pushVideo(frame) {
              sent = frame;
              output.drawImage(frame, 0, 0, 40, 40);
              resolve([frame.codedWidth, frame.codedHeight, frame.displayWidth, frame.displayHeight]);
            },
          }).catch(reject);
        });
        expect(dimensions).toEqual([...expected, ...expected]);
        expect(sent?.codedWidth).toBe(0);
        const red = (x: number, y: number) => output.getImageData(x, y, 1, 1).data[0]! > 200;
        expect([red(10, 10), red(30, 10), red(10, 30), red(30, 30)]).toEqual(
          rotation === 90 ? [true, true, false, false] : rotation === 270 ? [false, false, true, true] : [true, false, true, false],
        );
      } finally {
        await source.stop();
      }
    } finally {
      clearInterval(timer);
      await writer.close();
      track.stop();
      video.srcObject = null;
      video.remove();
    }
  });

  it('does not choose a format from a zero-sized preview and removes listeners on timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const video = document.createElement('video');
    const format = vi.fn(formatFor);
    const pending = prepareFrameSource(video, format, new AbortController().signal);
    video.dispatchEvent(new Event('loadeddata'));
    vi.advanceTimersByTime(5000);
    await expect(pending).rejects.toThrow('超时');
    readyPreview(video);
    video.dispatchEvent(new Event('resize'));
    expect(format).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels a stalled probe on stop without creating a client', async () => {
    const video = document.createElement('video');
    readyPreview(video);
    const cancel = vi.spyOn(video, 'cancelVideoFrameCallback');
    const { tryon, start } = session(video);
    const pending = start();
    await vi.waitFor(() => expect(video.requestVideoFrameCallback).toHaveBeenCalledOnce());
    expect(tryon.phase.value).toBe('prepare');
    tryon.stop();
    await pending;
    expect(cancel).toHaveBeenCalledWith(17);
    expect(tryon.status.value.kind).toBe('off');
    expect(XmaxClient).not.toHaveBeenCalled();
  });

  it('does not create a client or session if the first frame cannot be constructed', async () => {
    const video = document.createElement('video');
    const frame = readyPreview(video);
    const { tryon, start } = session(video);
    const pending = start();
    await vi.waitFor(() => expect(frame).toHaveBeenCalledOnce());
    // A presentation callback without any decoded pixels makes the real VideoFrame constructor fail.
    frame.mock.calls[0]![0](10, { expectedDisplayTime: 10, height: 180, mediaTime: 0, presentationTime: 10, presentedFrames: 1, width: 320 });
    await pending;
    expect(tryon.status.value).toMatchObject({ kind: 'failed', message: expect.stringContaining('摄像头首帧') });
    expect(XmaxClient).not.toHaveBeenCalled();
  });
});

function readyPreview(video: HTMLVideoElement) {
  vi.spyOn(video, 'readyState', 'get').mockReturnValue(2);
  vi.spyOn(video, 'videoWidth', 'get').mockReturnValue(320);
  vi.spyOn(video, 'videoHeight', 'get').mockReturnValue(180);
  return vi.spyOn(video, 'requestVideoFrameCallback').mockReturnValue(17);
}

function session(video: HTMLVideoElement) {
  const tryon = createTryon({
    api: { ticket: async () => ({ ticket: 'test', expiresAt: 0, model: 'x2.1' }) },
    camera: { status: computed(() => ({ kind: 'on', stream: new MediaStream(), deviceId: 'mock', label: 'mock' })) },
    cameraVideo: video, openLink: openXmaxLink,
  });
  return { tryon, start: () => tryon.start({ kind: 'garment', key: 'g', name: 'coat', url: 'mock' }) };
}
