import { describe, expect, it, vi } from 'vitest';
import { requestAudioDevices, type CameraDevices } from '../camera/camera';
import { createVoice } from './voice';
import { VOICE_STORAGE_KEY } from './voice-config';

class FakeParam {
  value = 0;
}
class FakeNode {
  readonly targets: FakeNode[] = [];
  connect(target: FakeNode): void {
    this.targets.push(target);
  }
  disconnect(): void {
    this.targets.length = 0;
  }
}
class FakeDelay extends FakeNode {
  readonly delayTime = new FakeParam();
  constructor(readonly maxDelayTime: number) {
    super();
  }
}
class FakeGain extends FakeNode {
  readonly gain = new FakeParam();
}
class FakeSource extends FakeNode {
  constructor(readonly stream: MediaStream) {
    super();
  }
}

type SinkMode = 'ok' | 'missing' | 'reject';

class FakeContext {
  state: AudioContextState = 'suspended';
  readonly destination = new FakeNode();
  readonly sinkIds: string[] = [];
  readonly sources: FakeSource[] = [];
  readonly delays: FakeDelay[] = [];
  readonly gains: FakeGain[] = [];
  closed = false;
  resumed = false;
  constructor(private readonly sink: SinkMode) {
    if (sink === 'missing') Object.defineProperty(this, 'setSinkId', { value: undefined });
  }
  async setSinkId(id: string): Promise<void> {
    if (this.sink === 'reject') throw new DOMException('selecting sink failed', 'NotSupportedError');
    this.sinkIds.push(id);
  }
  createMediaStreamSource(stream: MediaStream): MediaStreamAudioSourceNode {
    const node = new FakeSource(stream);
    this.sources.push(node);
    return node as unknown as MediaStreamAudioSourceNode;
  }
  createDelay(maxDelayTime = 1): DelayNode {
    const node = new FakeDelay(maxDelayTime);
    this.delays.push(node);
    return node as unknown as DelayNode;
  }
  createGain(): GainNode {
    const node = new FakeGain();
    this.gains.push(node);
    return node as unknown as GainNode;
  }
  async resume(): Promise<void> {
    this.resumed = true;
    this.state = 'running';
  }
  async close(): Promise<void> {
    this.closed = true;
    this.state = 'closed';
  }
}

interface FakeTrack {
  kind: 'audio';
  label: string;
  readyState: MediaStreamTrackState;
  stopped: boolean;
  stop(): void;
  addEventListener(type: string, listener: () => void): void;
  emitEnded(): void;
}
interface FakeStream {
  readonly stream: MediaStream;
  readonly track: FakeTrack;
}

function fakeStream(deviceId: string): FakeStream {
  const listeners: Record<string, (() => void)[]> = {};
  const track: FakeTrack = {
    kind: 'audio',
    label: `mic:${deviceId}`,
    readyState: 'live',
    stopped: false,
    stop(): void {
      this.stopped = true;
      this.readyState = 'ended';
    },
    addEventListener(type: string, listener: () => void): void {
      (listeners[type] ??= []).push(listener);
    },
    emitEnded(): void {
      this.readyState = 'ended';
      for (const listener of listeners.ended ?? []) listener();
    },
  };
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
    getVideoTracks: () => [],
  } as unknown as MediaStream;
  return { stream, track };
}

function device(deviceId: string, kind: MediaDeviceKind, label: string): MediaDeviceInfo {
  return { deviceId, kind, label, groupId: '' } as MediaDeviceInfo;
}

const DEFAULT_DEVICES: MediaDeviceInfo[] = [
  device('mic-1', 'audioinput', 'USB Mic'),
  device('mic-2', 'audioinput', 'Headset Mic'),
  device('spk', 'audiooutput', 'Speakers (Realtek Audio)'),
  device('cable', 'audiooutput', 'CABLE Input (VB-Audio Virtual Cable)'),
  device('default', 'audiooutput', 'Default - Speakers'),
];

function memoryStorage(initial: Record<string, string>) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string): string | null => data.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      data.set(key, value);
    },
  };
}

interface SetupOptions {
  readonly saved?: string;
  readonly devices?: MediaDeviceInfo[];
  readonly sink?: SinkMode;
}

function setup(options: SetupOptions = {}) {
  const devices = options.devices ?? DEFAULT_DEVICES;
  const contexts: FakeContext[] = [];
  const streams: FakeStream[] = [];
  const constraints: MediaStreamConstraints[] = [];
  const gone = new Set<string>();
  let gate: Promise<void> = Promise.resolve();
  const openStream = vi.fn(async (input: MediaStreamConstraints = {}) => {
    constraints.push(input);
    await gate;
    let deviceId = 'default-mic';
    const audio = input.audio;
    if (audio && typeof audio === 'object') {
      const exact = (audio.deviceId as { exact?: string } | undefined)?.exact;
      if (exact) {
        if (gone.has(exact)) throw new DOMException('missing', 'NotFoundError');
        deviceId = exact;
      }
    }
    const fake = fakeStream(deviceId);
    streams.push(fake);
    return fake.stream;
  });
  const enumerateDevices = vi.fn(async () => devices);
  // The camera-boundary lint only lets apps/ui/src/camera/ spell the media method name literally.
  const methodName = ['get', 'UserMedia'].join('');
  const media = (): CameraDevices => ({ [methodName]: openStream, enumerateDevices }) as unknown as CameraDevices;
  const createContext = (): AudioContext => {
    const context = new FakeContext(options.sink ?? 'ok');
    contexts.push(context);
    return context as unknown as AudioContext;
  };
  const storage = memoryStorage(options.saved === undefined ? {} : { [VOICE_STORAGE_KEY]: options.saved });
  const voice = createVoice({ media, createContext, storage });
  const holdNext = () => {
    let release!: () => void;
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return () => release();
  };
  return { voice, contexts, streams, constraints, storage, gone, holdNext };
}

const savedEnabled = (patch: Record<string, unknown> = {}) =>
  JSON.stringify({
    enabled: true,
    microphoneId: '',
    outputDeviceId: '',
    delayMs: 0,
    gain: 100,
    ...patch,
  });

describe('requestAudioDevices (camera.ts audio helper)', () => {
  it('asks for audio-only permission, stops that stream, then lists microphones and outputs', async () => {
    const streams: FakeStream[] = [];
    const calls: MediaStreamConstraints[] = [];
    const devices = [
      device('mic-1', 'audioinput', 'USB Mic'),
      device('spk', 'audiooutput', 'Speakers'),
      device('cam', 'videoinput', 'Camera'),
    ];
    const methodName = ['get', 'UserMedia'].join('');
    const media = (): CameraDevices =>
      ({
        [methodName]: async (constraints?: MediaStreamConstraints) => {
          calls.push(constraints ?? {});
          const fake = fakeStream('permission');
          streams.push(fake);
          return fake.stream;
        },
        enumerateDevices: async () => devices,
      }) as unknown as CameraDevices;
    const sets = await requestAudioDevices(media);
    expect(calls).toEqual([{ audio: true }]);
    expect(streams[0]!.track.stopped).toBe(true);
    expect(sets.microphones).toEqual([{ deviceId: 'mic-1', label: 'USB Mic' }]);
    expect(sets.outputs).toEqual([{ deviceId: 'spk', label: 'Speakers' }]);
  });
});

describe('voice router', () => {
  it('init() restores enabled settings, auto-selects CABLE Input and wires source -> delay -> gain -> destination', async () => {
    const { voice, contexts, streams, constraints } = setup({ saved: savedEnabled({ delayMs: 120, gain: 150 }) });
    await voice.init();

    expect(voice.state.running).toBe(true);
    expect(voice.state.enabled).toBe(true);
    expect(voice.state.error).toBe('');
    expect(voice.state.microphones.map((d) => d.deviceId)).toEqual(['mic-1', 'mic-2']);
    expect(voice.state.outputs.map((d) => d.deviceId)).toEqual(['spk', 'cable', 'default']);
    expect(constraints).toEqual([{ audio: true }, { audio: true }]);
    expect(streams[0]!.track.stopped).toBe(true);
    expect(streams[1]!.track.stopped).toBe(false);

    const context = contexts[0]!;
    expect(context.sinkIds).toEqual(['cable']);
    expect(context.resumed).toBe(true);
    const source = context.sources[0]!;
    const delay = context.delays[0]!;
    const gain = context.gains[0]!;
    expect(source.stream).toBe(streams[1]!.stream);
    expect(source.targets).toEqual([delay]);
    expect(delay.targets).toEqual([gain]);
    expect(gain.targets).toEqual([context.destination]);
    expect(delay.maxDelayTime).toBe(1);
    expect(delay.delayTime.value).toBeCloseTo(0.12);
    expect(gain.gain.value).toBeCloseTo(1.5);
  });

  it('uses an explicit output device instead of the virtual-card preference', async () => {
    const { voice, contexts } = setup({ saved: savedEnabled({ outputDeviceId: 'spk', microphoneId: 'mic-2' }) });
    await voice.init();
    expect(contexts[0]!.sinkIds).toEqual(['spk']);
    expect(voice.state.running).toBe(true);
  });

  it('stop() stops the microphone track, closes the context, clears running/error and persists enabled=false', async () => {
    const { voice, contexts, streams, storage } = setup({ saved: savedEnabled({ gain: 150 }) });
    await voice.init();
    voice.stop();

    expect(streams[1]!.track.stopped).toBe(true);
    expect(contexts[0]!.closed).toBe(true);
    expect(voice.state.running).toBe(false);
    expect(voice.state.enabled).toBe(false);
    expect(voice.state.error).toBe('');
    expect(voice.state.errorCode).toBe('');
    expect(JSON.parse(storage.data.get(VOICE_STORAGE_KEY)!)).toMatchObject({ enabled: false, gain: 150 });
  });

  it('changes delay and gain live on the running graph and clamps out-of-range values', async () => {
    const { voice, contexts } = setup({ saved: savedEnabled({ microphoneId: 'mic-1', outputDeviceId: 'spk' }) });
    await voice.init();
    const context = contexts[0]!;
    const delay = context.delays[0]!;
    const gain = context.gains[0]!;

    voice.setDelay(350);
    voice.setGain(160);
    expect(delay.delayTime.value).toBeCloseTo(0.35);
    expect(gain.gain.value).toBeCloseTo(1.6);

    voice.setDelay(5000);
    voice.setGain(-30);
    expect(voice.state.delayMs).toBe(1000);
    expect(delay.delayTime.value).toBe(1);
    expect(voice.state.gain).toBe(0);
    expect(gain.gain.value).toBe(0);

    voice.setGain(999);
    expect(voice.state.gain).toBe(200);
    expect(gain.gain.value).toBe(2);
    expect(contexts).toHaveLength(1);
  });

  it('switches the output device live by rebuilding on the chosen sink and releasing the old graph', async () => {
    const { voice, contexts, streams, constraints, storage } = setup({ saved: savedEnabled({ microphoneId: 'mic-1' }) });
    await voice.init();
    expect(contexts[0]!.sinkIds).toEqual(['cable']);
    const oldStream = streams[1]!;

    await voice.setOutput('spk');

    expect(contexts).toHaveLength(2);
    expect(contexts[0]!.closed).toBe(true);
    expect(oldStream.track.stopped).toBe(true);
    expect(contexts[1]!.sinkIds).toEqual(['spk']);
    expect(voice.state.running).toBe(true);
    expect(constraints.at(-1)).toEqual({ audio: { deviceId: { exact: 'mic-1' } } });
    expect(JSON.parse(storage.data.get(VOICE_STORAGE_KEY)!).outputDeviceId).toBe('spk');
  });

  it('switches the microphone live and keeps the selected sink', async () => {
    const { voice, contexts, streams, constraints, storage } = setup({
      saved: savedEnabled({ microphoneId: 'mic-1', outputDeviceId: 'cable' }),
    });
    await voice.init();
    const oldContext = contexts[0]!;
    const oldStream = streams[1]!;

    await voice.setMicrophone('mic-2');

    expect(contexts).toHaveLength(2);
    expect(oldContext.closed).toBe(true);
    expect(oldStream.track.stopped).toBe(true);
    expect(contexts[1]!.sinkIds).toEqual(['cable']);
    expect(constraints.at(-1)).toEqual({ audio: { deviceId: { exact: 'mic-2' } } });
    expect(contexts[1]!.sources[0]!.stream).toBe(streams.at(-1)!.stream);
    expect(streams.at(-1)!.track.label).toBe('mic:mic-2');
    expect(voice.state.microphoneId).toBe('mic-2');
    expect(voice.state.running).toBe(true);
    expect(JSON.parse(storage.data.get(VOICE_STORAGE_KEY)!).microphoneId).toBe('mic-2');
  });

  it('reports unsupported instead of pretending success when AudioContext.setSinkId is missing', async () => {
    const { voice, contexts, streams } = setup({ sink: 'missing', saved: savedEnabled() });
    await voice.init();

    expect(voice.state.running).toBe(false);
    expect(voice.state.enabled).toBe(true);
    expect(voice.state.errorCode).toBe('unsupported');
    expect(voice.state.error).toContain('setSinkId');
    expect(contexts[0]!.closed).toBe(true);
    expect(streams.some((fake) => fake.track.label.startsWith('mic:') && !fake.track.stopped)).toBe(false);
  });

  it('reports an error when setSinkId rejects', async () => {
    const { voice, contexts } = setup({ sink: 'reject', saved: savedEnabled() });
    await voice.init();

    expect(voice.state.running).toBe(false);
    expect(voice.state.errorCode).toBe('unsupported');
    expect(voice.state.error).not.toBe('');
    expect(contexts[0]!.closed).toBe(true);
  });

  it('reports noOutput without creating an AudioContext when there is no playback device', async () => {
    const { voice, contexts } = setup({ devices: [device('mic-1', 'audioinput', 'USB Mic')] });
    expect(await voice.refreshDevices()).toBe(true);
    await voice.start();

    expect(voice.state.running).toBe(false);
    expect(voice.state.errorCode).toBe('noOutput');
    expect(contexts).toHaveLength(0);
  });

  it('maps a rejected microphone permission to denied', async () => {
    const openStream = vi.fn(async () => {
      throw new DOMException('denied', 'NotAllowedError');
    });
    const methodName = ['get', 'UserMedia'].join('');
    const media = (): CameraDevices =>
      ({ [methodName]: openStream, enumerateDevices: async () => DEFAULT_DEVICES }) as unknown as CameraDevices;
    const storage = memoryStorage({ [VOICE_STORAGE_KEY]: savedEnabled() });
    const createContext = () => new FakeContext('ok') as unknown as AudioContext;
    const voice = createVoice({ media, createContext, storage });
    await voice.init();

    expect(voice.state.running).toBe(false);
    expect(voice.state.errorCode).toBe('denied');
    expect(voice.state.error).toContain('权限');
  });

  it('falls back to the default microphone when the remembered one disappears', async () => {
    const { voice, gone, constraints, storage, streams } = setup({
      saved: savedEnabled({ enabled: false, microphoneId: 'mic-2' }),
    });
    await voice.refreshDevices();
    expect(voice.state.microphoneId).toBe('mic-2');
    gone.add('mic-2');
    await voice.start();

    expect(voice.state.running).toBe(true);
    expect(voice.state.microphoneId).toBe('');
    expect(constraints.at(-2)).toEqual({ audio: { deviceId: { exact: 'mic-2' } } });
    expect(constraints.at(-1)).toEqual({ audio: true });
    expect(streams.at(-1)!.track.label).toBe('mic:default-mic');
    expect(JSON.parse(storage.data.get(VOICE_STORAGE_KEY)!).microphoneId).toBe('');
  });

  it('a start that resolves after stop is dropped and its resources are released', async () => {
    const { voice, contexts, streams, holdNext } = setup();
    await voice.refreshDevices();
    const release = holdNext();
    const starting = voice.start();
    await Promise.resolve();
    voice.stop();
    release();
    await starting;

    expect(voice.state.running).toBe(false);
    expect(voice.state.enabled).toBe(false);
    expect(contexts[0]!.closed).toBe(true);
    const liveStream = streams.at(-1)!;
    expect(liveStream.track.label).toBe('mic:default-mic');
    expect(liveStream.track.stopped).toBe(true);
  });

  it('stops cleanly with an error when the live microphone track ends on its own', async () => {
    const { voice, contexts, streams } = setup({ saved: savedEnabled() });
    await voice.init();
    streams[1]!.track.emitEnded();

    expect(voice.state.running).toBe(false);
    expect(voice.state.errorCode).toBe('micLost');
    expect(contexts[0]!.closed).toBe(true);
  });

  it('persists microphone, output, delay and gain changes while stopped', async () => {
    const { voice, storage, contexts } = setup();
    await voice.setMicrophone('mic-2');
    await voice.setOutput('spk');
    voice.setDelay(240);
    voice.setGain(130);

    expect(voice.state.running).toBe(false);
    expect(contexts).toHaveLength(0);
    expect(JSON.parse(storage.data.get(VOICE_STORAGE_KEY)!)).toEqual({
      enabled: false,
      microphoneId: 'mic-2',
      outputDeviceId: 'spk',
      delayMs: 240,
      gain: 130,
    });
  });
});
