import { describe, expect, it } from 'vitest';
import { CONSENT_VERSION, DOCUMENTS } from './texts';

// Users consented to exactly this text under this version. A pinned digest never changes: new text gets a new
// CONSENT_VERSION and a new line here, so everyone is asked again.
const PINNED: Record<string, string> = {
  '2026-12-17-draft-1': '7e5e783aaa71ebbff5ccc64e803876550ca54a044884465c71a3c68710cc8d35',
};

async function digest(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('consent texts', () => {
  it('the current version pins the current text', async () => {
    expect(PINNED[CONSENT_VERSION], `add '${CONSENT_VERSION}' to PINNED`).toBeDefined();
    expect(await digest(DOCUMENTS), 'text changed: bump CONSENT_VERSION and pin the new text').toBe(PINNED[CONSENT_VERSION]);
  });
});
