# Muse 2 Next — Android report (new series MA11–MA31)

> Numbering note: this MA11 (architecture) starts the master-assignment
> series and is distinct from marathon MA11 (Phase-3 prototypes), which
> was selectively **not** integrated (see delta table).
> Branch: `muse/adda-android-next` (from integration `7298565e36`).
> Status labels per master brief. Synthetic content only until the
> release gates in `docs/ADDA_REVIEW_2026_12_22.md` close.

## Baseline audit (2026-12-22)

- Starting commit: `7298565e36` on `codex/alpha1-android-integration`
  (verified head). Snapshot fetched file-by-file via GitHub read API:
  `apps/mobile` (full), `packages/network_dart`, `packages/alpha_dart`,
  `packages/contracts`, `docs/` — 131 files. No `AGENTS.md` at repo
  root, `apps/`, or `apps/mobile/` (checked, absent).
- **No `apps/mobile/android/` shell in the snapshot** — local APK
  build remains impossible here (also no Java/Android SDK/Gradle);
  APK evidence must come from CI on the exact revision (MA30).
- Baseline verification (Flutter 3.38.9 / Dart 3.10.8):
  - `dart format --set-exit-if-changed lib test`: 59 files, 0 changed.
  - `flutter analyze`: **No issues found**.
  - `flutter test`: **327 passed / 34 skipped / 1 failed** on first
    run; the failure (`uses the canonical pilot fixture`) was snapshot
    incompleteness — the test reads `packages/contracts/pilot.json`,
    initially unfetched. After fetching `packages/contracts`, see
    MA11 final totals below. Skips = uncommitted screenshot goldens.
- Code size: `lib/` ≈ 23,304 lines. Largest files are feature
  monoliths mixing domain + state + UI: `m04/spaces.dart` 1,943,
  `m04/voice.dart` 1,617, `m04/connected.dart` 1,596,
  `m04/calls.dart` 1,522, `m04/attachments.dart` 1,439,
  `m04/account.dart` 1,372, `main.dart` 1,129, `store.dart` 911.

### Marathon delta (selective integration vs marathon head 0c65a9ef)

| Area | Integration 7298565 | Note |
|---|---|---|
| MA01 connected inbox/conversation | Kept + guarded | `connected.dart`, `connected_panel.dart`, `connected_conversation.dart` differ: typed `NetworkClient.inbox/syncAll` validation, replay-safe unread, hidden-event cursor advance, stale-session reply rejection, ack-matched sends, rev-bound queued group sends (review doc) |
| MA02 design/branding | Kept | identical files |
| MA03 account/device | Kept | identical; mock still labelled, verified provider gated |
| MA04 storage/outbox | Kept + guarded | `storage.dart` differs (revocation wipe serialised after pending saves) |
| MA05 attachments/notifications | Kept (synthetic) | identical; server transfer store owner-scoped, no object storage |
| MA06 Spaces/meetups | Kept | `spaces.dart` small diff |
| MA07 advanced chat | Kept | identical |
| MA08 voice / MA09 calls | Kept (synthetic/signalling) | identical; no media transport |
| MA10 verification | Kept + corrected fixture | acceptance test differs (real-shaped acks) |
| Marathon MA11 Phase-3 prototypes | **Dropped** | `phase3.dart` + its test absent; `main.dart` diff removes hub entry |
| Review tests | Added | `test/m04_review_test.dart` (148 lines) |
| Docs | Added | review, staging (MB06), auth architecture (MB02), MLS coordination (MB01), phase-3 foundations, security audit |

### Feature inventory / synthetic-mock list

- Real-shaped, contract-backed (lab/staging, synthetic content):
  multi-room inbox/sync_all, send/edit/delete/heart, private-vs-public
  read progress, friends/block, group membership, polls, presence/
  typing, scheduled, chat prefs, saved, call signalling, availability,
  attachment manifest reserve/complete — typed client in
  `packages/network_dart/lib/client.dart` (incl. `inbox`, `syncAll`).
- Mock/synthetic (labelled in UI): preview sign-in (not verified
  identity), enrollment fake transport, synthetic envelope codec
  (base64, not encryption), attachment/voice transfer simulation,
  call media (signalling only), push-token registry fake, Spaces
  transport fake, saved transport fake, preview data throughout.
- Experimental/gated: verified provider, passkeys, recovery,
  MLS coordination (server experiment, flag default off), staging
  (fail-closed config, disposable DB only).
- Review decision (ADDA_REVIEW_2026_12_22): synthetic content only;
  verified registration/recovery, reviewed MLS client, encrypted
  on-device storage, native media, real push, public hosting and
  two-phone independent-network test remain open. Next integration
  priority: provisioned two-device sign-in + removal test (synthetic).

## MA11 — Architecture audit and improvement

- Status: **LOCALLY VERIFIED** (pending parent push + ChatGPT review).
- Starting commit: `7298565e36`. Resulting commit: this checkpoint.

### Audit map

- Presentation: `main.dart`, `thread.dart`, `m02/`, `m03/`, feature
  screens inside `m04/*.dart` (UI + domain + state co-located).
- State: Riverpod `storeProvider` (preview `OrbitStore`,
  ChangeNotifier) + per-feature ChangeNotifier controllers.
- Domain/models: embedded per feature file; some duplication
  (preview `Room/Message` in `store.dart` vs connected
  `ConnectedMessage`/room summaries in `connected.dart`).
- Repositories/transport: good existing seams — `ConnectedRpc`,
  typed `NetworkClient`, and interface+fake pairs for enrollment,
  picker, temp files, notifications, push tokens, call signalling/
  media, reminders, calendar, Spaces, saved, mic/camera/audio-focus,
  storage backend, envelope codec, secure key store.
- Storage: `AccountLocalStore` (versioned, per-account, corruption
  quarantine); ordinary storage never labelled encrypted.
- Auth/crypto: gateways + honest fakes; no real crypto client yet.
- Sync: `MultiRoomController` cursors/outbox with review guards.
- Notifications/platform: gateway abstractions; no native shell.

### Findings (evidence)

1. **Global mutable preview singletons leaked into connected mode**:
   `previewAttachmentQueue` (accountId `preview`),
   `previewVoiceRecorder`, `previewVoicePlayer` were used by
   `ConnectedConversationScreen`, so synthetic transfers/voice state
   were shared across accounts and modes.
2. **Unbounded static draft cache**: `DraftVault._drafts` had no cap
   and `|`-joined keys (account ids containing the separator could
   collide / be cleared by another account).
3. Feature monoliths (above) — split incrementally per milestone,
   not by big-bang refactor; no framework migration (Riverpod +
   ChangeNotifier retained).
4. `DateTime.now()` in 16 places — clock seams exist in key
   controllers; remaining sites are UI timestamps (low risk).
5. No network calls inside `build()` found; transport access goes
   through controllers/gateways. Caches otherwise capped
   (200 events/room persisted).

### Changes made

- New `lib/core/draft_vault.dart`: instance-based bounded
  `DraftStore` (200-entry LRU-style eviction, collision-safe
  length-prefixed keys, exact per-account clear) + `DraftVault`
  compatibility facade. `connected.dart` re-exports it; all existing
  call sites unchanged.
- `ConnectedConversationScreen` now owns account-scoped
  `AttachmentQueue(accountId: controller.accountId)`,
  `VoiceRecorderController`, `VoicePlayerController`, disposed with
  the screen. Preview globals remain preview-only.
- New `test/ma11_architecture_test.dart` (6 tests): eviction,
  recency refresh, empty-removal, separator-collision isolation,
  instance isolation, legacy facade.
- No UI/visual change → no new screenshots.

### Verification

- Format: touched files formatted. Analyze: **No issues found**.
- Full test: **334 passed / 34 skipped / 0 failed**
  (baseline 327 + canonical-fixture test + 6 new MA11 tests).

### Limitations / dependencies

- Monolith splits deferred to owning milestones (MA16–MA22).
- Preview globals still exist for preview thread (documented
  preview-only); account-scoped ownership is the pattern to follow.
- Backend/native gates unchanged: verified identity (MB02),
  MLS client + secure storage contract (MB01), staging (MB06),
  media/push providers, Android shell + CI APK (MA30).

### Next: MA12

Network integration hardening on typed client: environment config
(debug/staging/prod separation, fail-closed), connection-state model
+ non-disruptive indicators, timeout/cancellation, structured
errors, WebSocket lifecycle if contract exists (else document),
stale-response/account-switch and duplicate-event tests.
