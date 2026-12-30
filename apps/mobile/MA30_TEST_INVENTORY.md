# MA30 Test Inventory (2026-12-22)

Baseline before MA30: **540 passed / 37 skipped / 0 failed**.
MA30 adds `test/ma30_integration_test.dart` (8 tests). No test was
deleted or weakened; skipped goldens unchanged.

## Coverage by milestone

| Area | Test file(s) | Focus |
|---|---|---|
| Pre-MA12 (M02–MA11) | `m02`, `m03`, `m04_*`, `alpha1`, `friends`, `mobile`, `network_*`, `phone` | UI, connected messaging, account, storage, attachments, spaces, advanced chat, voice, calls, acceptance |
| MA12 architecture | `ma11_architecture_test.dart` (named pre-renumber) | DraftStore bounds/isolation, preview singleton scoping |
| MA13 network | `ma13_network_test.dart` | Fail-closed environments, gateway retry/cancel/stale, connection states |
| MA14 auth | `ma14_auth_test.dart` | Verified-only-from-backend, sessions/devices, mock labelling |
| MA15 secure storage | `ma15_storage_test.dart` | Vault never-plaintext, secret guard, app lock, cleanup |
| MA16 MLS | `ma16_mls_test.dart` | Gate, key packages, epoch/gap, replay, badge gating |
| MA17 inbox | `ma17_inbox_test.dart` | Projection perf 10/50/100/500, masking, pager, virtualization |
| MA18 messaging | `ma18_messaging_test.dart` | Lifecycle transitions, forward/delete-for-me, group permissions |
| MA19 offline | `ma19_offline_test.dart` | Outbox bounds, permanent vs transient, cursor/gap recovery, stale account |
| MA20 media | `ma20_media_test.dart` | Reserve/complete digest gates, grant redeem, safety, metadata strip |
| MA21 calls | `ma21_calls_test.dart` | MB19 signalling rules, media-failure honesty, PiP/history bounds |
| MA22 notifications | `ma22_notifications_test.dart` | Decision engine, deep links, lock-safe routing, registration |
| MA23 meetups | `ma23_meetups_test.dart` | Location privacy, waitlist, host controls, communities |
| MA24 scheduled | `ma24_scheduled_test.dart` | Timezone, passed≠delivered, offline intents, reminders |
| MA25 settings | `ma25_settings_test.dart` | Honesty audit, blocked list, export/delete honesty |
| MA26 a11y/l10n | `ma26_accessibility_test.dart` | EN/BN table completeness, contrast AA, scaling, semantics |
| MA27 performance | `ma27_performance_test.dart` | Headless budgets, cache invalidation, bounded search |
| MA28 lifecycle | `ma28_lifecycle_test.dart` | Background lock, permission revocation, restore, memory pressure |
| MA29 diagnostics | `ma29_diagnostics_test.dart` | Allowlist sanitization, seeded-secret redaction, crash type-only |
| MA30 integration | `ma30_integration_test.dart` | Cross-milestone chains (below) |

## MA30 cross-milestone chains

1. Auth verified → inbox → offline queued → flush accepted
   (never delivered) → incoming sync unread → content-free
   notification → diagnostics export without text/token.
2. Revocation clears auth credentials, connected rooms/outbox
   and diagnostics; queued message is never sent after.
3. Account switch isolates inbox/outbox/drafts and restores
   the original account's queue.
4. Error-path matrix: every contract code → kind, transient
   classification agrees between gateway (MA13) and outbox
   permanent codes (MA19); unknown codes fail closed.
5. Malformed payloads fail closed at auth and sync seams.
6. Honesty guards: settings audit vs gated capabilities
   (encryption/push/delete/app lock), MLS gate off, scheduled
   passed-time + reminder quiet-hours.

## Known gaps (honest)

- **37 skipped screenshot goldens**: headless harness lacks
  Bangla/emoji fonts (tofu); goldens are generated/inspected
  per milestone but not committed as pass/fail gates. Real
  glyph rendering needs a device/emulator font stack.
- No live backend run in any test: transports are scripted
  synthetic RPC. Contract shapes are followed, but server
  behaviour (IdP, MLS library, object store, push provider,
  TURN) is gated/blocked per milestone reports.
- No physical-device coverage: Keystore/biometric, TalkBack,
  process death, PiP, notifications on lock screen, two-phone
  call/media/encryption — all pending MA32.
- No `android/` shell locally, so native channels are tested
  through fakes + honest-unavailable platform implementations.
- Performance numbers are headless `flutter test` only; not
  emulator or device FPS (MA27).
