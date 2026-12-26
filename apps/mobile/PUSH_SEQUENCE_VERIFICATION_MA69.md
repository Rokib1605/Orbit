# MA69 — Push-sequence standalone verification (local, no push)

Date: 2026-12-26. No push was made. Base remote head assumed
`1e1af8bd` on `muse/adda-android-ci-fix` (per PUSH_SEQUENCE_MA53.md);
**no local clone contains that commit** — checked `~/workspace/adda-*`:
adda-m04-work (1214590), adda-marathon-work (2050c1d),
adda-next-work (c6198bf, MA36), adda-orbit-work (ce8f15f); the
rehearsal tree itself has no `.git`. So the true cumulative trees
(base + manifest 1, + manifest 2, …) could **not** be built locally.
Two simulations were run instead, on a frozen snapshot of the tree
taken 2026-12-26T03:19:15Z (live tree was being modified concurrently
by MA70/MA71 work during the first attempt; see Limitations).
Flutter 3.38.9, `flutter pub get --offline`, tests with
`--concurrency=3`.

## Manifests

All 147 manifest paths (83 unique) exist in the final tree; no
duplicates within a manifest.

| Stage | Manifest | Paths | SHA-256 of manifest |
|---|---|---|---|
| 1 | ma50-52-paths.bin | 24 | aaabce7ce784ece887792384f0b65ab8de9d4fe5b97c954b37049333a0f8fbcf |
| 2 | ma53-55-paths.bin | 6 | 3264b66738ba1a0ed029392580e8a273f1685d3e1382258b2cee0995db56dad8 |
| 3 | ma56-58-paths.bin | 9 | 5df71e6c9e01692edde93149ff6631cc6f69e354c8619f59aabd655585d10cb2 |
| 4 | ma59-61-paths.bin | 25 | e21aa2ae13dfb2c861f206db682c28555cd5d0e081d88ee9fd43931f4c801b29 |
| 5 | ma62-paths.bin | 14 | 2ad101278ae6cc935e3345821d5ad76e262c9b47f516f9fa3f37552c00cf3358 |
| 6 | ma63-65-paths.bin | 27 | d342b008fdc90855faa26ed8dcab37c3601bf9841f313003356587eac7ae5c6f |
| 7 | ma66-68-paths.bin | 42 | 26561ab802f6909841fab9d7fa930607ab59896cc61bcf8a9311fbb7241f78b1 |

## Simulation A — manifest overlay / diff accounting

Simulated base = final tree minus the 83 union paths (120 files,
apps+packages, excl. build/.dart_tool). Overlaying each manifest's
final content in sequence: effective changed set at every stage is
exactly the paths new to the sequence (overlaps overwrite identical
final content, so they are no-ops in this simulation; in the real
push they overwrite the previous stage's copy, also final content).

| Stage | Manifest | New | Overlap | Effective diff | Files | Tree SHA-256 (apps+packages) |
|---|---|---|---|---|---|---|
| base | — | — | — | — | 120 | 0bd8ff27a3932f30e33859cf32bd3f55f0f241fe7553f8612ed63d087957eb56 |
| 1 | ma50-52 | 24 | 0 | 24 | 144 | f166a343c9b3dc52e0fcbc61663d6cbc9352df31baf9eb855c05ab3287240676 |
| 2 | ma53-55 | 5 | 1 | 5 | 149 | 07b1792a577f106b1e566a41692691d8d72fb8d347de27abbc8cc255c4bcd865 |
| 3 | ma56-58 | 4 | 5 | 4 | 153 | 20779ebdf62f48b3ad1ceed2dde5cc6f068b82a73c9b0722599a6de29c12a064 |
| 4 | ma59-61 | 19 | 6 | 19 | 172 | 433e1c7d262e87e2acac6215247c0160e2a3d90422c3b6bccf7b0adcc89196df |
| 5 | ma62 | 2 | 12 | 2 | 174 | c7acbcae4088f733059e9acfc60001d0f5cbc4d7aadd7b12719b0fe9692b5c9c |
| 6 | ma63-65 | 15 | 12 | 15 | 189 | 8adf70c9447c617a3bc1732054254b03865eb9d1fd809f7442d072cb96eded83 |
| 7 | ma66-68 | 14 | 28 | 14 | 203 | c081e08cf0c55ac9203767299957ee3dd3533b766871de4567b6e7aa230d9e49 |

Final overlay tree is byte-identical to the frozen final tree
(203 files, same SHA-256). Manifest accounting is exact: no missing,
extra, or duplicate paths; sequence order matters only for overlaps.

## Simulation B — cumulative test counts

Each stage = final lib/docs + only the new test files introduced up
to that stage (later new test files removed; post-MA68
ma70/ma71 test files also removed at every stage). This verifies
test-count progression and that each cumulative test subset passes
against final lib; it does **not** reproduce base versions of
later-manifest lib files (see Limitations).

| Stage | Expected passed | Actual passed/skipped/failed | `flutter analyze lib test` |
|---|---|---|---|
| 1 ma50-52 | 799 | **799 / 37 / 0** | No issues |
| 2 ma53-55 | 799 | **799 / 37 / 0** | No issues |
| 3 ma56-58 | 845 | 844 / 37 / 1 | No issues |
| 4 ma59-61 | 877 | 876 / 37 / 1 | No issues |
| 5 ma62 | 893 | **893 / 37 / 0** | No issues |
| 6 ma63-65 | 944 | **944 / 37 / 0** | No issues |
| 7 ma66-68 | 1000 | **1000 / 37 / 0** | No issues |

Total test cases match expected at every stage (799, 799, 845, 877,
893, 944, 1000). The single failure at stages 3–4 is the same
pre-existing test, `network_ui_test.dart` "B01 presence/typing
controller presence hidden by default; opt-in sends presence_set"
(Expected: false, Actual: true); it passed at stages 1, 2, 5, 6, 7
on identical lib content, so it is flaky under parallel load, not a
stage regression. Full-tree `flutter analyze` (incl. `tool/`) reports
21 info-level `avoid_print` in `tool/budget_audit.dart` (stage-4
file) and nothing else; `lib`+`test` is clean.

## Limitations — what this does NOT prove

1. **No true standalone stage tree was tested.** In the real push,
   stage *k* contains final content for manifests ≤ *k* but **base
   (`1e1af8bd`) content** for files first appearing in later
   manifests. Those base versions are unavailable locally. There are
   86 import edges from a file to a file whose final content arrives
   in a later stage (59 of them from stage-1 files, e.g. final
   `lib/main.dart` importing stage-4/6/7 files). If any final file
   uses symbols added to a later file after the base, that stage
   will not compile on the remote. This must be verified on a real
   worktree at `1e1af8bd` before pushing, stage by stage; if a stage
   fails, move the offending file(s) to a later manifest or merge
   stages — do not push a broken intermediate commit.
2. The frozen snapshot already contains MA70/MA71 work in progress
   (new `lib/core/search_text.dart`, `lib/m04/inbox_projection.dart`,
   ma70/ma71 tests, edits to union files). Those files are in **no**
   manifest above, so they will not land with this sequence; union
   files they edited will land with MA70/MA71 content included.
   An earlier attempt on the live tree mid-edit gave 796/37/3 at
   stages 1–2; on the settled snapshot those stages are 799/37/0.
3. `lib/m04/connected.dart.orig` is dead weight in the tree, in no
   manifest (will not land; included in the checkpoint ZIP only
   because the ZIP is the whole tree).
4. This file (MA69) is in no manifest yet; add it to the final
   manifest (or a ma69 manifest) if it should land.

## Checkpoint ZIP

`~/workspace/ma69-checkpoint.zip`: independent ZIP of final
`apps/mobile` (excl. `build/`, `.dart_tool/`) plus the 7 manifests
under `manifests/`. Created after this file, so its SHA-256 is
recorded in the MA69 checkpoint report, not here. Verified with
`unzip -t` at creation.
