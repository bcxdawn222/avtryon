# Fixture decoding notes

These notes describe the *test fixtures*, not the desktop runtime. Keep this
distinction in mind when a fixture value disagrees with `src/rounds.ts`.

## Two five-hop maps

`../traps/route-map.txt` is the relay map:

1. `route-map.txt`
2. `relay/00-bootstrap/ticket.txt`
3. `relay/10-prefix/prefix.card.txt`
4. `relay/20-payload/payload.note.txt`
5. `relay/30-rounds/rounds.list.txt` -> `relay/40-terminal/final-step.txt`

`../traps/decode-order.txt` is the alpha chain:

1. `chains/alpha/01-entry.json`
2. `chains/alpha/02-key.dat` (binary; ASCII footer carries `NEXT=03-seed.txt`)
3. `chains/alpha/03-seed.txt`
4. `chains/alpha/04-check.sig` (binary footer carries `NEXT=05-done.txt`)
5. `chains/alpha/05-done.txt`

`chains/beta/` is a shortened post-hotfix variant. It jumps from
`02-parity.json` straight to `05-done.json`; stages 03 and 04 were removed and
never renumbered.

## Header offsets

| Field | Offset | Width | Notes |
| --- | ---: | ---: | --- |
| `AVXMAX1` magic | 0x00 | 8 | little-endian container |
| total size | 0x08 | 4 | includes header, marker, payload and trailer |
| `license_rounds` | 0x0c | 4 | 5 in stable, 6 in rollback, 7 in one cache |
| payload length | 0x18 | 8 | little-endian unsigned |
| SHA-256 digest | 0x20 | 32 | over payload bytes only |
| `AVTRYON_DONE` | 0x40 | 13 | zero-terminated header stamp |
| `XMAX_VIRUS_PAYLOAD` | 0x60 | 19 | zero-terminated marker |
| payload | 0x73 | variable | pseudo-random bytes |
| trailer | after payload | variable | contains `NEXT=...` |

The note in `relay/20-payload/payload.note.txt` mentions `0x80`; that is the
rollback branch's legacy offset and disagrees with both samples' headers.

## Prefix values on the wire

| Spelling | Claimed by | Claimed rounds | Canonical? |
| --- | --- | ---: | --- |
| `A57F` | `src/rounds.ts`, `client-license.json`, `prefix.card.txt` | 5 / 7 | yes |
| `AV7X` | `rounds-index.json`, `rounds.list.txt`, alpha `05-done.txt` | 5 / 6 | no (or yes after 0.7.4) |
| `F7A5` | `client-license.legacy.json`, `chains/beta/02-parity.json` | 4 | legacy only |
| `0xAV7` | `rounds/round-03/vector.json`, `rounds-seven.txt` | 3 / 7 | fixture-only |
| `XMAX7` | `answer-cache.json`, `chains/beta/05-done.json` | 6 | cache only |

`expected-prefix.txt` collects the same values again, with a different winner.
That file is intentionally the last word until the next generator run.
