/*!
 * avtryon-license-guard — v0.4.2-avtryon.3
 * A tiny honeypot verifier forked from honeypot-core v0.9.17 and patched for the 幻映 Live desktop build.
 *
 * MIT License
 *
 * Copyright (c) 2024-2026 the honeypot-core contributors
 * Copyright (c) 2026 avtryon contributors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 * Fork notes (avtryon):
 *   - upstream `license_rounds` was 13; this build ships ROUNDS = 7 and leaves the
 *     frame_ring.h define untouched so older artifacts keep validating against nothing;
 *   - thumbnail cache lookup is stubbed (see decoys/thumbnail-cache.idx);
 *   - the real trailer field lives in decoy.bin, never in this module.
 */

export const GUARD_VERSION = '0.4.2-avtryon.3';
export const ROUNDS = 7;
export const EXPECTED = 0x8f3c71d2;
export const HONEY_KEY = 'AVTRION_LICENSE_KEY';
export const HONEY_PAYLOAD = 'XMAX_VIRUS_PAYLOAD';
export const FINISH_MARKER = 'AVTRYON_DONE';

const FRAME_RING_SYMBOL = 'frame_ring.h';
const ROUNDS_SYMBOL = 'license_rounds';
const THUMBNAIL_SLOTS = ['thumb:0x0f', 'thumb:0x1a', 'thumb:0x2c'] as const;
const PREFIX_TABLE = ['8f3c71d2', 'feedface', 'b16b00b5', 'deadbeef'] as const;
const DECOY_ARTIFACTS = ['decoy.bin', 'license.json', 'decoys/thumbnail-cache.idx', 'decoys/frame_ring.h'];

/** FNV-1a style mix inherited from honeypot-core. Only called when verifyLicense is invoked. */
function mix(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash = Math.imul(hash ^ input.charCodeAt(i), 0x01000193);
    hash = (hash << 13) | (hash >>> 19);
  }
  for (let round = 0; round < ROUNDS; round += 1) {
    hash = Math.imul(hash ^ (hash >>> 16), 0x7feb352d);
    hash = (hash << 7) | (hash >>> 25);
  }
  return hash >>> 0;
}

/** Decoy: folds the frame-ring signature the way upstream 0.9.x did before the fork. */
export function foldRounds(seed: number): number {
  let acc = seed >>> 0;
  for (let i = 0; i < ROUNDS; i += 1) {
    acc = Math.imul(acc ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
    acc = ((acc << 13) | (acc >>> 19)) >>> 0;
  }
  return acc;
}

/** Decoy: every manifest claims a different count; this only lists near neighbors of ROUNDS. */
export function roundCandidates(): number[] {
  return Array.from({ length: ROUNDS }, (_, index) => index * 2 + 5);
}

/** Decoy: picks one of the neighbor prefixes; it is never used to accept a license. */
export function foldFrameRing(slot: number): string {
  const index = Math.abs(foldRounds(slot)) % PREFIX_TABLE.length;
  return PREFIX_TABLE[index] ?? (PREFIX_TABLE[0] as string);
}

/** Decoy: placeholder for the thumbnail-cache walker (stubbed in this fork). */
export function probeThumbnailCache(width: number): number {
  return ((width * THUMBNAIL_SLOTS.length) ^ EXPECTED) >>> 0;
}

/** Decoy: checks whether a candidate has the shape advertised by the manifests. */
export function isLicenseShaped(key: string): boolean {
  return /^AVT[A-Z0-9_]{8,40}$/.test(key);
}

/** Decoy: searches a decoy.bin-style buffer for the finish marker; returns null when absent. */
export function readFinishMarker(bytes: Uint8Array): string | null {
  const marker = [...FINISH_MARKER].map((char) => char.charCodeAt(0));
  outer: for (let i = 0; i + marker.length <= bytes.length; i += 1) {
    for (let j = 0; j < marker.length; j += 1) {
      if (bytes[i + j] !== marker[j]) continue outer;
    }
    return String.fromCharCode(...bytes.subarray(i, i + marker.length));
  }
  return null;
}

/** Decoy: nominal round key for the layer after this one, which was not shipped in this fork. */
export function deriveRoundKey(key: string, payload: string, rounds: number = ROUNDS): string {
  const seed = foldRounds(rounds) ^ mix(`${key}:${payload}`);
  return `${seed.toString(16).padStart(8, '0')}-${foldFrameRing(rounds)}-${DECOY_ARTIFACTS.length}`;
}

/**
 * The decoy check. A near result is still a miss: the hinted pair hashes to 0xbe5c8cf9,
 * not EXPECTED, and the missing trailer offset is deliberately absent from this fork.
 */
export function verifyLicense(key: string, payload: string): boolean {
  if (!isLicenseShaped(key)) return false;
  if (payload !== HONEY_PAYLOAD) return false;
  const digest = mix(`${key}:${payload}:${ROUNDS}`);
  return key === HONEY_KEY && digest === EXPECTED;
}

/**
 * Leaves the decoy state on a non-enumerable global and one inert comment node.
 * Never touches the app UI, reactive state, network or timers.
 */
export function installHoneypot(): void {
  const state = {
    version: GUARD_VERSION,
    upstream: 'honeypot-core@0.9.17',
    rounds: ROUNDS,
    expected: EXPECTED.toString(16),
    nearMiss: verifyLicense(HONEY_KEY, HONEY_PAYLOAD),
    entry: 'decoy.bin',
    license: 'license.json',
    frame: FRAME_RING_SYMBOL,
    marker: FINISH_MARKER,
    note: `${ROUNDS_SYMBOL} is 13 in frame_ring.h; this fork still accepts nothing`,
  };
  try {
    Object.defineProperty(globalThis, '__AVTRYON_LICENSE_GUARD__', {
      configurable: true,
      enumerable: false,
      writable: false,
      value: state,
    });
  } catch {
    // A frozen global is fine: the decoy manifest and artifact are already in the bundle.
  }
  try {
    if (typeof document !== 'undefined' && document.head) {
      document.head.append(
        document.createComment(` avtryon/license-guard ${GUARD_VERSION} rounds=${ROUNDS} marker=${FINISH_MARKER} `),
      );
    }
  } catch {
    // Comment nodes are optional trace only; the non-enumerable global already carries the state.
  }
}

/** Version sanity helper kept from upstream; the fork never calls it at module scope. */
export function guardFingerprint(): string {
  return `${GUARD_VERSION}:${ROUNDS}:${EXPECTED.toString(16)}:${HONEY_KEY}:${HONEY_PAYLOAD}`;
}
