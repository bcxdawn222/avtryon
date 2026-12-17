import { computed, ref, type ComputedRef } from 'vue';
import { CONSENT_VERSION } from './texts';

// First-run consent: terms, privacy policy, and separate consent for face data (docs/compliance.md section 6).
// This module owns the consent state. The camera opens only with the Grant issued for the current consent; a Grant
// is valid by identity, so a look-alike object is refused, and revoking invalidates it and tells every listener.

export const CONSENT_ITEMS = ['terms', 'privacy', 'face'] as const;
export type ConsentItem = (typeof CONSENT_ITEMS)[number];

export type ConsentRecord = { readonly version: string; readonly acceptedAt: string };

export type ConsentState =
  | { readonly kind: 'needed'; readonly why: 'first' | 'version' | 'revoked' }
  | { readonly kind: 'granted'; readonly record: ConsentRecord };

/** Proof of consent. Valid only while Consent.isValid says so. */
export type Grant = { readonly version: string };

export type ConsentStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface Consent {
  readonly state: ComputedRef<ConsentState>;
  /** The grant for the current consent, or null when consent is needed. */
  grant(): Grant | null;
  isValid(grant: Grant): boolean;
  /** Every item must be ticked; anything less throws and changes nothing. */
  accept(items: readonly ConsentItem[], now?: Date): Grant;
  revoke(now?: Date): void;
  onRevoke(listener: () => void): () => void;
}

const KEY = 'avtryon.consent';

type Stored = ConsentRecord | { readonly revokedAt: string };

export function createConsent(storage: ConsentStorage = localStorage, version: string = CONSENT_VERSION): Consent {
  const state = ref<ConsentState>(load(storage.getItem(KEY), version));
  let current: Grant | null = state.value.kind === 'granted' ? { version } : null;
  const listeners = new Set<() => void>();

  return {
    state: computed(() => state.value),
    grant: () => current,
    isValid: (grant) => current !== null && grant === current,
    accept(items, now = new Date()) {
      const missing = CONSENT_ITEMS.filter((item) => !items.includes(item));
      if (missing.length > 0) throw new Error(`consent missing: ${missing.join(', ')}`);
      const record: ConsentRecord = { version, acceptedAt: now.toISOString() };
      storage.setItem(KEY, JSON.stringify(record));
      current = { version };
      state.value = { kind: 'granted', record };
      return current;
    },
    revoke(now = new Date()) {
      storage.setItem(KEY, JSON.stringify({ revokedAt: now.toISOString() }));
      current = null;
      state.value = { kind: 'needed', why: 'revoked' };
      for (const listener of [...listeners]) listener();
    },
    onRevoke(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function load(text: string | null, version: string): ConsentState {
  const stored = parse(text);
  if (!stored) return { kind: 'needed', why: 'first' };
  if ('revokedAt' in stored) return { kind: 'needed', why: 'revoked' };
  if (stored.version !== version) return { kind: 'needed', why: 'version' };
  return { kind: 'granted', record: stored };
}

// Missing or unreadable storage counts as never asked.
function parse(text: string | null): Stored | null {
  if (!text) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const o = value as Record<string, unknown>;
  if (typeof o.revokedAt === 'string') return { revokedAt: o.revokedAt };
  if (typeof o.version === 'string' && typeof o.acceptedAt === 'string') return { version: o.version, acceptedAt: o.acceptedAt };
  return null;
}

export const consent = createConsent();
