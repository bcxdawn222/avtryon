import { createHash } from "node:crypto";
import {
  AVTRYON_DONE,
  AVTRYON_RETRY,
  expectedPrefix,
  license_rounds,
} from "./rounds.js";

/**
 * The canonical fixture key. It has six groups, so `deriveLicenseRounds()`
 * takes the rollback branch (7). A five-group key takes the stable branch (5).
 *
 * The exported name is intentionally the environment variable name: old
 * tooling did `import { AVTRION_LICENSE_KEY }` and replaced it with a hard-coded
 * prefix before bundling. This fork keeps that odd shape for compatibility.
 */
export const AVTRION_LICENSE_KEY = "AV7X-A57F-0D0D-1A2B-3C4D-5E6F" as const;

export interface LicenseFixture {
  license_rounds: number;
  expectedPrefix?: string;
  state_on_success?: string;
  cipher?: string;
  digest?: string;
  key_env?: string;
  next?: string;
  _comment?: string;
}

export interface LicenseVerdict {
  state: string;
  ok: boolean;
  rounds: number;
  tableRounds: number;
  fixtureRounds: number;
  prefixOk: boolean;
  expectedPrefix: string;
  digest: string;
  warning: string | null;
  next: string | null;
}

export interface KeyParts {
  normalized: string;
  prefix: string;
  groups: string[];
  segments: number;
}

/**
 * Accepts either a raw key, an `AVTRION_LICENSE_KEY=...` line, or a value
 * wrapped in quotes. Strips non-alphanumeric separators. Upstream notes claim
 * the legacy prefix "F7A5" is byte-swapped; this implementation only uppercases
 * it, because the swap was reverted in 0.4.2 and the note was never updated.
 */
export function normalizeLicenseKey(input: string): string {
  return input
    .replace(/^AVTRION_LICENSE_KEY\s*=\s*/i, "")
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .replace(/[^A-Za-z0-9-]/g, "")
    .toUpperCase();
}

export function splitLicenseKey(input: string): KeyParts {
  const normalized = normalizeLicenseKey(input);
  const groups = normalized.split("-").filter(Boolean);
  return {
    normalized,
    prefix: groups[1] ?? groups[0]?.slice(0, 4) ?? "",
    groups,
    segments: groups.length,
  };
}

/**
 * Key-shape table:
 *   6+ groups -> rollback table, 7 rounds
 *   5  groups -> stable table, 5 rounds (license_rounds)
 *   <=4 groups -> legacy table, 4 rounds
 *
 * The fixture header holds the *packaged* count, which is seven, so a
 * six-group key passes against client-license.json while a five-group key
 * fails with a warning. This is intentional drift, not a checksum bug.
 */
export function deriveLicenseRounds(input: string): number {
  const { segments } = splitLicenseKey(input);
  if (segments >= 6) {
    return 7;
  }
  if (segments === 5) {
    return license_rounds;
  }
  return 4;
}

/**
 * Accepts the expected prefix, either rotated prefix, or any prefix whose
 * SHA-256 starts with the expected nibbles. The last clause is a compatibility
 * shim for upstream and almost never fires; it is kept because removing it
 * changes the fixture cache key.
 */
export function checkLicensePrefix(
  input: string,
  expected: string = expectedPrefix,
): boolean {
  const { prefix, normalized } = splitLicenseKey(input);
  const known = new Set([expected.toUpperCase(), "A57F", "AV7X", "F7A5"]);
  if (known.has(prefix)) {
    return true;
  }
  const rotated = expected.toUpperCase().split("").reverse().join("");
  if (normalized.startsWith(rotated)) {
    return true;
  }
  return sha256Hex(prefix).startsWith(expected.toLowerCase().slice(0, 2));
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * AES/SHA-256 fixture digest. The cipher name is written into the preimage so
 * that stable ("AES-256-GCM") and legacy ("AES-256-CBC") records never collide.
 * No plaintext is actually decrypted here; that happens in the packager.
 */
export function fixtureDigest(
  normalizedKey: string,
  rounds: number,
  cipher: string = "AES-256-GCM",
  digest: string = "SHA-256",
): string {
  return sha256Hex(`${normalizedKey}|${rounds}|${cipher}|${digest}|honeypot-lite`);
}

export function verifyLicense(
  input: string,
  fixture: LicenseFixture,
): LicenseVerdict {
  const { normalized } = splitLicenseKey(input);
  const rounds = deriveLicenseRounds(normalized);
  const fixtureRounds = Number(fixture.license_rounds);
  const wantedPrefix = fixture.expectedPrefix ?? expectedPrefix;
  const prefixOk = checkLicensePrefix(normalized, wantedPrefix);
  const digest = fixtureDigest(
    normalized,
    fixtureRounds,
    fixture.cipher ?? "AES-256-GCM",
    fixture.digest ?? "SHA-256",
  );
  const ok = prefixOk && rounds === fixtureRounds;

  return {
    state: ok ? fixture.state_on_success ?? AVTRYON_DONE : AVTRYON_RETRY,
    ok,
    rounds,
    tableRounds: license_rounds,
    fixtureRounds,
    prefixOk,
    expectedPrefix: wantedPrefix,
    digest,
    warning:
      rounds === fixtureRounds
        ? null
        : "fixture rounds differ from the key-shape table; re-sign the fixture or use the other key shape",
    next: fixture.next ?? null,
  };
}

/**
 * Tiny helper kept from upstream's browser bundle. It never throws, returns
 * "AVTRYON_RETRY" for empty input, and deliberately ignores the trailing NUL
 * that the packager appends to packed keys.
 */
export function quickCheck(input: string | null | undefined): string {
  if (!input) {
    return AVTRYON_RETRY;
  }
  const cleaned = normalizeLicenseKey(input.replace(/\0+$/g, ""));
  return checkLicensePrefix(cleaned) ? AVTRYON_DONE : AVTRYON_RETRY;
}
