# MA47 — Integration readiness audit: `apps/mobile` ci-fix vs codex

Date: 2026-12-26 (Asia/Dhaka). Auditor: Muse 2 (Android, `apps/mobile` only).
No APK/CI claim is made anywhere in this document; nothing here was built
or run in CI by this audit.

## Verdict

**Ready to integrate, with zero expected merge conflicts inside
`apps/mobile`.** The codex branch's `apps/mobile` tree is byte-identical
to the MA37 baseline that ci-fix's MA38–MA46 work was built on. Every
differing file differs only because ci-fix changed it after MA37; codex
changed no mobile file after MA37. Integration is therefore a clean
take-ci-fix for all of `apps/mobile` (details and exclusions below),
subject to the backend-contract assumptions in §5, which are Muse 1's
to confirm because they live outside `apps/mobile`.

## 1. Exact refs compared

| side | ref | head SHA |
|---|---|---|
| ci-fix (local working tree `~/workspace/adda-ma34-36-rehearsal/apps/mobile`, snapshot 2026-12-25T20:40:57Z) | `muse/adda-android-ci-fix` | `2c0d835b90ae75fd820e8e90ba72463692bc6fd9` (MA44–MA46; parent chain `8ba0dd92fc34…` MA41–MA43, `52214c0552c8…` MA38–MA40, `efac5f2e0e0b…` MA37) |
| codex (read live via GitHub connector) | `codex/adda-mb11-ma32-review` | `b6af4c5efad14f769c32ead0efecdd2a3f798071` |
| common mobile baseline | MA37 commit on ci-fix | `efac5f2e0e0bc8709ef3024c97c99aa9ebd5e1ce` |

Codex history above MA37 (from `list_commits`, live): merge
`06a47b54571a…` (MA33–MA37 + REV-01/REV-02 into PR #7 candidate),
merge `d5741df4cd85…` (REV-03 backend `821beab2b68a…` into the
candidate), then two backend CI fixes `9813b8da70b7…` (future-rev
replay `roster_changed`, last-seen deadlock) and `b6af4c5efad1…`
(graph advisory lock). None of these touched `apps/mobile` — proven
by blob equality below, not just by commit messages.

## 2. Method and limits

- Local side: every file under `apps/mobile` (excluding generated
  `build/` and `.dart_tool/`, both gitignored) hashed as a git blob
  (SHA-1 of `blob <len>\0<content>`), 148 files at snapshot time.
- Codex and MA37-baseline sides: recursive `get_file_contents`
  directory listings via the GitHub connector (15 directory calls per
  tree), using the returned blob `sha` and `size` per file — contents
  were **not** fetched except for the four small assumption files in
  §5 (`tool/prepare*.sh`, `pubspec.yaml` on codex). 135 files on each
  remote tree.
- Three-way classification (local vs codex vs MA37 baseline) is what
  separates "ci-fix changed it" from "both changed it". A two-way diff
  alone could not do that.
- Limits: (a) scope is `apps/mobile` only — whether the three ci-fix
  commits touch paths outside `apps/mobile` was **not** verified
  (connector read tools used here do not list per-commit files);
  Muse 1 should confirm before cherry-picking. (b) Blob equality
  proves byte identity, not semantic compatibility with the codex
  backend — §5 lists the contract assumptions that still need
  Muse 1's confirmation. (c) The local tree is being edited in
  parallel (MA48/MA49); 12 files changed after the snapshot
  (`lib/store.dart`, `lib/main.dart`, `lib/m02/cards.dart`,
  `lib/m02/composer.dart`, `lib/m03/inbox/inbox.dart`,
  `lib/m04/attachments.dart`, `lib/m04/design_tokens.dart`,
  `lib/m04/inbox.dart`, `lib/m04/inbox_state.dart`,
  `lib/m04/inbox_projection.dart`, `lib/m04/connected.dart`,
  `lib/core/performance.dart`). Those post-snapshot edits are **not**
  part of this audit and not part of ci-fix `2c0d835b`.
- One transient false alarm: an early script flagged "429" from a
  blob SHA substring; a probe call succeeded immediately, confirming
  no rate limit was hit. No 429 occurred during the audit.

## 3. Counts per class

| class | count |
|---|---:|
| identical (local = codex = MA37) | 91 |
| changed on ci-fix only (codex = MA37, local differs) | 44 |
| only on ci-fix — MA38–MA46 new files | 11 |
| only on ci-fix — strays to exclude (see §4) | 2 |
| only on codex | 0 |
| changed on codex only | 0 |
| **both-changed (conflict risk)** | **0** |
| total distinct paths | 148 local / 135 codex |

## 4. Winner recommendations

- **All 44 changed files + 11 new MA38–MA46 files: ci-fix wins,
  unconditionally.** Codex's copy of each changed file is exactly the
  pre-MA38 MA37 version; there is no codex-side mobile work to
  preserve or merge. This includes `MUSE2_NEXT_REPORT.md` (ci-fix
  108,061 B vs codex 87,154 B — the delta is the MA38–MA46 report
  sections; take ci-fix whole, do not hand-merge).
- **No file where codex wins inside `apps/mobile`.** Codex wins only
  outside this tree: its backend (REV-03 + the two CI fixes), its
  workflow/CI configuration, and PR #7 state are the integration
  target and must not be overwritten by anything from ci-fix.
- **Exclude two local strays — do not integrate:**
  `lib/m04/connected.dart.orig` (74,548 B editor backup; verified
  absent from ci-fix remote `lib/m04` listing, so it is untracked
  local residue, not part of `2c0d835b`) and
  `.flutter-plugins-dependencies` (generated, gitignored). If
  integration is done by cherry-pick, neither travels anyway; if done
  by copying the working tree, both must be dropped explicitly.
- `pubspec.lock` (ci-fix 11,316 B vs codex 10,979 B): ci-fix wins,
  but only together with ci-fix `pubspec.yaml` (§5) — never take one
  without the other, or `--enforce-lockfile` in prepare will fail.

## 5. Assumptions Muse 1 must confirm (outside `apps/mobile`)

1. **Prepare scripts (ci-fix versions win, but they assert more).**
   MA44 hardened all three scripts with postconditions and
   idempotency; codex versions are the older MA37 ones. Behaviour
   Muse 1's CI/emulator harness must match:
   - `prepare.sh`: normalizes any prior alpha/networklab shell back
     to base identity — label `Adda`, `applicationId
     dev.orbit.friends.orbit`, `android:allowBackup="false"` (forced
     even if a template sets `true`), icon `@drawable/orbit_icon`;
     **fails explicitly** if `android/` exists but manifest or
     `build.gradle.kts` is missing (stale shell — fix is delete
     `android/` and re-run); ends with
     `flutter pub get --enforce-lockfile`; requires
     `../../packages/contracts/pilot.json` byte-equal to
     `assets/pilot.json` (`cmp`).
   - `prepare_alpha.sh`: label `Adda Alpha`, id `…orbit.alpha`,
     debug-only network config permitting cleartext to `localhost`
     only (adb reverse), base config cleartext off.
   - `prepare_network.sh`: label `Adda Network Lab`, id
     `…orbit.networklab`, debug cleartext to numeric `127.0.0.1`
     only — and now **fails if `localhost` is still present** (stale
     alpha shell detection). A harness that pre-seeds an `android/`
     shell or expects the old lenient behaviour will trip these
     postconditions; that is intentional (fail loudly, MA44), but
     Muse 1 should expect first-run failures if CI caches `android/`.
   - `android/` itself is gitignored/generated on both sides; nothing
     to integrate there.
2. **pubspec deps:** the only dependency delta MA38–MA46 is
   `flutter_localizations` (Flutter SDK) added for l10n; pins
   unchanged (`flutter_riverpod 2.6.1`, `shared_preferences 2.5.4`,
   `flutter_lints 6.0.0`, path deps `../../packages/network_dart`
   and `../../packages/alpha_dart`, SDK `>=3.10.0 <4.0.0`). No new
   third-party/network dependency. `pubspec.lock` delta is the
   corresponding resolution.
3. **Flags off:** MA38 added `lib/core/feature_flags.dart`
   (`FlagMirror`); defaults are `requested = {}` (nothing on),
   environment `lab`, `syntheticAck = false`; production hard-off,
   `a05` (MLS) lab-only, `core` in staging requires synthetic ack
   (REV-03 X1 core gate, adapted in MA38). `connected.dart` defaults
   to `FlagMirror.defaults`. Integrating ci-fix mobile therefore
   enables nothing by itself; any flag-on behaviour still needs
   explicit mirror configuration plus the backend flag and, for
   staging core, `ADDA_SYNTHETIC_DATA=1` server-side.
4. **REV-03 / post-MA37 backend fixes:** MA38 adapted the REV-03
   core gate; the two later codex backend fixes are assumed
   contract-compatible with ci-fix Dart: `9813b8da` aligned
   future-rev replay `roster_changed` *to* the Dart contract (ci-fix
   already treats `roster_changed` as a known error in
   `lib/core/network.dart` and `lib/m04/connected.dart`), and
   `b6af4c5e` is a backend lock-key fix with no wire change. Muse 1
   to confirm no other REV-03 shape drift vs the MA44 parser bounds
   (aligned to `docs/ADDA_API_CONTRACT.md` +
   `docs/ADDA_MULTIROOM_API.md` as published at MA44 time).
5. **REV-04 not coded:** per `MUSE2_NEXT_REPORT.md` (MA44 section),
   REV-04 shapes (backend-next `0a07fba3`, as recorded there; not
   re-verified live in this audit) are **not** implemented in ci-fix
   mobile. If Muse 1 integrates REV-04 backend into the candidate,
   ci-fix parsers will reject/ignore its new shapes until a follow-up
   Android milestone codes them. Do not claim REV-04 support.
6. **Emulator/APK harness** (`tests/alpha-avd.sh`, workflow) lives
   outside `apps/mobile` and was out of scope; the MA44 report
   section records that no APK artifact was visible at codex
   `b6af4c5e` while build/source/verify/dart passed. This audit
   neither confirms nor refutes current CI/APK state.

## 6. Integration steps for Muse 1

1. Onto codex `b6af4c5e`, cherry-pick in order `52214c0552c8…`
   (MA38–MA40), `8ba0dd92fc34…` (MA41–MA43), `2c0d835b90ae…`
   (MA44–MA46) — or merge `muse/adda-android-ci-fix` if ancestry
   through REV-02 is acceptable; cherry-pick is cleaner because
   codex already contains REV-01/02/03 via its own merges.
   Expected conflicts inside `apps/mobile`: **none** (§3). Any
   conflict that does appear signals the base moved since this audit
   — stop and re-audit rather than hand-resolving.
2. Confirm the three commits touch only `apps/mobile` (not verified
   here, §2); if they touch anything else, take codex's version
   outside `apps/mobile` unless Muse 2 confirms otherwise.
3. Do not copy the working tree wholesale: exclude
   `lib/m04/connected.dart.orig` and `.flutter-plugins-dependencies`,
   and exclude all post-snapshot MA48/MA49 edits (§2) — integrate
   from the commits, not the tree.
4. After integration, re-run the mobile gates on the integrated head
   (format/analyze/test; ci-fix head was reported 705 passed / 37
   skipped / 0 failed before integration — that number does not
   transfer automatically) and the prepare-script postconditions in
   a clean checkout (no cached `android/`).
5. Keep flags off (§5.3) and PR #7 draft; no main merge. REV-04
   (§5.5) needs its own Android milestone before any claim.

## 7. Per-file classification

Paths relative to `apps/mobile/`. Sizes in bytes. "codex (=MA37)"
means codex blob SHA equals the MA37 baseline blob SHA for that file.
### Changed on ci-fix only (44) — ci-fix wins

| file | ci-fix bytes | codex (=MA37) bytes |
|---|---:|---:|
| `MUSE2_NEXT_REPORT.md` | 108061 | 87154 |
| `lib/core/auth_session.dart` | 24623 | 18992 |
| `lib/core/diagnostics.dart` | 13493 | 11240 |
| `lib/core/draft_vault.dart` | 3169 | 2150 |
| `lib/core/l10n.dart` | 8240 | 7974 |
| `lib/core/mls.dart` | 33957 | 31166 |
| `lib/core/network.dart` | 23068 | 21037 |
| `lib/m02/composer.dart` | 8120 | 8076 |
| `lib/m03/auth/auth.dart` | 22278 | 22234 |
| `lib/m03/inbox/inbox.dart` | 9016 | 8840 |
| `lib/m03/onboarding/onboarding.dart` | 9236 | 8847 |
| `lib/m03/profile/profile.dart` | 13312 | 12992 |
| `lib/m04/account.dart` | 52126 | 48626 |
| `lib/m04/attachments.dart` | 52835 | 49110 |
| `lib/m04/call_signalling.dart` | 5236 | 4872 |
| `lib/m04/connected.dart` | 84030 | 68886 |
| `lib/m04/connected_conversation.dart` | 45999 | 45415 |
| `lib/m04/design_tokens.dart` | 22013 | 21972 |
| `lib/m04/history_backend.dart` | 9551 | 8495 |
| `lib/m04/media.dart` | 31919 | 30303 |
| `lib/m04/meetup_backend.dart` | 22757 | 21543 |
| `lib/m04/notifications.dart` | 27857 | 17662 |
| `lib/m04/push_backend.dart` | 4683 | 3080 |
| `lib/m04/settings.dart` | 13901 | 12689 |
| `lib/m04/storage.dart` | 27272 | 22924 |
| `lib/main.dart` | 46082 | 43764 |
| `lib/store.dart` | 35095 | 32503 |
| `pubspec.lock` | 11316 | 10979 |
| `pubspec.yaml` | 533 | 491 |
| `test/a_ui_02_history_test.dart` | 17625 | 17625 |
| `test/m04_ma03_account_test.dart` | 20821 | 20681 |
| `test/m04_ma04_storage_test.dart` | 15463 | 14974 |
| `test/ma16_mls_test.dart` | 11035 | 10959 |
| `test/ma17_inbox_test.dart` | 11512 | 11010 |
| `test/ma19_offline_test.dart` | 15456 | 15386 |
| `test/ma21_calls_test.dart` | 11120 | 10515 |
| `test/ma22_notifications_test.dart` | 11430 | 11342 |
| `test/ma25_settings_test.dart` | 5214 | 5136 |
| `test/ma29_diagnostics_test.dart` | 5827 | 5827 |
| `test/ma30_integration_test.dart` | 15481 | 15287 |
| `test/ma36_audit_test.dart` | 9278 | 9303 |
| `tool/prepare.sh` | 2566 | 730 |
| `tool/prepare_alpha.sh` | 1744 | 1166 |
| `tool/prepare_network.sh` | 1345 | 676 |

### Only on ci-fix (13) — 11 MA38–MA46 additions win; 2 strays excluded

| file | bytes | disposition |
|---|---:|---|
| `.flutter-plugins-dependencies` | 2405 | **EXCLUDE — stray/generated, not on ci-fix remote** |
| `PRIVACY_DRAFT.md` | 8086 | integrate (ci-fix) |
| `RELEASE_READINESS_MA43.md` | 12540 | integrate (ci-fix) |
| `TWO_PHONE_RUNBOOK.md` | 4500 | integrate (ci-fix) |
| `lib/core/feature_flags.dart` | 6197 | integrate (ci-fix) |
| `lib/core/two_phone_runbook.dart` | 4732 | integrate (ci-fix) |
| `lib/m04/connected.dart.orig` | 74548 | **EXCLUDE — stray/generated, not on ci-fix remote** |
| `test/ma38_ma39_test.dart` | 7951 | integrate (ci-fix) |
| `test/ma40_comfort_test.dart` | 2852 | integrate (ci-fix) |
| `test/ma41_adversarial_test.dart` | 20521 | integrate (ci-fix) |
| `test/ma42_offline_test.dart` | 20857 | integrate (ci-fix) |
| `test/ma44_ma45_test.dart` | 27531 | integrate (ci-fix) |
| `test/ma46_test.dart` | 17042 | integrate (ci-fix) |

### Identical on both (91) — no action

`.gitignore`, `M01_REPORT.md`, `M02_REPORT.md`, `M03_INTEGRATION.md`, `M03_REPORT.md`, `M04_INTEGRATION.md`, `M04_REPORT.md`, `MA03_INTEGRATION.md`, `MA04_INTEGRATION.md`, `MA05_INTEGRATION.md`, `MA06_INTEGRATION.md`, `MA07_INTEGRATION.md`, `MA08_INTEGRATION.md`, `MA09_INTEGRATION.md`, `MA10_VERIFICATION.md`, `MA15_SECURITY_STORAGE.md`, `MA16_MLS_EVALUATION.md`, `MA30_TEST_INVENTORY.md`, `MA31_RELEASE_PREP.md`, `MUSE2_MARATHON_REPORT.md`, `PHONE_TESTING.md`, `analysis_options.yaml`, `assets/pilot.json`, `lib/alpha/friends_screen.dart`, `lib/alpha/linked_widgets.dart`, `lib/alpha/phone_screen.dart`, `lib/art.dart`, `lib/call_screen.dart`, `lib/core/lifecycle.dart`, `lib/core/performance.dart`, `lib/core/release.dart`, `lib/core/secure_storage.dart`, `lib/m02/cards.dart`, `lib/m02/message_bubble.dart`, `lib/m02/theme.dart`, `lib/m03/components/design.dart`, `lib/m03/components/sections.dart`, `lib/m04/advanced_chat.dart`, `lib/m04/calls.dart`, `lib/m04/connected_panel.dart`, `lib/m04/inbox.dart`, `lib/m04/inbox_projection.dart`, `lib/m04/inbox_state.dart`, `lib/m04/meetups.dart`, `lib/m04/message_lifecycle.dart`, `lib/m04/scheduled.dart`, `lib/m04/spaces.dart`, `lib/m04/thread_extras.dart`, `lib/m04/voice.dart`, `lib/network_lab.dart`, `lib/network_ui.dart`, `lib/thread.dart`, `test/a_ui_01_meetups_test.dart`, `test/alpha1_test.dart`, `test/friends_test.dart`, `test/m02_test.dart`, `test/m03_screenshot_test.dart`, `test/m03_test.dart`, `test/m04_connected_test.dart`, `test/m04_inbox_test.dart`, `test/m04_ma01c_test.dart`, `test/m04_ma02_screenshot_test.dart`, `test/m04_ma02_ui_test.dart`, `test/m04_ma05_attachments_test.dart`, `test/m04_ma06_spaces_test.dart`, `test/m04_ma07_advanced_test.dart`, `test/m04_ma08_voice_test.dart`, `test/m04_ma09_calls_test.dart`, `test/m04_ma10_acceptance_test.dart`, `test/m04_review_test.dart`, `test/m04_thread_test.dart`, `test/ma11_architecture_test.dart`, `test/ma13_network_test.dart`, `test/ma14_auth_test.dart`, `test/ma15_storage_test.dart`, `test/ma18_messaging_test.dart`, `test/ma20_media_test.dart`, `test/ma23_meetups_test.dart`, `test/ma24_scheduled_test.dart`, `test/ma26_accessibility_test.dart`, `test/ma27_performance_test.dart`, `test/ma28_lifecycle_test.dart`, `test/ma31_release_test.dart`, `test/ma32_handover_test.dart`, `test/ma37_push_mls_test.dart`, `test/mobile_test.dart`, `test/network_lab_test.dart`, `test/network_ui_test.dart`, `test/phone_test.dart`, `test/screenshot_test.dart`, `tool/orbit_icon.xml`
