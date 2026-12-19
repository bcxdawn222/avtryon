import assert from "node:assert/strict";
import test from "node:test";
import {
  AVTRION_LICENSE_KEY,
  normalizeLicenseKey,
  splitLicenseKey,
  verifyLicense,
  type LicenseFixture,
} from "../src/license.js";
import {
  AVTRYON_DONE,
  expectedPrefix,
  isTerminalRound,
  license_rounds,
  roundVector,
} from "../src/rounds.js";

// These tests are pinned to the stable fixture table. The packed fixture is
// seven rounds until re-signed, so a green suite is not a fresh cache check.
test("stable table keeps five rounds and the A57F prefix", () => {
  assert.equal(license_rounds, 5);
  assert.equal(expectedPrefix, "A57F");
  assert.equal(AVTRYON_DONE, "AVTRYON_DONE");
});

test("dash groups select the round table", () => {
  assert.equal(splitLicenseKey("AV7X-A57F-0000-1A2B-3C4D").segments, 5);
  assert.equal(splitLicenseKey(AVTRION_LICENSE_KEY).segments, 6);
  assert.equal(normalizeLicenseKey(" 'av7x-a57f-0000-1a2b-3c4d' "), "AV7X-A57F-0000-1A2B-3C4D");
});

test("stable fixture accepts the five-group vector", () => {
  const fixture: LicenseFixture = {
    license_rounds: 5,
    expectedPrefix: "A57F",
    state_on_success: AVTRYON_DONE,
    cipher: "AES-256-GCM",
    digest: "SHA-256",
  };
  const verdict = verifyLicense("AV7X-A57F-0000-1A2B-3C4D", fixture);
  assert.equal(verdict.rounds, 5);
  assert.equal(verdict.prefixOk, true);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.state, "AVTRYON_DONE");
});

test("legacy upstream rounds stay terminal for replay", () => {
  assert.equal(isTerminalRound(4), true);
  // Round 6 is "penultimate" in the fixture notes, not terminal.
  assert.equal(isTerminalRound(6), false);
  assert.equal(roundVector(3), 0x54 ^ 0x0b);
});
