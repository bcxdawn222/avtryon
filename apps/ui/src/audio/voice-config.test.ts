import { describe, expect, it } from 'vitest';
import {
  clampDelay,
  clampGain,
  DEFAULT_VOICE_SETTINGS,
  MAX_DELAY_MS,
  MAX_GAIN_PERCENT,
  normalizeVoiceSettings,
  outputDeviceLabel,
  parseVoiceSettings,
  preferredOutputDevice,
  resolveOutputDevice,
  serializeVoiceSettings,
  VOICE_STORAGE_KEY,
  type VoiceDevice,
} from './voice-config';

const SPEAKERS: VoiceDevice = { deviceId: 'spk', label: 'Speakers (Realtek Audio)' };
const DEFAULT_OUT: VoiceDevice = { deviceId: 'default', label: 'Default - Speakers' };
const CABLE: VoiceDevice = { deviceId: 'cable', label: 'CABLE Input (VB-Audio Virtual Cable)' };
const VOICE: VoiceDevice = { deviceId: 'vm', label: 'Voicemeeter Input' };

describe('voice settings clamping', () => {
  it.each([
    [-10, 0],
    [0, 0],
    [250.4, 250],
    [999.6, 1000],
    [1000, 1000],
    [1001, 1000],
    [5000, 1000],
    [Number.NaN, 0],
    [Number.POSITIVE_INFINITY, 0],
    ['123', 123],
    ['junk', 0],
  ])('clampDelay(%s) = %s', (input, expected) => {
    expect(clampDelay(input)).toBe(expected);
  });

  it.each([
    [-1, 0],
    [0, 0],
    [100, 100],
    [150.6, 151],
    [MAX_GAIN_PERCENT, 200],
    [999, 200],
    [Number.NaN, 100],
    ['junk', 100],
  ])('clampGain(%s) = %s', (input, expected) => {
    expect(clampGain(input)).toBe(expected);
  });

  it('keeps the documented bounds', () => {
    expect(MAX_DELAY_MS).toBe(1000);
    expect(MAX_GAIN_PERCENT).toBe(200);
    expect(VOICE_STORAGE_KEY).toBe('avtryon.voice');
  });
});

describe('voice settings persistence', () => {
  it('returns defaults for nothing, broken JSON or non-object JSON', () => {
    expect(parseVoiceSettings(null)).toEqual(DEFAULT_VOICE_SETTINGS);
    expect(parseVoiceSettings('')).toEqual(DEFAULT_VOICE_SETTINGS);
    expect(parseVoiceSettings('{broken')).toEqual(DEFAULT_VOICE_SETTINGS);
    expect(parseVoiceSettings('42')).toEqual(DEFAULT_VOICE_SETTINGS);
    expect(parseVoiceSettings('"text"')).toEqual(DEFAULT_VOICE_SETTINGS);
  });

  it('normalizes a partial saved object and clamps its numbers', () => {
    const saved = parseVoiceSettings(
      JSON.stringify({ enabled: true, microphoneId: 'mic-2', outputDeviceId: 'cable', delayMs: 4000, gain: -20 }),
    );
    expect(saved).toEqual({
      enabled: true,
      microphoneId: 'mic-2',
      outputDeviceId: 'cable',
      delayMs: 1000,
      gain: 0,
    });
  });

  it('rejects wrong field types while keeping the valid ones', () => {
    const saved = normalizeVoiceSettings({
      enabled: 'yes',
      microphoneId: 7,
      outputDeviceId: null,
      delayMs: '250',
      gain: undefined,
    });
    expect(saved).toEqual({
      enabled: false,
      microphoneId: '',
      outputDeviceId: '',
      delayMs: 250,
      gain: 100,
    });
  });

  it('serializes exactly the persisted shape and round-trips it', () => {
    const settings = { enabled: true, microphoneId: 'mic-1', outputDeviceId: '', delayMs: 340, gain: 180 };
    const raw = serializeVoiceSettings(settings);
    expect(JSON.parse(raw)).toEqual({
      enabled: true,
      microphoneId: 'mic-1',
      outputDeviceId: '',
      delayMs: 340,
      gain: 180,
    });
    expect(parseVoiceSettings(raw)).toEqual(settings);
  });
});

describe('output device preference', () => {
  it.each([
    'CABLE Input (VB-Audio Virtual Cable)',
    'VB-Audio Point',
    'Virtual Cable Output',
    'Voicemeeter Input',
    '虚拟声卡 Input',
  ])('prefers the virtual card label %s over the default output', (label) => {
    const virtual = { deviceId: 'virtual', label };
    expect(preferredOutputDevice([SPEAKERS, DEFAULT_OUT, virtual])).toEqual(virtual);
  });

  it('prefers the first cable-like label over a later one', () => {
    expect(preferredOutputDevice([SPEAKERS, CABLE, VOICE])).toEqual(CABLE);
  });

  it('falls back to the default output when no virtual cable exists', () => {
    expect(preferredOutputDevice([SPEAKERS, DEFAULT_OUT])).toEqual(DEFAULT_OUT);
  });

  it('falls back to the first output when there is no default entry either', () => {
    expect(preferredOutputDevice([SPEAKERS])).toEqual(SPEAKERS);
  });

  it('has no output for an empty list', () => {
    expect(preferredOutputDevice([])).toBeUndefined();
  });

  it('uses an explicit output while it still exists', () => {
    expect(resolveOutputDevice([SPEAKERS, CABLE], 'spk')).toEqual(SPEAKERS);
  });

  it('auto-selects the virtual card for an empty or stale output id', () => {
    expect(resolveOutputDevice([SPEAKERS, CABLE], '')).toEqual(CABLE);
    expect(resolveOutputDevice([SPEAKERS, CABLE], 'unplugged')).toEqual(CABLE);
  });

  it('reports a label for status text, with a fallback for unlabeled devices', () => {
    expect(outputDeviceLabel([SPEAKERS, CABLE], '')).toBe('CABLE Input (VB-Audio Virtual Cable)');
    expect(outputDeviceLabel([{ deviceId: 'x', label: '' }], 'x')).toBe('系统默认输出');
    expect(outputDeviceLabel([], '')).toBe('');
  });
});
