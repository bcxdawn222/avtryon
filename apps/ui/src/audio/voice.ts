import { reactive } from 'vue';
import {
  listAudioDevices,
  openMicrophoneStream,
  requestAudioDevices,
  type AudioDeviceSets,
  type CameraDevices,
} from '../camera/camera';
import {
  clampDelay,
  clampGain,
  MAX_DELAY_MS,
  MAX_GAIN_PERCENT,
  parseVoiceSettings,
  resolveOutputDevice,
  serializeVoiceSettings,
  VOICE_STORAGE_KEY,
  type VoiceDevice,
  type VoiceSettings,
} from './voice-config';

export { MAX_DELAY_MS, MAX_GAIN_PERCENT, VOICE_STORAGE_KEY, VIRTUAL_OUTPUT_PATTERN } from './voice-config';
export type { VoiceSettings, VoiceDevice } from './voice-config';

// Physical microphone -> user-chosen delay -> gain -> a playback device (normally "CABLE Input").
// A meeting app or OBS then records "CABLE Output" as its microphones. This delays the voice to match the delayed AI
// video; it never mixes in remote audio (avtryon's remote audio is zero). The page has one voice route at a time.

export type VoiceErrorCode =
  | ''
  | 'unsupported'
  | 'denied'
  | 'notFound'
  | 'busy'
  | 'noOutput'
  | 'sink'
  | 'micLost'
  | 'other';

export interface VoiceState extends VoiceSettings {
  running: boolean;
  /** User-facing message; '' when there is no error. */
  error: string;
  errorCode: VoiceErrorCode;
  microphones: VoiceDevice[];
  outputs: VoiceDevice[];
}

export interface VoiceRouter {
  readonly state: VoiceState;
  /** Loads the devices, then starts automatically when the persisted `enabled` is true. Call once on mount. */
  init(): Promise<void>;
  /** Asks for microphone permission (audio only), refreshes the device lists; returns false and sets error on failure. */
  refreshDevices(): Promise<boolean>;
  /** Starts or restarts the route with the current settings. Sets enabled and persists it. */
  start(): Promise<void>;
  /** Stops the tracks, closes the AudioContext, clears running/error; sets enabled false and persists it. */
  stop(): void;
  setEnabled(enabled: boolean): Promise<void>;
  setMicrophone(deviceId: string): Promise<void>;
  setOutput(deviceId: string): Promise<void>;
  setDelay(delayMs: number): void;
  setGain(gain: number): void;
}

export interface VoiceEnvironment {
  media?: () => CameraDevices;
  createContext?: () => AudioContext;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

type SinkAudioContext = AudioContext & { setSinkId?: (sinkId: string) => Promise<void> };

interface Session {
  readonly context: AudioContext;
  readonly stream: MediaStream;
  readonly source: MediaStreamAudioSourceNode;
  readonly delay: DelayNode;
  readonly gain: GainNode;
}

class VoiceFailure extends Error {
  readonly code: VoiceErrorCode;
  constructor(code: VoiceErrorCode, message: string) {
    super(message);
    this.name = 'VoiceFailure';
    this.code = code;
  }
}

function errorName(error: unknown): string {
  return typeof error === 'object' && error !== null && 'name' in error
    ? String((error as { name: unknown }).name)
    : '';
}

function errorMessage(error: unknown): string {
  return error instanceof Error || (typeof error === 'object' && error !== null && 'message' in error)
    ? String((error as { message: unknown }).message)
    : '';
}

function deviceFailure(error: unknown): VoiceFailure {
  if (error instanceof VoiceFailure) return error;
  const name = errorName(error);
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return new VoiceFailure('denied', '没有麦克风权限，请在系统或浏览器设置里允许麦克风');
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return new VoiceFailure('notFound', '没有找到可用的麦克风');
  }
  if (name === 'NotReadableError' || name === 'AbortError' || name === 'TrackStartError') {
    return new VoiceFailure('busy', '麦克风被其他程序占用，暂时打不开');
  }
  return new VoiceFailure('other', `语音路由启动失败：${errorMessage(error) || name || '未知错误'}`);
}

function sinkFailure(error: unknown): VoiceFailure {
  if (error instanceof VoiceFailure) return error;
  const name = errorName(error);
  if (name === 'NotSupportedError' || name === 'TypeError') {
    return new VoiceFailure('unsupported', '当前浏览器内核不支持音频输出切换（AudioContext.setSinkId）');
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return new VoiceFailure('sink', '没有权限切换音频输出设备，请在系统设置里允许扬声器选择');
  }
  if (name === 'NotFoundError') {
    return new VoiceFailure('sink', '选中的音频输出设备不存在，请重新选择输出设备');
  }
  return new VoiceFailure('sink', `切换音频输出设备失败：${errorMessage(error) || name || '未知错误'}`);
}

function isMissingInput(error: unknown): boolean {
  const name = errorName(error);
  return name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError';
}

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

function closeContext(context: AudioContext): void {
  try {
    void Promise.resolve(context.close()).catch(() => {});
  } catch {
    // Already closed or never really constructed.
  }
}

export function createVoice(env: VoiceEnvironment = {}): VoiceRouter {
  const media = env.media ?? (() => navigator.mediaDevices);
  const createContext = env.createContext ?? (() => new AudioContext());
  const storage = env.storage === undefined ? defaultStorage() : env.storage;

  const state = reactive<VoiceState>({
    ...parseVoiceSettings(readSaved(storage)),
    running: false,
    error: '',
    errorCode: '',
    microphones: [],
    outputs: [],
  });

  // Bumped by every start, stop and shutdown, so a start that resolves late is dropped and cleaned up.
  let ticket = 0;
  let session: Session | null = null;
  let initialized = false;
  let initializing: Promise<void> | null = null;

  function persist(): void {
    if (!storage) return;
    try {
      storage.setItem(VOICE_STORAGE_KEY, serializeVoiceSettings(state));
    } catch {
      // Storage full or blocked: the live route still works, it just will not be remembered.
    }
  }

  function applyDevices(sets: AudioDeviceSets): void {
    state.microphones.splice(0, state.microphones.length, ...sets.microphones);
    state.outputs.splice(0, state.outputs.length, ...sets.outputs);
    let changed = false;
    if (
      state.microphones.length > 0 &&
      state.microphoneId &&
      !state.microphones.some((device) => device.deviceId === state.microphoneId)
    ) {
      state.microphoneId = '';
      changed = true;
    }
    if (
      state.outputs.length > 0 &&
      state.outputDeviceId &&
      !state.outputs.some((device) => device.deviceId === state.outputDeviceId)
    ) {
      state.outputDeviceId = '';
      changed = true;
    }
    if (changed) persist();
  }

  async function refreshDevices(): Promise<boolean> {
    try {
      applyDevices(await requestAudioDevices(media));
      return true;
    } catch (error) {
      const failure = deviceFailure(error);
      state.errorCode = failure.code;
      state.error = failure.message;
      return false;
    }
  }

  function release(current: Session): void {
    stopTracks(current.stream);
    try {
      current.source.disconnect();
      current.delay.disconnect();
      current.gain.disconnect();
    } catch {
      // Already disconnected; closing the context still releases everything.
    }
    closeContext(current.context);
  }

  function teardown(): void {
    const current = session;
    session = null;
    if (current) release(current);
    state.running = false;
  }

  function onTrackEnded(current: Session): void {
    if (session !== current) return;
    session = null;
    release(current);
    state.running = false;
    state.errorCode = 'micLost';
    state.error = '麦克风已断开，请重新启动';
  }

  async function openMicrophone(deviceId: string): Promise<MediaStream> {
    try {
      return await openMicrophoneStream(deviceId, media);
    } catch (error) {
      if (!deviceId || deviceId === 'default' || !isMissingInput(error)) throw error;
      // Remembered microphone was unplugged or renamed: fall back to the system default one.
      const fallback = await openMicrophoneStream('', media);
      state.microphoneId = '';
      persist();
      return fallback;
    }
  }

  async function start(): Promise<void> {
    const mine = ++ticket;
    teardown();
    state.enabled = true;
    state.error = '';
    state.errorCode = '';
    persist();
    const current = () => mine === ticket;
    let context: AudioContext | null = null;
    let stream: MediaStream | null = null;

    try {
      if (state.outputs.length === 0) {
        const ok = await refreshDevices();
        if (!current()) return;
        if (!ok) throw new VoiceFailure(state.errorCode || 'other', state.error || '音频设备枚举失败');
      }
      const output = resolveOutputDevice(state.outputs, state.outputDeviceId);
      if (!output) throw new VoiceFailure('noOutput', '没有找到音频输出设备');

      context = createContext();
      const sink = context as SinkAudioContext;
      if (typeof sink.setSinkId !== 'function') {
        throw new VoiceFailure('unsupported', '当前浏览器内核不支持音频输出切换（AudioContext.setSinkId），无法送到虚拟声卡');
      }
      try {
        await sink.setSinkId(output.deviceId);
      } catch (error) {
        throw sinkFailure(error);
      }
      if (!current()) {
        closeContext(context);
        return;
      }

      stream = await openMicrophone(state.microphoneId);
      if (!current()) {
        stopTracks(stream);
        closeContext(context);
        return;
      }
      if (context.state === 'suspended') await context.resume();
      if (!current()) {
        stopTracks(stream);
        closeContext(context);
        return;
      }

      const source = context.createMediaStreamSource(stream);
      const delay = context.createDelay(MAX_DELAY_MS / 1000);
      delay.delayTime.value = clampDelay(state.delayMs) / 1000;
      const gain = context.createGain();
      gain.gain.value = clampGain(state.gain) / 100;
      source.connect(delay);
      delay.connect(gain);
      gain.connect(context.destination);

      const live: Session = { context, stream, source, delay, gain };
      session = live;
      context = null;
      stream = null;
      live.stream.getAudioTracks()[0]?.addEventListener('ended', () => onTrackEnded(live));
      state.running = true;
      state.error = '';
      state.errorCode = '';
    } catch (error) {
      if (stream) stopTracks(stream);
      if (context) closeContext(context);
      if (current()) {
        state.running = false;
        const failure = deviceFailure(error);
        state.errorCode = failure.code;
        state.error = failure.message;
      }
    }
  }

  function stop(): void {
    ticket += 1;
    teardown();
    state.enabled = false;
    state.error = '';
    state.errorCode = '';
    persist();
  }

  /** Page hide/unload: stop the graph but keep the persisted `enabled` so it comes back on the next launch. */
  function shutdown(): void {
    ticket += 1;
    teardown();
    state.error = '';
    state.errorCode = '';
  }

  function onDeviceChange(): void {
    void listAudioDevices(media)
      .then((sets) => applyDevices(sets))
      .catch(() => {});
  }

  function bindLifecycle(): void {
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', shutdown);
      window.addEventListener('beforeunload', shutdown);
    }
    if (typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.addEventListener === 'function') {
      navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
    }
  }

  async function init(): Promise<void> {
    if (!initialized) {
      initialized = true;
      bindLifecycle();
    }
    let ok = true;
    if (state.microphones.length === 0 && state.outputs.length === 0) ok = await refreshDevices();
    if (ok && state.enabled && !state.running) await start();
  }

  function initialize(): Promise<void> {
    if (!initializing) initializing = init().finally(() => (initializing = null));
    return initializing;
  }

  async function setEnabled(enabled: boolean): Promise<void> {
    if (enabled) await start();
    else stop();
  }

  async function setMicrophone(deviceId: string): Promise<void> {
    if (state.microphoneId === deviceId) return;
    state.microphoneId = deviceId;
    persist();
    if (state.enabled) await start();
  }

  async function setOutput(deviceId: string): Promise<void> {
    if (state.outputDeviceId === deviceId) return;
    state.outputDeviceId = deviceId;
    persist();
    if (state.enabled) await start();
  }

  function setDelay(delayMs: number): void {
    state.delayMs = clampDelay(delayMs);
    persist();
    if (session) session.delay.delayTime.value = state.delayMs / 1000;
  }

  function setGain(gain: number): void {
    state.gain = clampGain(gain);
    persist();
    if (session) session.gain.gain.value = state.gain / 100;
  }

  return {
    state,
    init: initialize,
    refreshDevices,
    start,
    stop,
    setEnabled,
    setMicrophone,
    setOutput,
    setDelay,
    setGain,
  };
}

function readSaved(storage: Pick<Storage, 'getItem'> | null): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(VOICE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export const voice = createVoice();

/** Loads devices and auto-starts when the persisted `enabled` is true. */
export const initVoice = (): Promise<void> => voice.init();
/** Starts (or retries) the route with the current settings. */
export const startVoice = (): Promise<void> => voice.start();
/** Stops the route, releases the tracks and AudioContext, and remembers `enabled: false`. */
export const stopVoice = (): void => voice.stop();
