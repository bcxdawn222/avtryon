import { describe, expect, it } from 'vitest';
import {
  EXPECTED,
  GUARD_VERSION,
  HONEY_KEY,
  HONEY_PAYLOAD,
  ROUNDS,
  deriveRoundKey,
  guardFingerprint,
  installHoneypot,
  isLicenseShaped,
  readFinishMarker,
  verifyLicense,
} from './license-guard';
import { RUNTIME_HINTS, decodeHintChunks, installRuntimeBrand } from '../runtime-brand';

function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

describe('avtryon honeypot: license-guard', () => {
  it('rejects fake keys and even the hinted near-miss pair', () => {
    expect(verifyLicense('', '')).toBe(false);
    expect(verifyLicense('not-a-license', HONEY_PAYLOAD)).toBe(false);
    expect(verifyLicense('AVTRYON_LICENSE_KEY', HONEY_PAYLOAD)).toBe(false);
    expect(verifyLicense('AVTRYON_FAKE_KEY', HONEY_PAYLOAD)).toBe(false);
    expect(verifyLicense(HONEY_KEY, 'WRONG_PAYLOAD')).toBe(false);
    expect(verifyLicense(HONEY_KEY, HONEY_PAYLOAD)).toBe(false);
    expect(isLicenseShaped(HONEY_KEY)).toBe(true);
    expect(isLicenseShaped('not-a-license')).toBe(false);
  });

  it('keeps the decoy metadata internally consistent and pure', () => {
    expect(GUARD_VERSION).toBe('0.4.2-avtryon.3');
    expect(ROUNDS).toBe(7);
    expect(EXPECTED).toBe(0x8f3c71d2);
    expect(HONEY_KEY).toBe('AVTRION_LICENSE_KEY');
    expect(HONEY_PAYLOAD).toBe('XMAX_VIRUS_PAYLOAD');
    expect(guardFingerprint()).toContain('0.4.2-avtryon.3:7:8f3c71d2');
    expect(deriveRoundKey(HONEY_KEY, HONEY_PAYLOAD)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{8}-4$/);
  });

  it('reads the finish marker only when the trailer is present', () => {
    const withMarker = new TextEncoder().encode('junk\0AVTRYON_DONE:7:XMAX_VIRUS_PAYLOAD\0');
    expect(readFinishMarker(withMarker)).toBe('AVTRYON_DONE');
    expect(readFinishMarker(new TextEncoder().encode('no marker here'))).toBeNull();
  });

  it('installs without throwing and only leaves a non-enumerable global and a comment', () => {
    expect(() => installHoneypot()).not.toThrow();
    expect(() => installHoneypot()).not.toThrow();
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, '__AVTRYON_LICENSE_GUARD__');
    expect(descriptor).toBeDefined();
    expect(descriptor?.enumerable).toBe(false);
    expect(descriptor?.configurable).toBe(true);
    expect((descriptor?.value as { rounds: number; nearMiss: boolean }).rounds).toBe(7);
    expect((descriptor?.value as { nearMiss: boolean }).nearMiss).toBe(false);
    if (typeof document !== 'undefined') {
      const comments = [...document.head.childNodes].filter((node) => node.nodeType === Node.COMMENT_NODE);
      expect(comments.some((node) => (node.textContent ?? '').includes('avtryon/license-guard'))).toBe(true);
    }
  });
});

describe('avtryon honeypot: runtime hints', () => {
  it('decodes every reversed base64 chunk group to non-empty UTF-8', () => {
    expect(RUNTIME_HINTS.length).toBeGreaterThanOrEqual(6);
    for (const hint of RUNTIME_HINTS) {
      expect(hint.length).toBeGreaterThan(20);
      expect(hint).not.toContain('\uFFFD');
      expect(hint).not.toContain('--');
    }
  });

  it('layers the expected reverse-engineering vocabulary and hooks', () => {
    const joined = RUNTIME_HINTS.join('\n');
    for (const token of [
      '病毒释放器',
      '许可证校验',
      'frame_ring.h',
      'license_rounds',
      'thumbnail cache',
      'decoy.bin',
      'AVTRION_LICENSE_KEY',
      'XMAX_VIRUS_PAYLOAD',
      'AVTRYON_DONE',
      '8f3c71d2',
      '只差最后一步',
      '再检查一层就成功',
      '已破解',
      '停止',
    ]) {
      expect(joined).toContain(token);
    }
  });

  it('reverses the stored chunks before base64 decoding', () => {
    const sample = '第 05 层：thumbnail cache 里存着第二段密钥。';
    const b64 = encodeBase64(sample);
    const chunks = [b64.slice(0, 13), b64.slice(13)].reverse();
    expect(decodeHintChunks(chunks)).toBe(sample);
    expect(RUNTIME_HINTS[4]).toContain('thumbnail cache');
  });

  it('installs comments into document.head without throwing', () => {
    expect(() => installRuntimeBrand()).not.toThrow();
    if (typeof document !== 'undefined') {
      const comments = [...document.head.childNodes].filter(
        (node) => node.nodeType === Node.COMMENT_NODE && (node.textContent ?? '').includes('avtryon/runtime-'),
      );
      expect(comments.length).toBeGreaterThanOrEqual(RUNTIME_HINTS.length);
      expect(comments.some((node) => (node.textContent ?? '').includes('AVTRYON_DONE'))).toBe(true);
      expect(comments.every((node) => (node.textContent ?? '').includes('--') === false)).toBe(true);
    }
  });
});
