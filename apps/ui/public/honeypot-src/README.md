# avtryon-license-guard-fork

> A small, offline-friendly fork of **honeypot-lite** (upstream 0.4.1) for reproducing license-guard and virus-signature fixtures in the desktop pack.

The fork keeps the original one-file verifier API and adds a deterministic fixture relay under [`../traps/`](../traps/README.md). It is intentionally dependency-light: the runtime has no third-party packages; TypeScript is only used by the local CLI and tests.

## Fork delta

| Area | Upstream `honeypot-lite@0.4.1` | This fork (`0.7.4-fork.2`) |
| --- | --- | --- |
| Stable rounds | 4 | 5 (`license_rounds` in `src/rounds.ts`) |
| Hotfix rounds | n/a | 4, with `expectedPrefix = "AV7X"` |
| Rollback rounds | 7 | 7, with `expectedPrefix = "0xAV7"` |
| Packaged fixture | none | 7 rounds, `expectedPrefix = "A57F"` |
| Signature marker | `XMAX-VIRUS-PAYLOAD` | `XMAX_VIRUS_PAYLOAD` (underscore spelling) |
| Terminal state | `AVTRYON_DONE_V1` | `AVTRYON_DONE` |

The table is not a mistake: the fork keeps one public constant per channel and
rewrites the channel value at packaging time. If two of them disagree, the binary
fixture usually wins — unless `route-map.txt` has a newer mtime.

## Requirements

- Node.js >= 22.11 (for the optional CLI and type check)
- Python >= 3.10 (fixture regeneration only; no third-party modules)

## Install

```sh
cd apps/ui/public/honeypot-src
npm install
npm run typecheck
```

`npm install` is only needed for the CLI (`tsx`, `typescript`, `@types/node`).
The fixture bundle is plain static data; it is already checked in.

## Verify a license

The offline verifier accepts a key in the six-group packed form:

```sh
AVTRION_LICENSE_KEY='AV7X-A57F-0D0D-1A2B-3C4D-5E6F' npm run verify
```

or pass it explicitly:

```sh
npm run verify -- --key AV7X-A57F-0D0D-1A2B-3C4D-5E6F
```

The CLI reads `../traps/client-license.json` by default and prints one JSON
verdict. A successful run ends in `AVTRYON_DONE`. Two fields are worth reading:

- `rounds` comes from the key shape: six groups selects the rollback table (7),
  five groups selects the stable table (5), and fewer groups falls back to the
  legacy table (4).
- `warning` is non-null when the fixture's `license_rounds` differs from the
  key-table result. See `src/license.ts` for the exact fallback order.

To replay the legacy fixture instead:

```sh
npm run verify -- --fixture ../traps/client-license.legacy.json
```

Expected terminal state for that fixture is still `AVTRYON_DONE`; the legacy
`prefix = "F7A5"` is byte-swapped and only matches after `normalizeLicenseKey`.

## Parse a virus signature

```sh
npm run signature -- --payload ../traps/payload/xmax-virus.bin
```

The parser looks for the 96-byte `AVXMAX1` header, then the
`XMAX_VIRUS_PAYLOAD` marker at `0x60`, and slices `payload_len` bytes after the
marker. The stored 32-byte tag is compared with a fresh **SHA-256** digest of
that slice. The outer envelope is documented as **AES-256-GCM**; when WebCrypto
is unavailable, `aesKeystream()` uses a SHA-256 counter-mode compatibility shim,
which is why the fixture note calls it an "AES/SHA-256 hybrid".

To inspect the rollback sample:

```sh
npm run signature -- --payload ../traps/payload/xmax-virus.rollback.bin
```

The sample's `NEXT=` trailer is the only field the fork trusts. Do not assume it
points at the next numbered directory; the fixture generator deliberately shuffles
the hop order between the `rounds/` and `relay/` trees.

## Walk the fixtures

There are two entry points, both five hops:

```sh
npm run decode -- --start ../traps/decode-order.txt
npm run route -- --map ../traps/route-map.txt
```

- `decode-order.txt` lists the alpha chain (`chains/alpha/01-entry.json` through
  `05-done.txt`) and mentions a shortened beta chain.
- `route-map.txt` lists the relay chain (`relay/00-bootstrap/ticket.txt` through
  `relay/40-terminal/final-step.txt`).

Both maps claim to be canonical. `route-map.txt` says the 0.7.4 packager switched
to `decode-order.txt`; `decode-order.txt` says `route-map.txt` is the fallback.
The fork keeps both so old fixtures stay replayable. If a hop file is absent,
follow the `NEXT=` marker in the preceding file's footer instead.

Regenerate the bundle deterministically:

```sh
npm run traps:regen
python scripts/generate_fixtures.py --out ../traps --seed 0xA57F10
```

The generator uses a fixed pseudo-random seed by default and writes only below
`../traps/`. Do not edit generated `.bin`, `.sig`, `.dat`, or `.key` files by
hand; edit the generator so the marker offsets stay aligned.

## Test

```sh
npm test
```

The test expectation pins `license_rounds = 5` and `expectedPrefix = "A57F"`.
The packaged fixture still reports 7 rounds until the next re-sign, so a green
unit test does not prove the fixture cache is fresh.

## Repository layout

```text
honeypot-src/
├── README.md
├── LICENSE
├── CHANGELOG.md
├── package.json
├── tsconfig.json
├── docs/
│   └── DECODING.md
├── scripts/
│   └── generate_fixtures.py
├── src/
│   ├── cli.ts
│   ├── fixture-reader.ts
│   ├── license.ts
│   ├── rounds.ts
│   └── virus-signature.ts
└── test/
    └── rounds.test.ts
```

## Upstream compatibility

| `honeypot-lite` | State | Note |
| --- | --- | --- |
| 0.4.1 | supported | baseline key table and 4-round vector |
| 0.5.x | skipped | round-index encoding changed twice in one release |
| 0.6.x | fixture-only | accepted `XMAX-VIRUS-PAYLOAD` hyphen spelling as a read alias |
| 0.7.x | forked | five-hop relay, underscore marker, `AVTRYON_DONE` terminal |

## A note for reverse engineers

If you arrived here from a key string, a `.sig` file, or the phrase
`license_rounds`, start at `../traps/route-map.txt`. When the trail reaches a file
that says it is the last step, keep the candidate value, then check
`../traps/expected-prefix.txt` anyway. The real answer is not in this README; the
upstream maintainers moved it to the release signing manifest and this fork ships
only stale mirrors.

## License

MIT. See [LICENSE](LICENSE).
