# Independent Adda review — MB11–MB22 / MA12–MA32 (2026-12-22)

## Provenance
- Shared base: `7298565e36c3f843b1a90cac8abfb1a067eab4b4`.
- Muse 1: `3cd1b583807adbef879e0d3b2cb1682582116068` (11 commits ahead, 45 changed paths).
- Muse 2: `a46bc831ece2e6fab57d4ab57de38dade70fb8e0` (6 commits ahead, 67 changed paths).
- Both are based on the shared integration ref, with disjoint changed paths. All 112 changed files fetched from those exact GitHub commits and locally verified against their returned blob hashes. Existing workspace base was checked against nine unchanged important GitHub blobs (including the lockfiles, Dart client, workflows, test fixture and pilot contract).
- Integration candidate: `codex/adda-mb11-ma32-review`; do not promote to shared integration until CI and review gates pass. No changes to main or either Muse branch, no deployment.

## Review fixes
| Issue | Resolution |
|---|---|
| MB11 last-seen write after FOR SHARE could deadlock on real PostgreSQL; concurrent logout-all could lock-upgrade own rows then wait on each other | Remove per-RPC device write/lock upgrade; derive approximate activity from session timestamps; take preexisting enrollment/device-mutation advisory lock before resolving logout-all; exclude revoked devices from active sessions. |
| MB13 commit fetch admitted any current room member, including a non-roster device, and exposed historical blobs | Require active MLS device membership; bound fetch to current admission transition; deny removed devices; regression covers rejoin. MLS remains laboratory-only and uses no real crypto. |
| MB16 typed Dart client omitted required digest; completion retries failed if first response was lost | Send digest through typed client; validate input; make identical ready completion retries idempotent; reject conflicting reservation digest; clarify that claimed digests do not prove bytes. |
| MB15 expired but never explicitly ended session families accumulated; grants had no retention cleanup | Clean expired families after retention interval and expired/redeemed grants in bounded batches; preserve live rows. |
| MB19 call poll advanced cursor beyond first 50 delivered signals; other devices on same account could access media signaling | Page cursor is last returned item; require actual bound device for SDP/ICE poll/send/reconnect. |
| MB17 retries redispatched to every device, discarded room mute context and deduped across recipients | Per-recipient dedup and bounded per-target retry, recheck mute and current device registrations; never count ambiguous provider responses as sent. Synthetic adapter only. |
| MB21 app service placed under compose volumes; container-local loopback couldn't be published; reverse proxy Host incompatible with strict allowlist | Correct YAML nesting and Linux host-network template, preserve loopback, explicit proxy Host rewrite; production entrypoint refuses to start; staging requires explicit synthetic opt-in; avoid overlapping worker ticks. Not a deployed/verified Docker run. |
| MA14 stale asynchronous auth restore/device results could resurrect signed-out state or repopulate revoked account | Guard asynchronous auth work by generation; clear stale state; check access expiration in addition to family expiry; add exact server-confirmed device revoke adapter and regression tests. Flutter CI required. |
| Muse 2 formatting was not CI clean | Format the two specific files rejected by the fresh preview job; full Dart format check now reports zero changes across 101 files locally. |
| Prior Android Network Lab emulator CI failed to locate first synthetic message | Give messages greater proportion of the compact lab viewport; strengthen compact-screen widget assertion. This is a candidate layout mitigation, not a verified resolution of the emulator failure. |

## Local evidence
- Unmodified combined candidate: root Node tests 55/55; network suite 94 passed / 2 skipped / 0 failed (96 total).
- Fixed combined backend suite: 95 passed / 2 skipped / 0 failed (97 total).
- Independently executed the otherwise skipped real loopback HTTP two-Dart-client contract test: 1 passed / 0 failed. Combined evidence: 96 network tests passed, one real PostgreSQL backup/restore test not run.
- Typed Dart package static analysis passed; standalone attachment digest contract passed; changes formatted.
- Targeted new regression cases for logout concurrency, revoked sessions, MLS admission/rejoin, attachment retry, call cursor/device bound, cleanup and notification retry passed under embedded PGlite. PostgreSQL locking behavior must still be verified by actual PostgreSQL CI.
- Flutter SDK 3.38.9 available, but locked Flutter dependencies (notably shared_preferences 2.5.4) absent from offline cache; online dependency resolution timed out. Android 561 passes / 37 skips are Muse 2's report, not independently reproduced. No new APK generated locally. No physical-device result.
- GitHub push workflows for both Muse heads: none. Prior integration commit: Android Alpha USB, Browser pilot, Android Alpha M03 Preview succeeded; Android Network Lab build succeeded but emulator failed (run 50990467023, job 157423991195, missing lab control "Ready for the lake?"). Candidate CI triggers are enabled for preview/USB/network-lab and PostgreSQL core on the dedicated review branch to reproduce this and run fresh APK tests.
- First candidate `d9d197367d7acfbe127ba8aa9ee76469927f0bb9`: fresh GitHub Actions PostgreSQL **server** job (run 51054200627, job 157633702371) passed **97/97**, zero skipped, including backup/restore and loopback Dart contract. Preview CI (run 51054200619) failed only at Dart format for `test/m04_ma02_ui_test.dart` and `test/ma25_settings_test.dart`, before analyze/tests/APK; both formatted in the follow-up. Subsequent CI on the follow-up head is required.

## Gates / limitations
- Real IdP/OIDC App Links, verified Keystore native code, MLS library/interop, actual encrypted message and attachment byte transport, push token vault and provider, WebRTC audio/video/TURN, staging infrastructure and actual load/backup tests remain blocked.
- Existing real-shaped mobile adapters, preview/local stores and scripted tests are not proof of real integration. Client secure storage platform-channel interfaces are not native implementations; local preview data is not encrypted at rest. The device-revoke repository now uses the verified API shape, but native identity and real connected UI acceptance remain pending. Push and meetup/schedule adapters still need contracted live integration as applicable. No fake successful operation was added.
- The reported completion scores are milestone/assignment scores only, not readiness scores. 500 registered users is a target, not a verified concurrent load capacity.
- Independent review is risk-focused, not a complete security audit of every line or a release approval. Do not use real personal content, open public access, or release signed production APKs. Only promote after real-PG and mobile checks plus qualified review, then two physical phones with synthetic accounts.
