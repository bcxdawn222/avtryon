import { describe, expect, it, vi } from 'vitest';
import { CONSENT_ITEMS, createConsent } from '../consent/consent';
import { memoryStorage } from '../consent/memory-storage';
import { createCamera } from './camera';

function fakeStream(): MediaStream {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 36;
  canvas.getContext('2d')!.fillRect(0, 0, 64, 36);
  return canvas.captureStream(1);
}

function setup() {
  const consent = createConsent(memoryStorage(), 'v1');
  const streams: MediaStream[] = [];
  let hold: Promise<void> = Promise.resolve();
  const getUserMedia = vi.fn(async (_constraints?: MediaStreamConstraints) => {
    await hold;
    const stream = fakeStream();
    streams.push(stream);
    return stream;
  });
  const camera = createCamera(consent, () => ({ getUserMedia }));
  const holdNext = () => {
    let release = () => {};
    hold = new Promise((resolve) => (release = resolve));
    return release;
  };
  return { consent, camera, getUserMedia, streams, holdNext };
}

const live = (stream: MediaStream) => stream.getTracks().every((track) => track.readyState === 'live');

describe('camera', () => {
  it('never asks for the camera before consent', async () => {
    const { camera, getUserMedia } = setup();
    await expect(camera.open({ version: 'v1' })).rejects.toThrow('camera needs current consent');
    expect(getUserMedia).toHaveBeenCalledTimes(0);
  });

  it('refuses a look-alike grant even after consent', async () => {
    const { consent, camera, getUserMedia } = setup();
    consent.accept(CONSENT_ITEMS);
    await expect(camera.open({ version: 'v1' })).rejects.toThrow('camera needs current consent');
    expect(getUserMedia).toHaveBeenCalledTimes(0);
  });

  it('opens with the grant and stops every track on revoke', async () => {
    const { consent, camera, getUserMedia, streams } = setup();
    const grant = consent.accept(CONSENT_ITEMS);
    await camera.open(grant, 'cam-1');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getUserMedia.mock.calls[0]?.[0]).toMatchObject({ audio: false, video: { deviceId: { exact: 'cam-1' } } });
    expect(live(streams[0]!)).toBe(true);
    consent.revoke();
    expect(live(streams[0]!)).toBe(false);
    expect(camera.stream.value).toBeNull();
    await expect(camera.open(grant)).rejects.toThrow('camera needs current consent');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('a stream that arrives after revoke is stopped and not kept', async () => {
    const { consent, camera, streams, holdNext } = setup();
    const grant = consent.accept(CONSENT_ITEMS);
    const release = holdNext();
    const opening = camera.open(grant);
    consent.revoke();
    release();
    await expect(opening).rejects.toThrow('camera closed while opening');
    expect(live(streams[0]!)).toBe(false);
    expect(camera.stream.value).toBeNull();
  });

  it('opening another camera stops the one before', async () => {
    const { consent, camera, streams } = setup();
    const grant = consent.accept(CONSENT_ITEMS);
    await camera.open(grant, 'cam-1');
    await camera.open(grant, 'cam-2');
    expect(live(streams[0]!)).toBe(false);
    expect(camera.stream.value).toBe(streams[1]);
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
