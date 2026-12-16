import { describe, expect, it, vi } from 'vitest';
import { CONSENT_ITEMS, createConsent } from '../consent/consent';
import { memoryStorage } from '../consent/memory-storage';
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
  Object.defineProperty(track, 'getSettings', { value: () => ({ deviceId: device.deviceId }) });
  return stream;
}

const INTEGRATED = { deviceId: 'cam-1', label: 'Integrated Camera' };
const USB = { deviceId: 'cam-2', label: 'USB Camera' };
const OWN = { deviceId: 'own', label: 'avtryon Camera' };

function setup(installed: FakeDevice[] = [INTEGRATED, USB], fail?: string) {
  const consent = createConsent(memoryStorage(), 'v1');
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
  const camera = createCamera(consent, () => ({ getUserMedia, enumerateDevices }));
  const holdNext = () => {
    let release = () => {};
    hold = new Promise((resolve) => (release = resolve));
    return release;
  };
  return { consent, camera, getUserMedia, streams, holdNext, grant: () => consent.accept(CONSENT_ITEMS) };
}

const live = (stream: MediaStream) => stream.getTracks().every((track) => track.readyState === 'live');
const kind = (status: CameraStatus) => status.kind;

describe('camera', () => {
  it('never asks for the camera before consent', async () => {
    const { camera, getUserMedia } = setup();
    await expect(camera.open({ version: 'v1' })).rejects.toThrow('camera needs current consent');
    expect(getUserMedia).toHaveBeenCalledTimes(0);
  });

  it('refuses a look-alike grant even after consent', async () => {
    const { camera, getUserMedia, grant } = setup();
    grant();
    await expect(camera.open({ version: 'v1' })).rejects.toThrow('camera needs current consent');
    expect(getUserMedia).toHaveBeenCalledTimes(0);
  });

  it('opens the chosen camera, video only, and stops every track on revoke', async () => {
    const { consent, camera, getUserMedia, streams, grant } = setup();
    const g = grant();
    await camera.open(g, 'cam-2');
    expect(getUserMedia.mock.calls[0]?.[0]).toMatchObject({ audio: false, video: { deviceId: { exact: 'cam-2' } } });
    expect(camera.status.value).toMatchObject({ kind: 'on', deviceId: 'cam-2', label: 'USB Camera' });
    consent.revoke();
    expect(live(streams[0]!)).toBe(false);
    expect(kind(camera.status.value)).toBe('off');
    await expect(camera.open(g)).rejects.toThrow('camera needs current consent');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('a stream that arrives after revoke is stopped and not kept', async () => {
    const { consent, camera, streams, holdNext, grant } = setup();
    const g = grant();
    const release = holdNext();
    const opening = camera.open(g);
    expect(kind(camera.status.value)).toBe('opening');
    consent.revoke();
    release();
    await opening;
    expect(live(streams[0]!)).toBe(false);
    expect(kind(camera.status.value)).toBe('off');
  });

  it('opening another camera stops the one before', async () => {
    const { camera, streams, grant } = setup();
    const g = grant();
    await camera.open(g, 'cam-1');
    await camera.open(g, 'cam-2');
    expect(live(streams[0]!)).toBe(false);
    expect(camera.status.value).toMatchObject({ kind: 'on', stream: streams[1] });
  });

  it('never keeps avtryon Camera as input: the default being our own camera falls through to another', async () => {
    const { camera, streams, grant } = setup([OWN, INTEGRATED]);
    await camera.open(grant());
    expect(live(streams[0]!)).toBe(false);
    expect(camera.status.value).toMatchObject({ kind: 'on', label: 'Integrated Camera' });
  });

  it('with only avtryon Camera installed there is no camera to open', async () => {
    const { camera, streams, grant } = setup([OWN]);
    await camera.open(grant());
    expect(live(streams[0]!)).toBe(false);
    expect(camera.status.value).toEqual({ kind: 'failed', reason: 'notFound' });
  });

  it('lists video inputs without avtryon Camera', async () => {
    const { camera } = setup([OWN, INTEGRATED, USB]);
    expect((await camera.devices()).map((d) => d.label)).toEqual(['Integrated Camera', 'USB Camera']);
  });

  it('a remembered camera that is gone falls back to the default', async () => {
    const { camera, grant } = setup();
    await camera.open(grant(), 'unplugged');
    expect(camera.status.value).toMatchObject({ kind: 'on', label: 'Integrated Camera' });
  });

  it.each([
    ['NotAllowedError', 'denied'],
    ['NotReadableError', 'busy'],
    ['NotFoundError', 'notFound'],
    ['TypeError', 'other'],
  ])('%s ends in failed: %s', async (name, reason) => {
    const { camera, grant } = setup([INTEGRATED], name);
    await camera.open(grant());
    expect(camera.status.value).toEqual({ kind: 'failed', reason });
  });

  it('a track that ends on its own (unplugged) is lost', async () => {
    const { camera, streams, grant } = setup();
    await camera.open(grant());
    streams[0]!.getVideoTracks()[0]!.dispatchEvent(new Event('ended'));
    expect(camera.status.value).toEqual({ kind: 'lost', label: 'Integrated Camera' });
    expect(live(streams[0]!)).toBe(false);
  });

  it('consenting again issues a new grant; the old one stays dead', async () => {
    const { consent, camera, getUserMedia } = setup();
    const first = consent.accept(CONSENT_ITEMS);
    consent.revoke();
    const second = consent.accept(CONSENT_ITEMS);
    await expect(camera.open(first)).rejects.toThrow('camera needs current consent');
    await camera.open(second);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });
});
