import { describe, expect, it, vi } from 'vitest';
import { configureCamera, monitorCamera } from './quality';

type Mode = readonly [number, number, number];

function device(modes: Mode[], controls: object = {}) {
  const stream = document.createElement('canvas').captureStream();
  const track = stream.getVideoTracks()[0]!;
  let [width, height, frameRate] = modes[0]!;
  const caps = {
    width: { max: Math.max(...modes.map(mode => mode[0])) },
    height: { max: Math.max(...modes.map(mode => mode[1])) },
    frameRate: { max: Math.max(...modes.map(mode => mode[2])) },
    resizeMode: ['none', 'crop-and-scale'], ...controls,
  };
  vi.spyOn(track, 'getCapabilities').mockReturnValue(caps);
  vi.spyOn(track, 'getSettings').mockImplementation(() => ({ width, height, frameRate, resizeMode: 'none' }));
  const apply = vi.spyOn(track, 'applyConstraints').mockImplementation(async constraints => {
    if (constraints?.advanced) throw new DOMException('control unavailable', 'NotSupportedError');
    const desired = constraints?.width;
    const vertical = constraints?.height;
    const rate = constraints?.frameRate;
    if (typeof desired !== 'object' || typeof vertical !== 'object' || typeof rate !== 'object') throw new Error('missing mode');
    const mode = modes.find(([wide, high, fps]) => wide === desired.exact && high === vertical.exact && fps >= (rate.min ?? 0));
    if (!mode) throw new DOMException('mode unavailable', 'OverconstrainedError');
    [width, height, frameRate] = mode;
  });
  return { track, apply };
}

const hd: Mode = [1280, 720, 30];
const full: Mode = [1920, 1080, 30];
const quad: Mode = [2560, 1440, 30];
const ultra: Mode = [3840, 2160, 30];

describe('native capture modes', () => {
  it('compares only requested and delivered video fields without device identifiers', async () => {
    const { track } = device([hd]);
    const requested = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { min: 24, ideal: 30 } };
    vi.spyOn(track, 'getConstraints').mockReturnValue({ ...requested, deviceId: 'private' });
    vi.mocked(track.getSettings).mockReturnValue({ width: 1280, height: 720, frameRate: 30, deviceId: 'private', groupId: 'private' });
    const info = vi.spyOn(console, 'info');
    try {
      await configureCamera(track, () => true);
      expect(info.mock.calls).toEqual([['camera opened', {
        requested: { ...requested, resizeMode: 'not requested' },
        actual: { width: 1280, height: 720, frameRate: 30, resizeMode: 'not reported' },
      }]]);
    } finally {
      info.mockRestore();
      track.stop();
    }
  });

  it.each([
    ['720p only', [hd], 'landscape', hd],
    ['1080p', [hd, full], 'landscape', full],
    ['landscape avoids unnecessary 4K', [hd, full, ultra], 'landscape', full],
    ['4K for vertical crop', [full, ultra], 'portrait', ultra],
    ['portrait camera', [[720, 1280, 30], [1080, 1920, 30]], 'portrait', [1080, 1920, 30]],
    ['15fps 4K', [full, [2560, 1440, 30], [3840, 2160, 15]], 'portrait', [2560, 1440, 30]],
    ['15fps 1080p', [hd, [1920, 1080, 15]], 'landscape', hd],
    ['30fps before 24fps', [hd, [1920, 1080, 24]], 'landscape', hd],
    ['24fps minimum', [[1280, 720, 24], [1920, 1080, 24]], 'landscape', [1920, 1080, 24]],
  ] as const)('%s', async (_name, modes, orientation, expected) => {
    const { track, apply } = device([...modes]);
    await configureCamera(track, () => true, orientation);
    const [width, height, frameRate] = expected;
    expect(track.getSettings()).toMatchObject({ width, height, frameRate });
    for (const [constraints] of apply.mock.calls) expect(constraints).toMatchObject({ resizeMode: { exact: 'none' } });
    track.stop();
  });

  it('tries the ladder without capability ranges and does not force unsupported controls', async () => {
    const { track, apply } = device([hd, full]);
    Object.defineProperty(track, 'getCapabilities', { value: undefined });
    await configureCamera(track, () => true, 'landscape');
    expect(track.getSettings().width).toBe(1920);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]?.[0]).not.toHaveProperty('resizeMode');
    track.stop();
  });

  it('checks actual settings even after a successful constraint request', async () => {
    const { track, apply } = device([hd, full, ultra]);
    apply.mockResolvedValueOnce(undefined);
    await configureCamera(track, () => true, 'portrait');
    expect(track.getSettings().width).toBe(1920);
    track.stop();
  });

  it('keeps working when advertised continuous modes cannot be enabled', async () => {
    const { track, apply } = device([hd], { focusMode: ['continuous'], exposureMode: ['manual'], whiteBalanceMode: ['continuous'] });
    await configureCamera(track, () => true);
    expect(apply).toHaveBeenCalledWith({ advanced: [{ focusMode: 'continuous' }, { whiteBalanceMode: 'continuous' }] });
    expect(track.readyState).toBe('live');
    track.stop();
  });
});

function cadence(...modes: Mode[]) {
  const { track, apply } = device(modes);
  const video = document.createElement('video');
  Object.defineProperty(video, 'paused', { value: false });
  let id = 0;
  const request = vi.spyOn(video, 'requestVideoFrameCallback').mockImplementation(() => ++id);
  const cancel = vi.spyOn(video, 'cancelVideoFrameCallback');
  const stop = monitorCamera(video, track);
  let count = 0;
  let time = 0;
  function advance(frames: number, elapsed = 1000) {
    count += frames;
    time += elapsed;
    request.mock.calls.at(-1)![0](time, {
      presentationTime: time, presentedFrames: count, mediaTime: time / 1000, expectedDisplayTime: time, width: 1920, height: 1080,
    });
  }
  return { track, apply, request, cancel, stop, advance };
}

describe('capture cadence', () => {
  it('resets at 24 fps and counts long stalls toward three continuous seconds', async () => {
    const { track, apply, request, stop, advance } = cadence(full, hd);
    for (const fps of [30, 20, 20, 24, 20, 20]) advance(fps);
    expect(apply).not.toHaveBeenCalled();
    advance(1, 1500);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(track.getSettings().width).toBe(1280);
    expect(request).toHaveBeenCalledTimes(7);
    advance(1, 4000);
    expect(apply).toHaveBeenCalledTimes(1);
    stop();
    track.stop();
  });

  it('restarts sampling at each actual mode and stops at 720p', async () => {
    const { track, apply, request, stop, advance } = cadence(ultra, quad, full, hd, [640, 360, 30]);
    for (const [index, mode] of [quad, full, hd].entries()) {
      for (const fps of [30, 20, 20]) advance(fps);
      expect(apply).toHaveBeenCalledTimes(index);
      advance(20);
      expect(request).toHaveBeenCalledTimes(4 * (index + 1));
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(track.getSettings()).toMatchObject({ width: mode[0], height: mode[1] });
    }
    expect(apply).toHaveBeenCalledTimes(3);
    expect(request).toHaveBeenCalledTimes(12);
    stop();
    track.stop();
  });

  it('does not start below the floor or retry unsupported lower modes', async () => {
    const lowest = cadence(hd, [640, 480, 30]);
    expect(lowest.request).not.toHaveBeenCalled();
    lowest.stop();
    lowest.track.stop();
    const { track, request, stop, advance } = cadence(full);
    for (const fps of [30, 20, 20, 20]) advance(fps);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(request).toHaveBeenCalledTimes(4);
    expect(track.getSettings().width).toBe(1920);
    stop();
    track.stop();
  });

  it('cancels the pending frame on switch and ignores its stale callback', () => {
    const { track, apply, request, cancel, stop, advance } = cadence(full, hd);
    for (const fps of [30, 20, 20]) advance(fps);
    stop();
    expect(cancel).toHaveBeenCalledWith(4);
    advance(1, 3000);
    expect(apply).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(4);
    track.stop();
  });

  it('cannot overlap mode changes or rearm a closed monitor after applyConstraints resolves', async () => {
    const { track, apply, request, stop, advance } = cadence(ultra, quad, full, hd);
    for (const fps of [30, 20, 20, 20]) advance(fps);
    advance(1, 3000);
    stop();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(4);
    track.stop();
  });
});
