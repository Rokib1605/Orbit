# MA50 — Integration readiness audit: `apps/mobile` ci-fix `1e1af8bd` vs codex `8ab173b`

Date: 2026-12-26 03:10 Asia/Dhaka. Auditor: Muse 2 (Android, `apps/mobile` only).
Supersedes the refs in `INTEGRATION_READINESS_MA47.md` (codex has since
moved `b6af4c5e` → `8ab173b`; ci-fix has since moved `2c0d835b` →
`1e1af8bd`, MA47–MA49). No APK/CI claim is made anywhere in this
document; nothing here was built or run in CI by this audit.

## Verdict

**Ready to integrate, with zero expected merge conflicts inside
`apps/mobile`.** The codex branch's `apps/mobile` tree at `8ab173b` is
still byte-identical to the MA37 baseline (`efac5f2e`) that ci-fix's
MA38–MA49 work was built on: all 135 codex mobile files have blob SHAs
equal to MA37. Codex changed **no** mobile file after MA37 — including
in its newest commit `8ab173b` (REV-04 backend sync + CI fixes + AVD
harness, all outside `apps/mobile`, proven by blob equality below, not
just by the commit message). There is therefore **no codex mobile
delta to incorporate**; integration is a clean take-ci-fix for all of
`apps/mobile`, and codex wins everywhere outside it. The one escalated
assumption vs MA47: REV-04 backend is now synced into the codex
candidate, and ci-fix mobile still does not implement REV-04 shapes
(§5.5) — flags-off is what makes this safe to integrate now.

## 1. Exact refs compared

| side | ref | head SHA |
|---|---|---|
| ci-fix | `muse/adda-android-ci-fix` | `1e1af8bd316d4f828065be3c41f9fe6c3bbeb624` (MA47–MA49) |
| codex | `codex/adda-mb11-ma32-review` | `8ab173b154200d9b36c617558208500c0af46db3` |
| common mobile baseline | MA37 commit | `efac5f2e0e0bc8709ef3024c97c99aa9ebd5e1ce` |

Repository: `Rokib1605/Orbit`. Ancestry verified live via `list_commits`:

- ci-fix: `efac5f2e` (MA37) → `52214c0552c8297bd95d8f016c95f7e76c25e1bc`
  (MA38–MA40) → `8ba0dd92fc34382fa5c806bbcc3c2919a7693c98` (MA41–MA43) →
  `2c0d835b90ae75fd820e8e90ba72463692bc6fd9` (MA44–MA46) →
  `1e1af8bd316d4f828065be3c41f9fe6c3bbeb624` (MA47–MA49: integration
  readiness audit, performance caches, Bangla/a11y deep pass, flags off).
- codex: `efac5f2e` (MA37) → `821beab2b68a…` (REV-03) → `06a47b54571a…`
  (merge MA33–MA37 + REV-01/REV-02) → `d5741df4cd85…` (merge REV-03) →
  `9813b8da70b7…` (future-rev replay `roster_changed`, last-seen
  deadlock) → `b6af4c5efad1…` (graph advisory lock) →
  `8ab173b15420…` (sync REV-04 backend + CI second-failure fixes:
  attachments/cleanup/notifications/calls + AVD harness hardening).
  None of these touched `apps/mobile` — proven in §3.

## 2. Method and limits

- Same method as MA47: recursive `get_file_contents` directory listings
  via the GitHub connector (15 directory calls per tree, 45 total),
  `fields=[type,name,path,size,sha]`, pinned by commit SHA for all three
  sides (codex `8ab173b`, ci-fix `1e1af8bd`, baseline `efac5f2e`). File
  contents were not fetched; classification is by blob SHA + size only.
- Three-way classification (ci-fix vs codex vs MA37) separates
  "ci-fix changed it" from "both changed it".
- Local tree cross-check (`~/workspace/adda-ma34-36-rehearsal/apps/mobile`,
  excluding gitignored `build/` and `.dart_tool/`, snapshot 2026-12-26 03:10 Asia/Dhaka):
  153 files; 138 of ci-fix's 150 files byte-identical locally,
  12 differ (parallel post-`1e1af8bd` work in progress, §4),
  3 local-only files (2 strays + 1 parallel-work test, §4),
  0 ci-fix files missing locally.
  This audit's verdict rests on the pinned remote listings, not the
  moving local tree.
- Limits: (a) scope is `apps/mobile` only — whether the four ci-fix
  commits touch paths outside `apps/mobile` was **not** verified
  (connector read tools used here do not list per-commit files);
  Muse 1 should confirm before cherry-picking. (b) Blob equality
  proves byte identity, not semantic compatibility with the codex
  backend — §5 lists the contract assumptions Muse 1 must confirm.
  (c) No GitHub 429 / rate limit occurred during the audit.

## 3. Counts per class

| class | count |
|---|---:|
| identical (ci-fix = codex = MA37) | 81 |
| changed on ci-fix only (codex = MA37, ci-fix differs) | 54 |
| only on ci-fix — MA38–MA49 new files | 15 |
| only on codex | 0 |
| changed on codex only | 0 |
| both-changed, same result | 0 |
| **both-changed, differing (conflict risk)** | **0** |
| total distinct paths | 150 ci-fix / 135 codex / 135 MA37 |

Delta vs the MA47 audit: codex `b6af4c5e` → `8ab173b` added **zero**
mobile changes (135 files, still all equal to MA37). Ci-fix
`2c0d835b` → `1e1af8bd` (MA47–MA49) moved 10 files out of "identical"
into "changed on ci-fix only" (`lib/alpha/friends_screen.dart`,
`lib/alpha/linked_widgets.dart`, `lib/core/performance.dart`,
`lib/m02/cards.dart`, `lib/m03/components/sections.dart`,
`lib/m04/connected_panel.dart`, `lib/m04/inbox.dart`,
`lib/m04/inbox_projection.dart`, `lib/m04/inbox_state.dart`,
`lib/network_ui.dart`) and added 4 new files
(`INTEGRATION_READINESS_MA47.md`, `lib/chrome_l10n.dart`,
`test/ma48_performance_test.dart`, `test/ma49_bangla_a11y_test.dart`);
44 → 54 changed, 11 → 15 new, 91 → 81 identical. Conflict count
unchanged: **zero**.

## 4. Winner recommendations

- **All 54 changed files + 15 new MA38–MA49 files: ci-fix wins,
  unconditionally.** Codex's copy of each changed file is exactly the
  pre-MA38 MA37 version; there is no codex-side mobile work to
  preserve, merge, or incorporate. This includes
  `MUSE2_NEXT_REPORT.md` (ci-fix 110,580 B vs codex 87,154 B — take
  ci-fix whole, do not hand-merge) and `pubspec.lock` (ci-fix
  11,316 B vs codex 10,979 B — take only together with ci-fix
  `pubspec.yaml`, or `--enforce-lockfile` in prepare will fail).
- **No file where codex wins inside `apps/mobile`.** Codex wins only
  outside this tree: its backend (REV-03, REV-04 sync, and the CI
  fixes), its workflow/CI configuration, its AVD harness, and PR #7
  state are the integration target and must not be overwritten by
  anything from ci-fix.
- **Exclude local strays — do not integrate:**
  `lib/m04/connected.dart.orig` (74,548 B editor backup) and
  `.flutter-plugins-dependencies` (2,405 B, generated/gitignored).
  Both are absent from the ci-fix remote listing, so cherry-picking
  excludes them automatically; a working-tree copy must drop them.
  A third local-only file, `test/ma51_rev04_test.dart`, is parallel
  post-`1e1af8bd` work (not a stray) and likewise travels only with
  its own milestone.
- **Exclude 12 post-`1e1af8bd` local edits** (parallel work in
  progress in the rehearsal tree at snapshot time; not part of
  `1e1af8bd`, integrate only when their own milestone lands):
  `lib/call_screen.dart` (local 18695 B vs ci-fix 13630 B);
  `lib/chrome_l10n.dart` (local 2076 B vs ci-fix 1382 B);
  `lib/core/mls.dart` (local 38955 B vs ci-fix 33957 B);
  `lib/core/performance.dart` (local 3394 B vs ci-fix 2064 B);
  `lib/m04/account.dart` (local 52676 B vs ci-fix 52126 B);
  `lib/m04/call_signalling.dart` (local 9782 B vs ci-fix 5236 B);
  `lib/m04/history_backend.dart` (local 10668 B vs ci-fix 9551 B);
  `lib/m04/media.dart` (local 32941 B vs ci-fix 31919 B);
  `lib/m04/meetup_backend.dart` (local 26112 B vs ci-fix 22757 B);
  `lib/main.dart` (local 59062 B vs ci-fix 57238 B);
  `lib/network_ui.dart` (local 42114 B vs ci-fix 33422 B);
  `lib/store.dart` (local 37756 B vs ci-fix 35901 B).

## 5. Assumptions Muse 1 must confirm (outside `apps/mobile`)

Carried from MA47 §5, updated for `8ab173b` / `1e1af8bd`:

1. **Prepare scripts (ci-fix versions win, but they assert more).**
   Unchanged since MA44 (`tool/prepare.sh` 2,566 B,
   `tool/prepare_alpha.sh` 1,744 B, `tool/prepare_network.sh` 1,345 B
   vs codex/MA37 730 / 1,166 / 676 B): postconditions and idempotency,
   explicit failure on stale `android/` shell,
   `flutter pub get --enforce-lockfile`, `assets/pilot.json` must
   byte-equal `../../packages/contracts/pilot.json`, alpha cleartext
   to `localhost` only, network-lab cleartext to numeric `127.0.0.1`
   only and failure if `localhost` remains. A CI cache of `android/`
   will trip these on first run — intentional (fail loudly), but
   expect it. `android/` itself is gitignored/generated on both sides.
2. **pubspec deps:** unchanged since MA47 — only delta vs MA37 is
   `flutter_localizations` (Flutter SDK); pins unchanged
   (`flutter_riverpod 2.6.1`, `shared_preferences 2.5.4`,
   `flutter_lints 6.0.0`, path deps `../../packages/network_dart` and
   `../../packages/alpha_dart`, SDK `>=3.10.0 <4.0.0`). MA48/MA49
   added no dependency (`pubspec.yaml`/`pubspec.lock` sizes identical
   to the MA47 audit).
3. **Flags off:** `lib/core/feature_flags.dart` (`FlagMirror`) defaults
   `requested = {}`, environment `lab`, `syntheticAck = false`;
   production hard-off, `a05` (MLS) lab-only, `core` in staging
   requires synthetic ack. Integrating ci-fix mobile enables nothing
   by itself; flag-on behaviour still needs explicit mirror
   configuration plus the backend flag and, for staging core,
   `ADDA_SYNTHETIC_DATA=1` server-side. MA48/MA49 (performance caches,
   Bangla/a11y) shipped flags-off per the `1e1af8bd` commit message.
4. **REV-03 / post-MA37 backend fixes:** as MA47 §5.4 — MA38 adapted
   the REV-03 core gate; `9813b8da` aligned future-rev replay
   `roster_changed` to the Dart contract; `b6af4c5e` is a backend
   lock-key fix with no wire change. Muse 1 to confirm no other
   shape drift vs the MA44 parser bounds.
5. **REV-04 now in the candidate, still not coded in mobile — the key
   change since MA47.** `8ab173b` synced the REV-04 backend (plus CI
   fixes for attachments/cleanup/notifications/calls) into codex.
   Ci-fix mobile at `1e1af8bd` does not implement REV-04 shapes; its
   exact-shape parsers will reject/ignore them. This is safe to
   integrate **only** while flags stay off / REV-04 surfaces stay
   gated server-side. Do not claim REV-04 support; it needs its own
   Android milestone, and Muse 1 should confirm which REV-04 shapes
   are live vs gated at `8ab173b` before any flag-on or two-phone run.
6. **Emulator/APK harness** (`tests/alpha-avd.sh`, workflow) lives
   outside `apps/mobile`; `8ab173b` hardened it. Out of scope here;
   this audit neither confirms nor refutes current CI/APK state.

## 6. Integration steps for Muse 1

1. Onto codex `8ab173b154200d9b36c617558208500c0af46db3`, cherry-pick
   in order:
   1. `52214c0552c8297bd95d8f016c95f7e76c25e1bc` (MA38–MA40)
   2. `8ba0dd92fc34382fa5c806bbcc3c2919a7693c98` (MA41–MA43)
   3. `2c0d835b90ae75fd820e8e90ba72463692bc6fd9` (MA44–MA46)
   4. `1e1af8bd316d4f828065be3c41f9fe6c3bbeb624` (MA47–MA49)

   (Or merge `muse/adda-android-ci-fix` if ancestry through REV-02 is
   acceptable; cherry-pick is cleaner because codex already contains
   REV-01/02/03/04 via its own merges.) Expected conflicts inside
   `apps/mobile`: **none** (§3). Any conflict that does appear signals
   the base moved since this audit — stop and re-audit rather than
   hand-resolving.
2. Confirm the four commits touch only `apps/mobile` (not verified
   here, §2); if they touch anything else, take codex's version
   outside `apps/mobile` unless Muse 2 confirms otherwise.
3. Integrate from the commits, not the working tree: exclude the two
   strays and all post-`1e1af8bd` local edits (§4). This
   `INTEGRATION_READINESS_MA50.md` is itself post-`1e1af8bd` and
   travels with its own milestone, not with the cherry-picks above.
4. After integration, re-run the mobile gates on the integrated head
   (format/analyze/test — pre-integration ci-fix numbers do not
   transfer automatically) and the prepare-script postconditions in a
   clean checkout (no cached `android/`).
5. Keep flags off (§5.3), keep REV-04 surfaces gated until coded
   (§5.5), and keep PR #7 draft; no main merge.

## 7. Per-file classification

Paths relative to `apps/mobile/`. Sizes in bytes. "codex (=MA37)"
means the codex blob SHA equals the MA37 baseline blob SHA.

### Changed on ci-fix only (54) — ci-fix wins

| file | ci-fix bytes | codex (=MA37) bytes |
|---|---:|---:|
| `MUSE2_NEXT_REPORT.md` | 110580 | 87154 |
| `lib/alpha/friends_screen.dart` | 7806 | 7604 |
| `lib/alpha/linked_widgets.dart` | 8850 | 8844 |
| `lib/core/auth_session.dart` | 24623 | 18992 |
| `lib/core/diagnostics.dart` | 13493 | 11240 |
| `lib/core/draft_vault.dart` | 3169 | 2150 |
| `lib/core/l10n.dart` | 8240 | 7974 |
| `lib/core/mls.dart` | 33957 | 31166 |
| `lib/core/network.dart` | 23068 | 21037 |
| `lib/core/performance.dart` | 2064 | 1919 |
| `lib/m02/cards.dart` | 8578 | 7205 |
| `lib/m02/composer.dart` | 8501 | 8076 |
| `lib/m03/auth/auth.dart` | 22611 | 22234 |
| `lib/m03/components/sections.dart` | 6726 | 5083 |
| `lib/m03/inbox/inbox.dart` | 11158 | 8840 |
| `lib/m03/onboarding/onboarding.dart` | 9236 | 8847 |
| `lib/m03/profile/profile.dart` | 17857 | 12992 |
| `lib/m04/account.dart` | 52126 | 48626 |
| `lib/m04/attachments.dart` | 53426 | 49110 |
| `lib/m04/call_signalling.dart` | 5236 | 4872 |
| `lib/m04/connected.dart` | 86351 | 68886 |
| `lib/m04/connected_conversation.dart` | 45999 | 45415 |
| `lib/m04/connected_panel.dart` | 15804 | 15439 |
| `lib/m04/design_tokens.dart` | 22930 | 21972 |
| `lib/m04/history_backend.dart` | 9551 | 8495 |
| `lib/m04/inbox.dart` | 9883 | 8319 |
| `lib/m04/inbox_projection.dart` | 4020 | 3724 |
| `lib/m04/inbox_state.dart` | 9591 | 8360 |
| `lib/m04/media.dart` | 31919 | 30303 |
| `lib/m04/meetup_backend.dart` | 22757 | 21543 |
| `lib/m04/notifications.dart` | 27857 | 17662 |
| `lib/m04/push_backend.dart` | 4683 | 3080 |
| `lib/m04/settings.dart` | 14140 | 12689 |
| `lib/m04/storage.dart` | 27272 | 22924 |
| `lib/main.dart` | 57238 | 43764 |
| `lib/network_ui.dart` | 33422 | 32916 |
| `lib/store.dart` | 35901 | 32503 |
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

### Only on ci-fix (15) — MA38–MA49 additions, ci-fix wins

| file | bytes |
|---|---:|
| `INTEGRATION_READINESS_MA47.md` | 16604 |
| `PRIVACY_DRAFT.md` | 8086 |
| `RELEASE_READINESS_MA43.md` | 12540 |
| `TWO_PHONE_RUNBOOK.md` | 4500 |
| `lib/chrome_l10n.dart` | 1382 |
| `lib/core/feature_flags.dart` | 6197 |
| `lib/core/two_phone_runbook.dart` | 4732 |
| `test/ma38_ma39_test.dart` | 7951 |
| `test/ma40_comfort_test.dart` | 2852 |
| `test/ma41_adversarial_test.dart` | 20521 |
| `test/ma42_offline_test.dart` | 20857 |
| `test/ma44_ma45_test.dart` | 27531 |
| `test/ma46_test.dart` | 17042 |
| `test/ma48_performance_test.dart` | 6659 |
| `test/ma49_bangla_a11y_test.dart` | 9264 |

### Identical on all three (81) — no action

`.gitignore`, `M01_REPORT.md`, `M02_REPORT.md`, `M03_INTEGRATION.md`, `M03_REPORT.md`, `M04_INTEGRATION.md`, `M04_REPORT.md`, `MA03_INTEGRATION.md`, `MA04_INTEGRATION.md`, `MA05_INTEGRATION.md`, `MA06_INTEGRATION.md`, `MA07_INTEGRATION.md`, `MA08_INTEGRATION.md`, `MA09_INTEGRATION.md`, `MA10_VERIFICATION.md`, `MA15_SECURITY_STORAGE.md`, `MA16_MLS_EVALUATION.md`, `MA30_TEST_INVENTORY.md`, `MA31_RELEASE_PREP.md`, `MUSE2_MARATHON_REPORT.md`, `PHONE_TESTING.md`, `analysis_options.yaml`, `assets/pilot.json`, `lib/alpha/phone_screen.dart`, `lib/art.dart`, `lib/call_screen.dart`, `lib/core/lifecycle.dart`, `lib/core/release.dart`, `lib/core/secure_storage.dart`, `lib/m02/message_bubble.dart`, `lib/m02/theme.dart`, `lib/m03/components/design.dart`, `lib/m04/advanced_chat.dart`, `lib/m04/calls.dart`, `lib/m04/meetups.dart`, `lib/m04/message_lifecycle.dart`, `lib/m04/scheduled.dart`, `lib/m04/spaces.dart`, `lib/m04/thread_extras.dart`, `lib/m04/voice.dart`, `lib/network_lab.dart`, `lib/thread.dart`, `test/a_ui_01_meetups_test.dart`, `test/alpha1_test.dart`, `test/friends_test.dart`, `test/m02_test.dart`, `test/m03_screenshot_test.dart`, `test/m03_test.dart`, `test/m04_connected_test.dart`, `test/m04_inbox_test.dart`, `test/m04_ma01c_test.dart`, `test/m04_ma02_screenshot_test.dart`, `test/m04_ma02_ui_test.dart`, `test/m04_ma05_attachments_test.dart`, `test/m04_ma06_spaces_test.dart`, `test/m04_ma07_advanced_test.dart`, `test/m04_ma08_voice_test.dart`, `test/m04_ma09_calls_test.dart`, `test/m04_ma10_acceptance_test.dart`, `test/m04_review_test.dart`, `test/m04_thread_test.dart`, `test/ma11_architecture_test.dart`, `test/ma13_network_test.dart`, `test/ma14_auth_test.dart`, `test/ma15_storage_test.dart`, `test/ma18_messaging_test.dart`, `test/ma20_media_test.dart`, `test/ma23_meetups_test.dart`, `test/ma24_scheduled_test.dart`, `test/ma26_accessibility_test.dart`, `test/ma27_performance_test.dart`, `test/ma28_lifecycle_test.dart`, `test/ma31_release_test.dart`, `test/ma32_handover_test.dart`, `test/ma37_push_mls_test.dart`, `test/mobile_test.dart`, `test/network_lab_test.dart`, `test/network_ui_test.dart`, `test/phone_test.dart`, `test/screenshot_test.dart`, `tool/orbit_icon.xml`

## Addendum (MA51, same batch)

REV-04 client shapes were implemented in MA51 in this same
MA50–MA52 batch (hidden stubs/blocked receipts, meetup clientId,
MLS roster hiding/reset, call device binding + queue clearing,
attachment afterId, session-cap copy). Poll `myVote`/retained-poll
parsing remains uncoded: no exact `poll_get` shape is published in
the contract docs (myVote type unknown) — Muse 1 to publish before
client parsing. Flags remain off; no live claim.
