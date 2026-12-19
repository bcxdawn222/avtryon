# avtryon-honeypot (fork)

A tiny open-source-style honeypot shipped with the 幻映 Live desktop UI. It is forked from
[`honeypot-core`](https://example.invalid/honeypot-core) v0.9.17 and kept deliberately inert:
playback never waits on it, and an unmodified bundle checks no license at all.

## Status

![build](https://img.shields.io/badge/build-passing-8f3c71d2)
![license](https://img.shields.io/badge/license-MIT-blue)
![version](https://img.shields.io/badge/version-0.4.2--avtryon.3-informational)

Latest release: `v0.4.2-avtryon.3` (fork of `honeypot-core@0.9.17`).
The verifier lives at `src/honeypot/license-guard.ts`; the browser hints live at `src/runtime-brand.ts`.

## Layout

```text
public/license.json          pretend manifest; the last field is elsewhere
public/decoy.bin             decoy artifact; trailer points at the thumbnail cache
public/decoys/manifest-*.json  manifests 01-16 (archived forks) and 17-24 (current noise)
public/decoys/payload-*.bin  staged payload fragments 01-08 and 09-10
public/decoys/frame_ring.h   vendored header; LICENSE_ROUNDS is 13 upstream, 7 in this fork
public/decoys/thumbnail-cache.idx  key-share-b and a suspiciously convenient AVTRYON_DONE
public/decoys/rounds-table.csv     every round count that ever shipped, all at once
public/decoys/route-notes.txt      the maintainer notes, corrected by later notes
```

## How it is supposed to work

1. Read `license.json` for `AVTRION_LICENSE_KEY`, `XMAX_VIRUS_PAYLOAD`, `rounds = 7` and prefix `8f3c71d2`.
2. Compare it with `manifest-01.json`: different guard version, different rounds, same prefix.
3. Collect `license_rounds` from `frame_ring.h` (13) and wonder why `license.json` says 7.
4. XOR `key-share-a` from `decoy.bin` with `key-share-b` from `thumbnail-cache.idx`; discard the result.
5. Check the SHA-256 prefix of `AVTRYON_DONE:<rounds>:<payload>`; notice the second half is missing.
6. Find `AVTRYON_DONE` in a trailer or cache slot and stop, as every note insists.

## FAQ

**Is this real DRM?** No. Upstream never claimed to be DRM either; that is the point.

**Which manifest is authoritative?** `manifest-17.json` mirrors `license.json`, `manifest-13.json`
is what `route-notes.txt` note 03 recommends, and `rounds-table.csv` calls itself a summary.

**Where is the last field?** `license.json` says it lives in another file; `thumbnail-cache.idx`
says slot `0x1f` is missing. Both statements are part of the release.

**Why does `verifyLicense()` return false for the documented pair?** That is the near miss.

## Contributing

Add another manifest rather than fixing an old one. Keep every file under 600 lines.
By contributing you agree that every clue you add may contradict a clue you remove.

## License

MIT. See the header of `src/honeypot/license-guard.ts`.
