import { RealtimeVideoFormat, supportedVideoFormats } from '@xmaxai/web-sdk';
import { expect, it, vi } from 'vitest';
import { cameraUploadSize, prepareFrameSource } from './frame-source';

vi.mock(import('../orientation'), async (original): Promise<typeof import('../orientation')> => ({
  ...await original(), ORIENTATION: 'portrait',
}));

declare const MediaStreamTrackGenerator: {
  new(options: { kind: 'video' }): MediaStreamTrack & { writable: WritableStream<VideoFrame> };
};

it('keeps a shrinking native portrait picture unscaled and fills the same canvas again on recovery', async () => {
  const input = document.createElement('canvas');
  const paint = input.getContext('2d')!;
  const render = (width: number, height: number, color: string) => {
    input.width = width;
    input.height = height;
    paint.fillStyle = color;
    paint.fillRect(0, 0, width, height);
    const side = width / 3;
    paint.fillStyle = 'white';
    paint.fillRect((width - side) / 2, (height - side) / 2, side, side);
  };
  const video = document.createElement('video');
  const track = new MediaStreamTrackGenerator({ kind: 'video' });
  const writer = track.writable.getWriter();
  video.muted = true;
  video.srcObject = new MediaStream([track]);
  document.body.append(video);
  render(1080, 1920, 'red');
  const timer = setInterval(() => {
    if ((writer.desiredSize ?? 0) > 0) void writer.write(new VideoFrame(input, { timestamp: Math.round(performance.now() * 1000) }));
  }, 40);
  const output = new OffscreenCanvas(720, 1280).getContext('2d')!;
  const corner = () => [...output.getImageData(10, 10, 1, 1).data];
  const whitePixels = (x: number, y: number, width: number, height: number) =>
    output.getImageData(x, y, width, height).data.filter((red, i, rgba) => i % 4 === 0 && red > 230 && rgba[i + 1]! > 230 && rgba[i + 2]! > 230).length;
  const subject = () => [whitePixels(0, 640, 720, 1), whitePixels(360, 0, 1, 1280)];
  try {
    await video.play();
    const source = await prepareFrameSource(video, size => new RealtimeVideoFormat({
      ...cameraUploadSize(size, supportedVideoFormats('x2.1')), fps: 30,
    }), new AbortController().signal);
    expect([source.videoFormat.width, source.videoFormat.height]).toEqual([720, 1280]);
    let size: number[] | undefined;
    const errors: Error[] = [];
    try {
      await source.start({
        videoFormat: source.videoFormat, isRequestingFrames: true, pushAudio() {}, reportError: error => errors.push(error),
        pushVideo(frame) {
          size = [frame.codedWidth, frame.codedHeight, frame.displayWidth, frame.displayHeight];
          output.drawImage(frame, 0, 0);
        },
      });
      await vi.waitFor(() => expect(corner()[0]).toBeGreaterThan(230));
      expect(subject()).toEqual([240, 240]);
      render(360, 640, 'red');
      await vi.waitFor(() => {
        expect(video.videoWidth).toBe(360);
        expect(corner()).toEqual([0, 0, 0, 255]);
        expect(subject()).toEqual([120, 120]);
      });
      expect([...output.getImageData(180, 320, 1, 1).data]).toEqual([255, 0, 0, 255]);
      render(1080, 1920, 'blue');
      await vi.waitFor(() => {
        expect(video.videoWidth).toBe(1080);
        expect(corner()[2]).toBeGreaterThan(230);
        expect(subject()).toEqual([240, 240]);
      });
      expect(size).toEqual([720, 1280, 720, 1280]);
      expect(errors).toEqual([]);
    } finally { await source.stop(); }
  } finally {
    clearInterval(timer);
    await writer.close();
    track.stop();
    video.remove();
  }
});
