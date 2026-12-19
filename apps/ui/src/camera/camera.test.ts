import { describe, expect, it, vi } from 'vitest';
import { createCamera, type CameraStatus } from './camera';

type FakeDevice = { readonly deviceId: string; readonly label: string };

function fakeStream(device: FakeDevice): MediaStream {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 36;
  canvas.getContext('2d')!.fillRect(0, 0, 64, 36);
  const stream = canvas.captureStream(1);
  const track = stream.getVideoTracks()[0]!;
  Object.defineProperty(track, 'label', { value: device.label });
  Object.defineProperty(track, 'getSettings', { value: () => ({ deviceId: device.deviceId, width: 1280, height: 720, frameRate: 30 }) });
  return stream;
}

const INTEGRATED = { deviceId: 'cam-1', label: 'Integrated Camera' };
const USB = { deviceId: 'cam-2', label: 'USB Camera' };
const OWN = { deviceId: 'own', label: 'avtryon Camera' };

function setup(installed: FakeDevice[] = [INTEGRATED, USB], fail?: string) {
  const streams: MediaStream[] = [];
  let hold: Promise<void> = Promise.resolve();
  const getUserMedia = vi.fn(async (constraints?: MediaStreamConstraints) => {
    await hold;
    if (fail) throw new DOMException('fake', fail);
    const wanted = ((constraints?.video as MediaTrackConstraints | undefined)?.deviceId as { exact?: string } | undefined)?.exact;
    const device = wanted ? installed.find((d) => d.deviceId === wanted) : installed[0];
    if (!device) throw new DOMException('no such camera', 'OverconstrainedError');
    const stream = fakeStream(device);
    streams.push(stream);
    return stream;
  });
  const enumerateDevices = vi.fn(async () =>
    [...installed.map((d) => ({ ...d, kind: 'videoinput', groupId: '' })), { deviceId: 'mic', label: 'Mic', kind: 'audioinput', groupId: '' }] as MediaDeviceInfo[]);
  const camera = createCamera(() => ({ getUserMedia, enumerateDevices }));
  const holdNext = () => {
    let release = () => {};
    hold = new Promise((resolve) => (release = resolve));
    return release;
  };
  return { camera, getUserMedia, streams, holdNext };
}

const live = (stream: MediaStream) => stream.getTracks().every((track) => track.readyState === 'live');
const kind = (status: CameraStatus) => status.kind;

describe('camera', () => {
  it('mobile switches facing without requesting audio, releasing the previous stream first', async () => {
    const { camera, getUserMedia, streams } = setup();
    await camera.open(undefined, 'user');
    expect(getUserMedia.mock.calls[0]?.[0]).toMatchObject({ audio: false, video: { facingMode: { ideal: 'user' } } });
    await camera.open(undefined, 'environment');
    expect(getUserMedia.mock.calls[1]?.[0]).toMatchObject({ audio: false, video: { facingMode: { exact: 'environment' } } });
    expect(live(streams[0]!)).toBe(false);
    camera.close();
    expect(live(streams[1]!)).toBe(false);
  });

  it('opens the chosen camera, video only, and stops every track on close', async () => {
    const { camera, getUserMedia, streams } = setup();
    await camera.open('cam-2');
    expect(getUserMedia.mock.calls[0]?.[0]).toMatchObject({
      audio: false,
      video: { deviceId: { exact: 'cam-2' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
    });
    expect(camera.status.value).toMatchObject({ kind: 'on', deviceId: 'cam-2', label: 'USB Camera' });
    camera.close();
    expect(live(streams[0]!)).toBe(false);
    expect(kind(camera.status.value)).toBe('off');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it.each(['OverconstrainedError', 'ConstraintNotSatisfiedError'])('falls back from 1080p to 720p on %s while keeping 30 fps', async (name) => {
    const { camera, getUserMedia } = setup();
    getUserMedia.mockRejectedValueOnce(new DOMException('resolution', name));
    await camera.open('cam-2');
    expect(camera.status.value).toMatchObject({ kind: 'on', label: 'USB Camera' });
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    const common = { deviceId: { exact: 'cam-2' }, frameRate: { min: 24, ideal: 30 } };
    expect(getUserMedia).toHaveBeenNthCalledWith(1, {
      audio: false, video: { ...common, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
    expect(getUserMedia).toHaveBeenNthCalledWith(2, {
      audio: false, video: { ...common, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    camera.close();
  });

  it('keeps the chosen device when both preferred sizes fail', async () => {
    const { camera, getUserMedia } = setup();
    const failure = new DOMException('resolution', 'OverconstrainedError');
    getUserMedia.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure);
    await camera.open('cam-2');
    expect(getUserMedia).toHaveBeenNthCalledWith(3, { audio: false, video: { deviceId: { exact: 'cam-2' } } });
    expect(camera.status.value.kind).toBe('on');
    camera.close();
  });

  it('does not retry a rejected resolution after close', async () => {
    const { camera, getUserMedia, holdNext } = setup([INTEGRATED], 'OverconstrainedError');
    const release = holdNext();
    const opening = camera.open('cam-1');
    camera.close();
    release();
    await opening;
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(camera.status.value.kind).toBe('off');
  });

  it('a stream that arrives after close is stopped and not kept', async () => {
    const { camera, streams, holdNext } = setup();
    const release = holdNext();
    const opening = camera.open();
    expect(kind(camera.status.value)).toBe('opening');
    camera.close();
    release();
    await opening;
    expect(live(streams[0]!)).toBe(false);
    expect(kind(camera.status.value)).toBe('off');
  });

  it('opening another camera stops the one before', async () => {
    const { camera, streams } = setup();
    await camera.open('cam-1');
    await camera.open('cam-2');
    expect(live(streams[0]!)).toBe(false);
    expect(camera.status.value).toMatchObject({ kind: 'on', stream: streams[1] });
  });

  it('never keeps avtryon Camera as input: the default being our own camera falls through to another', async () => {
    const { camera, streams } = setup([OWN, INTEGRATED]);
    await camera.open();
    expect(live(streams[0]!)).toBe(false);
    expect(camera.status.value).toMatchObject({ kind: 'on', label: 'Integrated Camera' });
  });

  it('with only avtryon Camera installed there is no camera to open', async () => {
    const { camera, streams } = setup([OWN]);
    await camera.open();
    expect(live(streams[0]!)).toBe(false);
    expect(camera.status.value).toEqual({ kind: 'failed', reason: 'notFound' });
  });

  it('lists video inputs without avtryon Camera', async () => {
    const { camera } = setup([OWN, INTEGRATED, USB]);
    expect((await camera.devices()).map((d) => d.label)).toEqual(['Integrated Camera', 'USB Camera']);
  });

  it('a remembered camera that is gone falls back to the default', async () => {
    const { camera } = setup();
    await camera.open('unplugged');
    expect(camera.status.value).toMatchObject({ kind: 'on', label: 'Integrated Camera' });
  });

  it.each([
    ['NotAllowedError', 'denied'],
    ['NotReadableError', 'busy'],
    ['NotFoundError', 'notFound'],
    ['TypeError', 'other'],
  ])('%s ends in failed: %s', async (name, reason) => {
    const { camera, getUserMedia } = setup([INTEGRATED], name);
    await camera.open();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(camera.status.value).toEqual({ kind: 'failed', reason });
  });

  it('a track that ends on its own (unplugged) is lost', async () => {
    const { camera, streams } = setup();
    await camera.open();
    streams[0]!.getVideoTracks()[0]!.dispatchEvent(new Event('ended'));
    expect(camera.status.value).toEqual({ kind: 'lost', label: 'Integrated Camera' });
    expect(live(streams[0]!)).toBe(false);
  });

});
