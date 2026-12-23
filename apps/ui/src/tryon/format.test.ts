import { describe, expect, it } from 'vitest';
import { createUploadPacer, UPLOAD_FPS, uploadSize } from './format';
import { cameraUploadSize, createFrameSource } from './frame-source';
import { RealtimeVideoFormat } from '@xmaxai/web-sdk';

// x2.1, as supportedVideoFormats('x2.1') reports it.
const X21 = [
  { width: 1920, height: 1080 },
  { width: 1080, height: 1920 },
  { width: 1408, height: 1408 },
  { width: 1152, height: 1536 },
  { width: 1536, height: 1152 },
];

describe('camera upload cadence', () => {
  it('keeps 30 fps desktop input even with jitter, without duplicating a slow source', () => {
    expect(UPLOAD_FPS).toBe(30);
    for (const fps of [16, 24, 30, 60]) {
      const due = createUploadPacer(UPLOAD_FPS);
      const times = Array.from({ length: fps * 10 }, (_, i) => i * 1000 / fps + (i % 2) * 4);
      expect(times.filter(due)).toHaveLength(Math.min(fps, 30) * 10);
    }
  });

  it('samples 24 out of 30 frames without falling to 15 and never catches up in a burst', () => {
    const due = createUploadPacer(24);
    const times = Array.from({ length: 300 }, (_, i) => i * 1000 / 30);
    expect(times.filter(due)).toHaveLength(240);
    expect([15000, 15001, 15002, 15040].filter(due)).toEqual([15000, 15040]);
  });
});

describe('upload size', () => {
  it('submits a physically downscaled frame, not a 1080p buffer with a smaller display size', async () => {
    const input = document.createElement('canvas');
    input.width = 1920;
    input.height = 1080;
    const ctx = input.getContext('2d')!;
    ctx.fillRect(0, 0, 1920, 1080);
    const video = document.createElement('video');
    const stream = input.captureStream(30);
    video.muted = true;
    video.srcObject = stream;
    // A headless browser without a GPU (CI) only presents frames of a video that is in the page and whose source keeps
    // changing, so the video is attached and the canvas is repainted until the first frame arrives.
    document.body.append(video);
    let shade = 0;
    const repaint = setInterval(() => {
      shade = (shade + 40) % 256;
      ctx.fillStyle = `rgb(0, 0, ${shade})`;
      ctx.fillRect(0, 0, 1920, 1080);
    }, 50);
    const videoFormat = new RealtimeVideoFormat({ ...cameraUploadSize(input, X21), fps: 24 });
    const source = createFrameSource(video, videoFormat);
    try {
      await video.play();
      const first = new Promise<number[]>((resolve, reject) => {
        void source.start({
          videoFormat, isRequestingFrames: true, reportError: reject, pushAudio() {},
          pushVideo(frame) { resolve([frame.codedWidth, frame.codedHeight, frame.displayWidth, frame.displayHeight]); },
        }).catch(reject);
      });
      ctx.fillStyle = 'blue';
      ctx.fillRect(0, 0, 1920, 1080);
      expect(await first).toEqual([1280, 720, 1280, 720]);
    } finally {
      clearInterval(repaint);
      await source.stop();
      stream.getTracks().forEach(track => track.stop());
      video.srcObject = null;
      video.remove();
    }
  });

  it.each(['portrait', 'portraitFhd'] as const)('uses the actual desktop crop budget for %s', orientation => {
    for (const [width, height, uploadWidth, uploadHeight] of [
      [640, 360, 200, 360], [1280, 720, 404, 720],
      [1920, 1080, 604, 1080], [2560, 1440, 720, 1280], [3840, 2160, 720, 1280],
      [1080, 1920, 720, 1280], [606, 1080, 606, 1076],
    ] as const) {
      expect(cameraUploadSize({ width, height }, X21, orientation)).toEqual({ width: uploadWidth, height: uploadHeight });
    }
  });

  it('keeps the existing landscape and classic budgets', () => {
    const hd = { width: 1920, height: 1080 };
    expect(cameraUploadSize(hd, X21, 'landscape')).toEqual({ width: 1280, height: 720 });
    expect(cameraUploadSize(hd, X21, 'landscapeFhd')).toEqual({ width: 1280, height: 720 });
    expect(cameraUploadSize(hd, X21, 'classic')).toEqual({ width: 960, height: 720 });
    expect(cameraUploadSize({ width: 1920, height: 1440 }, X21, 'landscape')).toEqual({ width: 960, height: 720 });
    expect(cameraUploadSize({ width: 640, height: 480 }, X21, 'landscape')).toEqual({ width: 640, height: 480 });
  });
  it('a 720p laptop camera goes as it is', () => expect(uploadSize({ width: 1280, height: 720 }, X21)).toEqual({ width: 1280, height: 720 }));
  it('a 4K camera is scaled into 1920x1080', () => expect(uploadSize({ width: 3840, height: 2160 }, X21)).toEqual({ width: 1920, height: 1080 }));
  it('4:3 picks the 4:3 format', () => expect(uploadSize({ width: 2048, height: 1536 }, X21)).toEqual({ width: 1536, height: 1152 }));
  it('portrait picks portrait', () => expect(uploadSize({ width: 1080, height: 1920 }, X21)).toEqual({ width: 1080, height: 1920 }));
  it('odd sizes become even', () => expect(uploadSize({ width: 641, height: 361 }, X21)).toEqual({ width: 640, height: 360 }));
});
