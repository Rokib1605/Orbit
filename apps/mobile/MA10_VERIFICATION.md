# MA10 — Alpha 1/2 Verification (actual results, 2026-12-22)

## Environment audit (measured here)
- Flutter **3.38.9**, Dart **3.10.8**, DevTools 2.51.1
  (`~/workspace/tools/flutter`).
- **No Java, no Android SDK, no Gradle, no adb** on this machine
  (`java: command not found`, `ANDROID_HOME`/`ANDROID_SDK_ROOT`
  unset).
- **`apps/mobile/android/` shell is absent** in this snapshot
  (lib/test/assets/pubspec only). A debug APK therefore **cannot
  be built here** — no APK, size, SHA-256 or artifact link is
  claimed. This is the exact blocker, not a code failure.
- Dependencies (pubspec): `flutter_riverpod 2.6.1`,
  `shared_preferences 2.5.4`, path deps `orbit_network_contract`
  + `orbit_delivery`, dev `flutter_lints 6.0.0`. No audio/WebRTC/
  picker/push plugins (by design — channel abstractions + honest
  fakes). 24 transitive packages have newer versions incompatible
  with constraints (informational).
- Source size: `lib/` 804K (~22,270 lines Dart incl. m02/m03/m04),
  `assets/` 4K (`pilot.json`), `test/` 320K. App-size risk is
  dominated by the future Android shell + any WebRTC/media
  dependency decision (MA08/MA09), not current Dart/assets.

## Full verification (actual)
- `dart format --set-exit-if-changed lib test`: **58 files,
  0 changed**, exit 0.
- `flutter analyze`: **No issues found**.
- `flutter test` full suite: **320 passed / 34 skipped / 0 failed**
  (303 MA09 baseline + 17 new MA10 acceptance tests).
- Skips = screenshot/golden tests whose golden PNGs are
  intentionally not committed (headless Bangla/emoji tofu);
  screenshots are generated + visually inspected per checkpoint
  in goal files instead.
- Flaky check: `m04_connected_test` + `m04_ma04_storage_test` +
  `m04_ma09_calls_test` re-run after the full suite:
  **51 passed / 5 skipped**, same result.

### Test inventory by area (test files)
alpha1 14, m02 13, m03 11+7 screenshot, inbox 12, thread 16,
connected 19, MA01c 9, MA02 UI 14+2, MA03 account 27,
MA04 storage 11, MA05 attachments 21, MA06 spaces 20,
MA07 advanced 23, MA08 voice 24, MA09 calls 23,
MA10 acceptance 17, network_ui 23, network_lab 2, phone 3,
mobile 3, friends 1, screenshot 3. (Counts are testWidgets/test
declarations; loops expand some.)

## Five-account acceptance (new, scripted fake transport)
Fixture Rahim/Karim/Fatima/Nusrat/Arif
(`test/m04_ma10_acceptance_test.dart`):
- Direct + group inbox, unread total, group sync, private read
  progress with **zero public receipts**, send + echo dedupe,
  block excludes direct room while shared group stays.
- Poll (5 voters) → winning option → meetup conversion → RSVP.
- Saved/Moments query; voice recorder synthetic labelling;
  call signalling outgoing→connected→ended, camera off default.
- Emulator/real-backend version for ChatGPT: same scenarios
  against PostgreSQL Network Lab with five seeded accounts,
  typed `inbox`/`syncAll` in `network_dart`, verify private
  unread vs public receipts server-side, block exclusion,
  poll/meetup ops once Muse 1 lands them.

## Weak-network / offline (new)
- Offline send queues; reconnect flushes exactly once
  (clientId dedupe across repeated sync).
- Revocation mid-queue: state revoked, rooms + outbox cleared.
- Slow sync (30ms/op scripted delay) completes, stays live +
  consistent. (Rate-limit/long-poll behaviour remains server
  contract, MA01b.)

## Responsive / keyboard / accessibility sweep (new)
Privacy screen at 320/360/412dp × text 1.0/1.3/2.0 with 300dp
keyboard inset: **no overflow/exceptions** (9 combos).
Primary switch rows ≥48dp verified. Earlier MA02 matrix covers
inbox/thread; MA07 semantics actions cover swipe alternatives.

## Performance (headless, measured — not device FPS)
Method: `ListView.builder` first-frame build counts in widget
test (MA10_PERF print):
- Inbox 100 rooms: **14 rows built** on first frame (lazy),
  ~0.9s including harness warmup.
- Thread 500 messages (reverse): **18 rows built**, ~0.1s.
Conclusion: list virtualisation is effective; no eager
100/500-row builds. Startup path: no blocking IO added in
MA01–MA09 (storage restore is async/guarded). Caches capped:
events 200/room (MA04), pin limit 5, group call cap 8.
Timer inventory (battery): call-screen poll 2s (screen-scoped),
auth resend 1s, network_ui poll+heartbeat (Lab-scoped),
connected foreground sync (stopped on dispose/revoke),
voice 200–250ms (recording/playback-scoped), calls tick 1s
(call-scoped), store tick 15s. No off-screen animation loops
added. Device FPS/startup/memory still require physical phone.

## APK / CI status (honest)
- Local APK: **blocked** — missing Java + Android SDK + Gradle +
  `apps/mobile/android/` shell (see audit). No digest exists.
- CI: `alpha-android.yml` / `android-network-lab.yml` trigger
  only on `codex/alpha1-android-integration` (path-filtered);
  marathon branch pushes do **not** trigger APK CI. Workflows
  were **not modified** (ownership rule).
- Proposed change for ChatGPT/owner (not applied): add
  `muse/adda-android-marathon` to those workflows' push branch
  filters (or a `workflow_dispatch` trigger), then publish the
  debug APK artifact + SHA-256 from the run. Reproducible steps
  once shell exists: `flutter pub get && flutter analyze &&
  flutter test && flutter build apk --debug &&
  sha256sum build/app/outputs/flutter-apk/app-debug.apk`.

## Known issues consolidated (MA01–MA09)
- Identity: mock sign-in labelled not-verified; verified OIDC,
  passkeys, recovery, native Keystore/App Links pending (MA03).
- Encryption: synthetic envelope codec is **not encryption**;
  reviewed MLS library gate CP02 before real data (MA04).
- Media: attachments/voice/calls are synthetic transfer/
  signalling only; native picker/recorder/WebRTC/TURN pending
  (MA05/MA08/MA09). Calling is not fully functional.
- Push: no FCM/background delivery; content-free design ready
  (MA05). Reminders best-effort only (MA06).
- Backend: typed `inbox`/`syncAll`, room/member aliases,
  delivered-receipt signal, meetup/RSVP/saved ops, chat-control
  rev contract, session/device ops (Muse 1).
- Preview Spaces/privacy/voice/call demo state is session-local
  where documented per checkpoint.

## Alpha gate checklist (owners)
- [ ] Verified identity provider + device approval transport
      (Muse 1 / owner) — MA03
- [ ] Reviewed encryption (MLS) + at-rest re-encryption
      (Muse 1) — MA04
- [ ] Encrypted media + blob storage; native picker/recorder
      (Muse 1 / shell owner) — MA05/MA08
- [ ] WebRTC dependency + TURN + call push (owner decision,
      Muse 1 signalling) — MA09
- [ ] FCM content-free wakeups + token lifecycle (Muse 1) — MA05
- [ ] Android shell + CI trigger + signed debug APK + digest
      (ChatGPT integration) — MA10
- [ ] Physical-phone pass per PHONE_TESTING.md (rokib)
