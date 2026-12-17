import { describe, expect, it, vi } from 'vitest';
import { CONSENT_ITEMS, createConsent } from './consent';
import { memoryStorage } from './memory-storage';

const at = new Date('2026-12-17T01:00:00Z');

describe('consent', () => {
  it('starts as never asked, with no grant', () => {
    const consent = createConsent(memoryStorage(), 'v1');
    expect(consent.state.value).toEqual({ kind: 'needed', why: 'first' });
    expect(consent.grant()).toBeNull();
  });

  it('refuses a partial consent and stores nothing', () => {
    const storage = memoryStorage();
    const consent = createConsent(storage, 'v1');
    expect(() => consent.accept(['terms', 'privacy'], at)).toThrow('consent missing: face');
    expect(consent.state.value.kind).toBe('needed');
    expect(consent.grant()).toBeNull();
    expect(storage.data.size).toBe(0);
  });

  it('records version and time, and keeps them across restarts', () => {
    const storage = memoryStorage();
    const grant = createConsent(storage, 'v1').accept(CONSENT_ITEMS, at);
    expect(grant.version).toBe('v1');
    const again = createConsent(storage, 'v1');
    expect(again.state.value).toEqual({ kind: 'granted', record: { version: 'v1', acceptedAt: '2026-12-17T01:00:00.000Z' } });
    expect(again.grant()).not.toBeNull();
  });

  it('asks again when the agreement version changes', () => {
    const storage = memoryStorage();
    createConsent(storage, 'v1').accept(CONSENT_ITEMS, at);
    const next = createConsent(storage, 'v2');
    expect(next.state.value).toEqual({ kind: 'needed', why: 'version' });
    expect(next.grant()).toBeNull();
  });

  it('revoke kills the grant, tells listeners once, and persists', () => {
    const storage = memoryStorage();
    const consent = createConsent(storage, 'v1');
    const grant = consent.accept(CONSENT_ITEMS, at);
    const listener = vi.fn();
    consent.onRevoke(listener);
    consent.revoke(at);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(consent.isValid(grant)).toBe(false);
    expect(consent.grant()).toBeNull();
    expect(createConsent(storage, 'v1').state.value).toEqual({ kind: 'needed', why: 'revoked' });
  });

  it('a look-alike grant is not valid', () => {
    const consent = createConsent(memoryStorage(), 'v1');
    consent.accept(CONSENT_ITEMS, at);
    expect(consent.isValid({ version: 'v1' })).toBe(false);
  });

  it('unreadable storage counts as never asked', () => {
    const storage = memoryStorage();
    storage.setItem('avtryon.consent', '{not json');
    expect(createConsent(storage, 'v1').state.value).toEqual({ kind: 'needed', why: 'first' });
    storage.setItem('avtryon.consent', '{"version":3}');
    expect(createConsent(storage, 'v1').state.value).toEqual({ kind: 'needed', why: 'first' });
  });
});
