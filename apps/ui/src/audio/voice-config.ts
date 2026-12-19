// Pure settings, clamping and output-device preference for the virtual microphone router. No Web Audio here.

export const MAX_DELAY_MS = 1000;
export const MAX_GAIN_PERCENT = 200;
export const DEFAULT_GAIN_PERCENT = 100;
export const VOICE_STORAGE_KEY = 'avtryon.voice';

export interface VoiceSettings {
  enabled: boolean;
  microphoneId: string;
  outputDeviceId: string;
  /** Milliseconds of audio delay applied before the virtual cable: 0..MAX_DELAY_MS. */
  delayMs: number;
  /** Gain in percent: 0..MAX_GAIN_PERCENT, 100 = unity. */
  gain: number;
}

export const DEFAULT_VOICE_SETTINGS: Readonly<VoiceSettings> = Object.freeze({
  enabled: false,
  microphoneId: '',
  outputDeviceId: '',
  delayMs: 0,
  gain: DEFAULT_GAIN_PERCENT,
});

export interface VoiceDevice {
  readonly deviceId: string;
  readonly label: string;
}

/** Playback endpoints of VB-Audio Virtual Cable, Voicemeeter and similar virtual sound cards. */
export const VIRTUAL_OUTPUT_PATTERN = /cable input|vb-audio|virtual cable|voicemeeter|虚拟/i;

function finiteNumber(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

export function clampDelay(value: unknown, fallback: number = DEFAULT_VOICE_SETTINGS.delayMs): number {
  const n = finiteNumber(value);
  const ms = n === undefined ? fallback : n;
  return Math.min(MAX_DELAY_MS, Math.max(0, Math.round(ms)));
}

export function clampGain(value: unknown, fallback: number = DEFAULT_VOICE_SETTINGS.gain): number {
  const n = finiteNumber(value);
  const percent = n === undefined ? fallback : n;
  return Math.min(MAX_GAIN_PERCENT, Math.max(0, Math.round(percent)));
}

/** Accepts any parsed JSON value and returns complete, in-range settings. */
export function normalizeVoiceSettings(input: unknown): VoiceSettings {
  const raw: Record<string, unknown> = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  return {
    enabled: raw.enabled === true,
    microphoneId: typeof raw.microphoneId === 'string' ? raw.microphoneId : '',
    outputDeviceId: typeof raw.outputDeviceId === 'string' ? raw.outputDeviceId : '',
    delayMs: clampDelay(raw.delayMs),
    gain: clampGain(raw.gain),
  };
}

export function parseVoiceSettings(raw: string | null | undefined): VoiceSettings {
  if (!raw) return { ...DEFAULT_VOICE_SETTINGS };
  try {
    return normalizeVoiceSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_VOICE_SETTINGS };
  }
}

export function serializeVoiceSettings(settings: VoiceSettings): string {
  const s = normalizeVoiceSettings(settings);
  return JSON.stringify({
    enabled: s.enabled,
    microphoneId: s.microphoneId,
    outputDeviceId: s.outputDeviceId,
    delayMs: s.delayMs,
    gain: s.gain,
  });
}

/** The cable-like playback endpoint, else the system default output, else the first output. */
export function preferredOutputDevice(outputs: readonly VoiceDevice[]): VoiceDevice | undefined {
  return (
    outputs.find((device) => VIRTUAL_OUTPUT_PATTERN.test(device.label)) ??
    outputs.find((device) => device.deviceId === 'default') ??
    outputs[0]
  );
}

/** The explicitly chosen output while it still exists; empty or stale ids fall back to the preferred output. */
export function resolveOutputDevice(
  outputs: readonly VoiceDevice[],
  outputDeviceId: string,
): VoiceDevice | undefined {
  if (outputDeviceId) {
    const chosen = outputs.find((device) => device.deviceId === outputDeviceId);
    if (chosen) return chosen;
  }
  return preferredOutputDevice(outputs);
}

/** Effective output name for status display; '' when there is no output at all. */
export function outputDeviceLabel(outputs: readonly VoiceDevice[], outputDeviceId: string): string {
  const device = resolveOutputDevice(outputs, outputDeviceId);
  if (!device) return '';
  return device.label || '系统默认输出';
}
