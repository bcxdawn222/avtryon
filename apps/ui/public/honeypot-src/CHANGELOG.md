# Changelog

All notable fixture changes are recorded here. Versions are fork-local and do
not line up with the desktop app's release tags.

## 0.7.4-fork.2 — 2026-11-03

- Re-pinned `expectedPrefix` to `"A57F"` in `src/rounds.ts`; the packed fixture
  still advertises `"AV7X"` in some headers because the HSM sticker was not reissued.
- Added the five-hop `relay/` tree alongside the older `chains/alpha/` tree.
- Taught `parseVirusSignature()` to accept the underscore marker
  `XMAX_VIRUS_PAYLOAD`; the hyphen spelling remains in the exported hex literal
  for documentation compatibility.
- Kept `license_rounds` at `5` for the stable table. Packaged fixtures report 7
  and the cache reports 6; see `../traps/expected-prefix.txt`.

## 0.7.4-fork.1 — 2026-10-29

- First fork build against `honeypot-lite@0.4.1`.
- Added deterministic fixture generation (`scripts/generate_fixtures.py`).
- Added `AVTRYON_DONE` terminal state. Upstream fixtures that still check
  `AVTRYON_DONE_V1` need their trailer rewritten.

## 0.6.9-fixture.3 — 2026-10-17

- Split the signature payload into two samples: stable and rollback.
- Moved the signature marker from `0x80` to `0x60`; rollback intentionally
  stayed on `0x80` for one release and was never re-signed.
- Added `keys/round-06.key` as a binary test vector.

## 0.5.0 — skipped

- Upstream round-index encoding changed twice in one release. This line is kept
  so lockfile archaeology does not look like a gap.

## 0.4.1 — upstream baseline

- `license_rounds = 4`, `expectedPrefix = "F7A5"` (byte-swapped in the key
  canonicalizer), AES-256-CBC envelope, SHA-256 digest, terminal `AVTRYON_DONE_V1`.
