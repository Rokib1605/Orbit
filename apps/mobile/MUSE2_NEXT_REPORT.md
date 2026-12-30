# Muse 2 Next — Android report (new series MA12–MA32)

> Numbering note (addendum 2026-12-22): milestones renumbered
> MA12–MA32 because MA01–MA11 already exist in Git history. The
> architecture milestone below was committed as "MA11" (79e9ee57) and
> is **MA12** in this report. Marathon MA11 (Phase-3 prototypes) was
> selectively **not** integrated (see delta table). Work only on
> `muse/adda-android-next`; never merge; unreviewed features off.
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
  APK evidence must come from CI on the exact revision (MA31).
- Baseline verification (Flutter 3.38.9 / Dart 3.10.8):
  - `dart format --set-exit-if-changed lib test`: 59 files, 0 changed.
  - `flutter analyze`: **No issues found**.
  - `flutter test`: **327 passed / 34 skipped / 1 failed** on first
    run; the failure (`uses the canonical pilot fixture`) was snapshot
    incompleteness — the test reads `packages/contracts/pilot.json`,
    initially unfetched. After fetching `packages/contracts`, see
    MA12 final totals below. Skips = uncommitted screenshot goldens.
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

## MA12 — Architecture audit and improvement

- Status: **LOCALLY VERIFIED**, pushed `79e9ee57` (ChatGPT review pending).
- Reviewer check first: account-scoped connected-screen ownership +
  bounded DraftStore isolation tests.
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
- New `test/ma11_architecture_test.dart (pre-renumber name)` (6 tests): eviction,
  recency refresh, empty-removal, separator-collision isolation,
  instance isolation, legacy facade.
- No UI/visual change → no new screenshots.

### Verification

- Format: touched files formatted. Analyze: **No issues found**.
- Full test: **334 passed / 34 skipped / 0 failed**
  (baseline 327 + canonical-fixture test + 6 new MA12 tests).

### Limitations / dependencies

- Monolith splits deferred to owning milestones (MA17–MA23).
- Preview globals still exist for preview thread (documented
  preview-only); account-scoped ownership is the pattern to follow.
- Backend/native gates unchanged: verified identity (MB02),
  MLS client + secure storage contract (MB01), staging (MB06),
  media/push providers, Android shell + CI APK (MA31).

### Next: MA13

Backend/network integration (below).

## MA13 — Backend and network integration

- Status: **LOCALLY VERIFIED** (pending parent push + ChatGPT review).
- Starting commit: `79e9ee57` (MA12). Resulting commit: this checkpoint.
- Backend contracts fetched before network work from
  `muse/adda-backend-next` (head had advanced to `85b35f05`, MB13
  MLS contract; includes MB11/MB12 sessions/logout-all and MB14
  delivery semantics in `docs/ADDA_API_CONTRACT.md`, plus
  `ADDA_AUTH_ARCHITECTURE.md`, `ADDA_STAGING.md`). Followed:
  RPC v1 envelope, contract error codes/statuses, acting account
  from token only, exact-`data` ops (correlation ids kept local,
  never injected), send-accepted != delivered, idempotent
  (sender, clientId), per-room seq ordering, feature gates off.
- **No WebSocket contract exists** in backend docs; transport
  remains HTTP RPC + `sync_all` long-poll. Documented, not invented.
- Reviewer check first: environment fail-closed rules +
  auth-required/revoked state transitions in
  `lib/core/network.dart` and `test/ma13_network_test.dart`.

### Implemented

- `lib/core/network.dart`: `EnvironmentConfig` (lab loopback
  default; staging explicit https; production explicit https +
  approval define; credential/environment exact-match guard),
  structured `ApiException` mapping for all contract codes,
  `AddaRpcGateway` (timeout, cancellation, bounded retry only
  for idempotent ops on transient failures, no retry on
  auth/validation/conflict, account-generation stale-response
  discard, auth/revocation callbacks, local correlation ids),
  envelope validation (version, result/error exclusivity,
  unknown-field tolerance), page-cursor sanity, bounded
  `EventDedupe`, `ConnectionMonitor` (connecting/connected/
  reconnecting/offline/auth-required/revoked/unavailable, quiet
  hysteresis banners, verified-live only), `PollingSyncController`
  long-poll lifecycle (dedupe, backoff, stale-account discard),
  `CredentialProvider` seam (in-memory = tests/preview only;
  Keystore storage is MA15), `EnvironmentBadge` +
  `ConnectionIndicator` widgets.
- Network Lab shows the environment badge (lab/synthetic label).
- New `test/ma13_network_test.dart`: 24 tests — env fail-closed,
  credential crossing, error mapping, envelope/cursor validation,
  backend unavailable + retry bounds, non-idempotent no-retry,
  auth/revocation callbacks, timeout, cancellation, stale
  account response, invalid response, hysteresis, duplicate
  events, bounded dedupe, badge/indicator widget.

### Verification (actually run)

- Format: touched files formatted. Analyze: **No issues found**.
- New suite: **24 passed**. Full suite: **358 passed / 34 skipped /
  0 failed** (334 baseline + 24 MA13).

### Mocked / blocked

- No live backend run in this checkpoint (loopback lab not
  started here); gateway is transport-injected and unit-tested.
  Real staging endpoint/provider/hosting remain owner/Muse 1
  gates; production config intentionally unusable without
  approval define. WebSocket: no contract (above).
- `sessions_list`/`logout_all`/extended `devices` (MB11/MB12)
  are in the contract and idempotent-op list; UI wiring is MA14.
- Typed-client changes, if needed, belong to packages owner;
  none made (apps/mobile only).

### Next: MA14

Authentication experience on MB02/MB11/MB12 contracts: welcome/
register/login/verification states, device enrollment, sessions
list + logout-all wiring, recovery honesty. No real IdP yet —
verified state must come from backend, mock stays labelled.

## MA14 — Authentication experience

- Status: LOCALLY VERIFIED (mock/preview + contract wiring;
  no real IdP). Starting commit: MA13 `91fcf3bd` (pushed).
  Resulting commit: this commit (batch-pushed MA14–MA16 as `870c8fc5`).
- Backend contracts fetched before auth work from
  `muse/adda-backend-next` head `9d3f9f218d`:
  `ADDA_API_CONTRACT.md`, `ADDA_AUTH_ARCHITECTURE.md`,
  `ADDA_DEVICE_APPROVAL.md`. Followed: OIDC auth-code+PKCE,
  no real IdP configured (owner gate), identity
  `(issuer, subject)`, access 10 min / refresh family 24 h
  rotation + reuse detection, `sessions_list`/`logout_all`
  exact `{}` data, extended `devices`
  (`createdAt`/`lastSeenAt`/`keyThumbprint`), signed
  second-device approval (existing enrollment lab preserved).
- Implemented:
  - New `lib/core/auth_session.dart`: `BackendAuthRepository`
    over MA13 gateway (`sessions_list`, `devices`, `logout`,
    `logout_all` exact contract shapes, strict parsing),
    `AuthSessionController` state machine (unknown/restoring/
    signedOut/previewOnly/authRequired/signedInVerified/
    sessionExpired/revoked/unavailable). Verified state only
    after successful backend `sessions_list` with current
    unexpired session — a local token alone never verifies.
    Expiry/revocation/auth-required clear credentials +
    sensitive state. `BackendSessionsPanel` UI wired into
    Account screen when a real repository is injected.
  - `device_revoke`/`device_rename` exact-key schema is not
    published in backend docs; client fails honestly
    (`unsupported_operation`) instead of inventing a payload.
    Contracted all-device path is `logout_all`.
  - Auth flow: welcome language selector (English/বাংলা,
    full localisation MA26), terms/privacy notice on
    registration, existing-account + rate-limit + unavailable
    error states (never merge by email), OTP copy states it is
    used only if the selected provider supports it (preview
    code labelled), recovery copy: reviewed ceremony, no
    email/SMS-only reset, encrypted-history keys not restored.
  - Mock sign-in remains labelled "Preview sign-in — not
    verified identity"; verified provider button disabled
    (not configured); passkey prototype labelled.
- Tests actually run: format touched files; analyze
  **No issues found**; new `test/ma14_auth_test.dart`
  19 passed + 1 screenshot skip (golden generated, inspected,
  not committed: `ma14_welcome.png`); full suite
  **377 passed / 35 skipped / 0 failed** (358 baseline + 19).
  Three existing auth widget tests initially failed from
  welcome/create layout growth; fixed by compacting welcome
  and using a by-continuing terms notice, then re-verified.
- Mocked / blocked: no real IdP/credentials (owner decision),
  no live backend run this checkpoint (transport-injected
  tests), refresh-token Keystore storage is MA15, passkey/
  recovery architecture-only, `device_revoke` schema missing,
  App Links domain unverified.
- Reviewer check first: `AuthSessionController.restore()`
  verified-only-from-backend transitions + credential clearing
  in `lib/core/auth_session.dart` / `test/ma14_auth_test.dart`;
  then mock-labelling copy in the auth flow.

### MA15 — Secure Android storage

- Status: IMPLEMENTED (locally verified; native Keystore side
  pending, app lock off by default)
- Resulting commit: this commit (batch-pushed MA14–MA16 as `870c8fc5`).
- Backend contracts fetched before storage work from
  `muse/adda-backend-next` head `c5a8894ba2`:
  `ADDA_AUTH_ARCHITECTURE.md`, `SECURITY_AUDIT.md`, `CP02.md`.
  Followed: P-256 Keystore device key; refresh token only in
  Keystore-wrapped storage; access 10 min memory-only; refresh
  family 24 h rotation + reuse detection.
- Audit: no plaintext refresh/access token in ordinary storage
  found. Preview store/appearance/onboarding prefs are
  non-sensitive; Network Lab CI synthetic access token is
  debug-only, read once and deleted; mock auth stores no
  passwords. Local inbox/drafts/outbox remain synthetic in
  ordinary app-private storage, labelled not encrypted.
- Implemented: new `lib/core/secure_storage.dart` —
  `SecretVault` (fake labelled not-secure;
  `KeystoreWrappedSecretVault` stores only wrapped blobs,
  throws honestly without native side, key-invalidation
  surfaces, never plaintext fallback),
  `VaultCredentialProvider` (access memory-only),
  `SecretGuardBackend` refusing secret-shaped ordinary-storage
  writes (wired in main + Network Lab), `ExpiringCache` TTL
  prune + account isolation, `AppLockController` (off by
  default, background timeout, biometric gate abstraction —
  platform gate never fakes unlock) + `AppLockScreen`,
  `SecureCleanup` logout/revocation/device wipe coordination,
  honest `storageSecuritySummary`. Boundaries + native spec in
  `MA15_SECURITY_STORAGE.md`.
- Tests actually run: format touched files; analyze
  **No issues found**; new `test/ma15_storage_test.dart`
  12 passed; full suite **389 passed / 35 skipped / 0 failed** (377 baseline + 12).
- Mocked / blocked: native Keystore/BiometricPrompt channels
  absent (no `android/` shell) — platform implementations
  fail honestly; local persistence not encrypted at rest until
  CP02/MLS (MA16); app lock unreviewed and off by default;
  physical-device Keystore verification pending.
- Reviewer check first: vault never-plaintext paths +
  `SecretGuardBackend` refusal in
  `lib/core/secure_storage.dart` / `test/ma15_storage_test.dart`;
  then cleanup wipe scope.

### MA16 — MLS and client-side encryption

- Status: IMPLEMENTED (adapter boundaries locally verified;
  encryption NOT complete, private messaging gated off)
- Resulting commit: this commit (batch-pushed MA14–MA16 as
  `870c8fc5`).
- Backend contracts fetched before encryption work from
  `muse/adda-backend-next` head `f1b3a2b65b` (advanced past
  MB18): `ADDA_MLS_CONTRACT.md`, `ADDA_MLS_COORDINATION.md`,
  `CP02.md`. Followed: flag `a05` default off/lab only;
  ciphersuite pinned `0x0001`; opaque blobs 1–65536
  base64url; key-package register/claim/status (keep ≥5,
  thumbprint binding, last-resort rotation); group create;
  commit epoch/replay rules; commit fetch in-order fail-closed
  on gaps; welcome queue/claim once; revocation suspend +
  wipe + tombstone; recovery joins current epoch only, prior
  history never restored; no plaintext fallback.
- Library evaluation in `MA16_MLS_EVALUATION.md`: OpenMLS
  primary candidate (MIT, 2026 audit excluding providers),
  Dart `openmls` only with pinned-source native builds,
  mls-rs fallback, MLS++ interop only. No dependency added;
  integration blocked on spike + supply-chain review +
  test vectors + independent review + two-phone tests.
- Implemented `lib/core/mls.dart`: `MlsFeatureGate`,
  `MlsEngine` boundary, `UnavailableMlsEngine` (honest
  failure), `FakeMlsEngine` (synthetic labelled, tests only),
  `MlsStateStore` (Keystore-wrapped via MA15 channel, never
  plaintext; fake labelled), `MlsCoordinator` (contract ops,
  assertSendAllowed, duplicate/replay rejection, decrypt
  failure = limited error + sync trigger, trust fingerprint),
  `MlsEncryptionBadge` (E2EE lock only when reviewed engine +
  established non-suspended group; synthetic labelled).
- Tests actually run: format touched files; analyze
  **No issues found**; new `test/ma16_mls_test.dart`
  16 passed; full suite **405 passed / 35 skipped / 0 failed**
  (389 baseline + 16).
- Mocked / blocked: no reviewed MLS library integrated, no
  real cross-device encryption, no live backend run
  (transport-injected tests, synthetic blobs); credential
  issuance beyond thumbprint binding, external-commit policy,
  interop vectors, independent review, two-phone acceptance
  all open. Encryption completion criteria NOT met.
- Reviewer check first: indicator gating + no-plaintext-
  fallback paths in `lib/core/mls.dart` /
  `test/ma16_mls_test.dart`; then epoch/gap handling.

### Next: MA17

Inbox and conversation list (brief §10) on existing
connected inbox; performance scenarios 10/50/100/500.

## MA17 — Inbox and conversation list

- Status: IMPLEMENTED (locally verified; parent batch-pushes
  MA17–MA19). Starting commit: MA16 `18bd531` (MA14–MA16
  batch-pushed as `870c8fc5`). Resulting commit: this commit.
- Defects found: Chats tab was an eager `ListView` (every row
  built), store inbox/unread/last-message rescanned all history
  per room, no pull-to-refresh/pagination on the main inbox,
  message/draft previews always shown, connected panel mixed
  archived rooms into All chats with no draft/time/cap.
- Implemented:
  - `store.dart`: per-room + id message indexes (rebuilt on
    load/sync, maintained on send/remove/revise); inbox sort
    pinned → last activity → room id (stable); persisted
    `showPreviews` privacy setting (default on).
  - New `lib/m04/inbox_projection.dart`: single-pass immutable
    entries, preview/draft masking in one place, `InboxPager`
    50-row window (grow on scroll/button, reset on
    account/filter/search change).
  - Chats tab: `CustomScrollView` + `SliverList.builder`
    (off-screen rows not built), pull-to-refresh through the
    MA01b verified-retry path, PageStorage scroll retention,
    row keys, masked search snippets, Message previews switch
    in Profile. MA13 connection banner states and private-
    unread semantics preserved; no presence invented.
  - Connected panel: Pinned/All chats/Archived sections,
    draft state (text not shown), last-activity time, 50-row
    render cap with Show more.
- Measured (headless, best of 5, synthetic): projection
  10 chats 0.35ms, 50 → 1.54ms, 100 → 2.26ms, 500 → 7.74ms;
  500-conversation inbox built **4 rows** in a 360×720
  viewport (was: all rows). Not device FPS.
- Tests actually run: format touched files; analyze
  **No issues found**; new `test/ma17_inbox_test.dart`
  13 passed + 1 screenshot skip (golden generated, inspected,
  3 existing drag finders updated ListView→CustomScrollView,
  assertions unchanged;
  not committed: `ma17_inbox_hidden_previews.png`); full
  suite **418 passed / 36 skipped / 0 failed**
  (405 baseline + 13).
- Mocked / blocked: room aliases still absent from connected
  summaries (Direct/Group labels, backend dependency);
  server-side search/pagination beyond `inbox` cursor not in
  contract; preview data synthetic; physical-device scroll
  performance pending (MA32).
- Reviewer check first: preview masking (list + search +
  draft) and virtualization/pager behaviour in
  `lib/m04/inbox_projection.dart`, `lib/main.dart`
  (`_inboxScroll`/`inboxSlivers`), `test/ma17_inbox_test.dart`;
  then store index maintenance on send/remove/revise.

## MA18 — Direct and group messaging

- Status: LOCALLY VERIFIED (batch push after MA19). Starting
  commit: MA17 `8124fb3`. Resulting commit: this commit.
- Contract checked first: `muse/adda-backend-next` head had
  advanced to `3cd1b583` (MB22 final handover). Read
  `ADDA_API_CONTRACT.md` + `ADDA_MULTIROOM_API.md`. Followed:
  MB14 delivery semantics (send-accepted ≠ delivered, idempotent
  `(sender, clientId)`, per-room `seq` ordering, tombstone
  deletes, edit-as-event, join floor), public receipts only for
  read state, private unread never publishes, `history` op
  schema, typing/heart/edit/delete ops exist in contract.
- Defects found: connected thread claimed edit/delete had no
  server operation (false — ops exist; the USB-lab `PhoneInbox`
  wrapper lacks them); no forward, no delete-for-me, no
  in-thread search, long threads rendered unbounded window,
  lifecycle states conflated in strings.
- Implemented:
  - New `lib/m04/message_lifecycle.dart`: distinct
    draft/queued/sending/accepted/delivered/read/failed/
    deleted/localPreview states, legal-transition table
    (optimistic → delivered/read impossible), honest labels +
    semantics ("Accepted by server. Not yet confirmed
    delivered."), `ThreadWindow` 50-message pager,
    in-thread search, `GroupPermissions` owner/member
    reflection, honest group-authz error copy.
  - Thread: forward sheet (local send; connected queues via
    durable outbox with target roster rev, stale rev fails
    honestly, marked "Forwarded:"), delete-for-me (account-
    scoped hide flag, survives sync cleanup) vs
    delete-for-everyone, search action with jump + highlight
    (window expands to match), load-older window with
    remaining count, corrected connected edit/delete copy.
  - Group members sheet states owner-only remove/transfer,
    server-enforced; denial copy from `groupAuthzMessage`.
  - Existing reply/reaction/edit/copy/select/typing/jump-to-
    latest/media placeholder preserved; typing stays
    privacy-gated via network UI, none invented.
- Tests actually run: format touched files; analyze
  **No issues found**; new `test/ma18_messaging_test.dart`
  8 passed + 1 screenshot skip (golden generated, inspected,
  not committed: `ma18_thread.png`); 2 existing finders
  updated for renamed delete labels, assertions unchanged;
  full suite **426 passed / 37 skipped / 0 failed**
  (418 baseline + 8).
- Mocked / blocked: no delivered signal exists in the RPC
  contract, so delivered state is modelled but never
  produced; connected edit/delete-for-everyone need a
  `PhoneInbox` wrapper (packages/ out of scope) — labelled
  not-wired, nothing faked; m04 connected path already has
  edit/delete/history paging; no live backend run.
- Reviewer check first: lifecycle derivation/transitions in
  `lib/m04/message_lifecycle.dart` + `test/ma18_messaging_test.dart`;
  then forward/delete-for-me in `lib/thread.dart`.

## MA19 — Offline synchronisation and recovery

- Status: LOCALLY VERIFIED (batch push MA17–MA19 by parent).
  Starting commit: MA18 `475e3a9`. Resulting commit: this commit.
- Contract checked first: `muse/adda-backend-next` head unchanged
  at `3cd1b583` (MB22 final handover). Followed
  `docs/ADDA_MULTIROOM_API.md`: sync_all batches ≤20 rooms /
  ≤200 slots, per-room errors isolated except session failure,
  send idempotent on `(sender, clientId)`, per-room `seq`
  ordering, join floor, rate limits (send 60/min, sync_all
  20/min, `rate_limited` 429). No new offline contract exists.
- Defects found: unbounded outbox; permanent server rejections
  burned all automatic retries; `rate_limited` retried on the
  short backoff; duplicate clientId could create two outbox
  entries; concurrent flush could submit one entry twice;
  account switch mid-flush could submit the previous account's
  queued envelopes under the new account; session failure
  mid-flush leaked as unhandled error; `cursor_ahead` stalled a
  room forever; a sync gap stalled a room forever; applied
  sync batches were only persisted at the end (kill mid-sync
  replayed everything); far-future `nextRetryAt` after a clock
  change stalled the queue; duplicated persisted outbox entries
  restored as two sends; durable-write failures were hidden.
- Implemented:
  - `OutboxEntry`: `maxOutboxEntries` 200 queue bound (new sends
    rejected honestly, queued entries never dropped),
    `lastErrorCode` persisted, permanent-failure immediate fail,
    rate-limit minimum delay, jittered exponential backoff
    capped 60s, clock-skew `dueAt` guard + `clampRetryWindow`
    on restore; future `lastSyncedAt` never shows negative age.
  - Controller: failure classification
    (`permanentSendCodes`; `unavailable` stays transient),
    in-flight clientId set (concurrent flush/retry submits
    once), duplicate-pending guard, flush generation guard
    (stale-account discard), session-failure clean stop,
    `cursor_ahead` conflict recovery (server authoritative:
    drop room events, resync from floor, outbox kept,
    `cursorResetRooms` surfaced), sync-gap fill via contract
    `sync` op contiguously (hidden events advanced, never
    invented; still-gapped keeps honest `sync_gap`), per-batch
    persistence for partial-sync recovery, restore dedupe by
    clientId, `persistFailed` surfaced.
  - Honest UI: "Queued — will retry" bubble label (distinct
    from Sending/failed), panel notices for queue-full,
    offline-save failure, and cursor-reset resync.
  - Preserved: durable outbox, per-room order blocking,
    cursors never past a refused gap, dedupe by id/seq/clientId,
    account isolation, revocation wipe, retry reuses clientId.
- Tests actually run: format touched files; analyze
  **No issues found**; new `test/ma19_offline_test.dart`
  14 passed (permanent rejection, rate-limit delay, queue-full,
  duplicate clientId, clock skew, cursor_ahead resync, gap
  fill, partial-sync persistence, stale-account flush,
  concurrent flush, ack-lost dedupe, kill/restart restore,
  revocation mid-flush, persist-failure surfacing); full suite
  **440 passed / 37 skipped / 0 failed** (426 baseline + 14).
- Mocked / blocked: no live backend run (scripted synthetic
  RPC); no WebSocket/push transport in contract (long-poll
  remains); physical-device kill/background/network-loss
  verification pending MA32; local persistence still synthetic
  and not encrypted at rest until CP02/MLS reviewed.
- Reviewer check first: flush generation/in-flight guards and
  failure classification in `lib/m04/connected.dart`
  (`flushOutbox`, `_writeOp`), cursor/gap recovery in
  `_applyRoomSync`/`syncAll`, then `test/ma19_offline_test.dart`.

- Batch push: MA17–MA19 pushed as `e7e72cd3` to
  `muse/adda-android-next` (parent-verified).

### MA20 — Media, files and voice messages

Status: LOCALLY VERIFIED (synthetic bytes); real media BLOCKED.
Local commit: see git log (parent batch-pushes MA20–MA22).

- Contract checked first: `muse/adda-backend-next` head
  unchanged `3cd1b583` (MB22). MB16 attachment contract from
  `docs/ADDA_API_CONTRACT.md` + `MUSE1_NEXT_REPORT.md`, exact
  schemas verified against backend `attachments.mjs`:
  `attachment_reserve` {room, blobRef 8–128, sizeBytes ≤25MiB,
  kind image|voice|file|video|audio|document, sha256?
  base64url}, `attachment_complete` {id, sha256} digest
  required and must match reserved digest, `attachment_list`
  ready only, `attachment_remove`, one-time 5-minute
  `attachment_grant`/`attachment_grant_redeem` (metadata only,
  bound to attachment+account+device). No object-store/byte
  endpoint exists; quota 200MiB/account, 50 pending cap.
- Defects found: no client wiring for reserve/complete/grant
  ops; local video/file limits (200/100MiB) exceed the server
  25MiB cap with no warning; no unsafe-file assessment
  (executable/double-extension/spoofed/bidi names passed);
  no metadata stripping; no media viewer; no cache accounting.
  `packages/network_dart` `completeAttachment` still sends no
  digest (MB16 requires it) — out of scope, flagged for owner.
- Implemented `lib/m04/media.dart`:
  - `BackendAttachmentRepository` over MA13 gateway, exact
    payloads, strict parsing, kind mapping (photo→image,
    pdf→document), hex↔base64url digest conversion, server-cap
    errors surfaced in preview sheet before queueing.
  - `MediaUploadSession`: reserve → bytes → complete(digest) →
    ready ONLY on server `status: ready`; progress/cancel
    (removes reservation)/retry (reuses reservation); missing
    digest never completes. `MediaDownloadSession`: grant →
    redeem → metadata+digest verified against expected
    manifest → bytes; mismatch not trusted; retry = fresh
    one-time grant.
  - `MediaByteTransport`: labelled synthetic + honest
    unavailable (no object store). Encrypted attachments stay
    behind reviewed MLS (MA16 gated); no encryption claimed.
  - `assessMediaSafety`: dangerous/double extensions,
    extension↔mime spoofing, bidi/control names blocked in
    preview sheet (send disabled); archives warn.
  - `stripImageMetadata`: pure-Dart JPEG APP1(EXIF/XMP)+COM
    and PNG eXIf/tEXt/iTXt/zTXt removal; malformed input
    unchanged+flagged; digest must be computed after stripping.
  - `MediaViewerScreen` (honest synthetic placeholder, zoom,
    safety/encryption labels) wired to completed attachment
    card tap; `MediaStoragePanel` cache accounting by kind +
    clear, wired into Storage & offline. Voice record/
    waveform/speed (MA08) and picker/preview/queue
    progress-pause-cancel-retry (MA05) preserved.
- Tests actually run: dart format touched files; analyze
  **No issues found**; new `test/ma20_media_test.dart`
  21 passed (contract mapping/server cap, digest round-trip,
  exact reserve payload, pre-call rejection, complete
  digest/ready gates, grant/redeem, upload ready/retry/
  missing-digest/cancel/unavailable, download verify/mismatch,
  safety blocked/warning, JPEG/PNG stripping + malformed,
  cache summary, viewer/panel/preview-block widgets); full
  suite **461 passed / 37 skipped / 0 failed** (440 + 21).
- Mocked / blocked: no object-storage provider or byte
  endpoint (bytes synthetic/labelled); native picker/recorder/
  player channels pending (no `android/` shell); byte-level
  digest computation native-pending (manifest digest supplied
  by picker layer); metadata stripping JPEG/PNG only;
  encrypted attachments blocked on reviewed MLS/CP02;
  physical-device media verification pending MA32.
- Reviewer check first: ready-only-on-server-confirmation in
  `MediaUploadSession.run` and digest/metadata verification in
  `MediaDownloadSession.run` (`lib/m04/media.dart`), then
  safety blocking in preview sheet.

## MA21 — Audio and Video Calls (brief §14)

Status: IMPLEMENTED / LOCALLY VERIFIED (signalling only).
Local commit: see git log (parent batch-pushes MA20–MA22).

- Contract checked first: `muse/adda-backend-next` head
  unchanged **3cd1b583** (MB22); MB19 in
  `docs/ADDA_API_CONTRACT.md`: `call_signal` {id, kind
  offer|answer|ice, payload base64url ≤16 KiB}, parties only,
  accepted/connecting/connected/reconnecting only, offer from
  caller / answer from callee / ICE either, per-call sequence,
  expire with call; `call_signal_poll` {id, after?};
  `call_reconnect` {id}. Signalling only — no media/NAT/TURN
  claim follows.
- Defects found: no MB19 client wiring; unavailable media
  transport threw unhandled in answer/remote-accepted (could
  strand UI in connecting); signalling invite failure
  unhandled (ringing forever); route cycling faked
  bluetooth/wired routes; call history unbounded and not
  account-isolated; no PiP/minimise boundary.
- Implemented: new `lib/m04/call_signalling.dart`
  (`BackendCallSignallingRepository` exact payloads, strict
  parsing, malformed poll fails closed, poll dedupe/sort,
  16 KiB payload cap); controller role/phase signal rules,
  contiguous signal cursor, reconnect only on server
  confirmation (stays reconnecting otherwise), media-start
  failure = honest failed state + hangup + history (signalling
  accepted never shown as media-connected), invite failure
  honest, route cycling only over platform-reported routes,
  `PipGateway` (fake + `adda/pip` channel, honest false without
  Android shell) with Minimise control, history capped at 100
  and cleared on account switch. MA09 preserved: 1:1/group,
  incoming/outgoing, mute/speaker/camera flip (consent-gated,
  camera off by default), poor-network audio-only fallback,
  reconnect backoff, permissions, history, synthetic labels.
- Tests actually run: dart format touched files; analyze
  **No issues found**; new `test/ma21_calls_test.dart`
  12 passed (payload cap, exact ops, poll dedupe/cursor,
  malformed fail-closed, role/phase rules, reconnect
  confirmation, unavailable-media honesty, invite failure,
  camera consent, route honesty, PiP, history bound/isolation,
  in-call widget); one MA09 route assertion updated for
  reported-route rule; full suite **473 passed / 37 skipped /
  0 failed** (461 + 12).
- Mocked / blocked: **no WebRTC media, no TURN** — reviewed
  dependency + provider decisions blocked (owner/ChatGPT);
  no real-call claim until two-device media test (MA32);
  native PiP/audio-route/permission channels pending Android
  shell; group media roster events not in contract; call push
  wakeup pending MA22; physical-device verification MA32.
- Reviewer check first: media-failure honesty in
  `_startMedia` and MB19 role/phase/cursor rules in
  `lib/m04/calls.dart` + `lib/m04/call_signalling.dart`.

## MA22 — Notifications and Deep Links (brief §15)

Status: IMPLEMENTED / LOCALLY VERIFIED (synthetic push only).
Local commit: see git log (parent batch-pushes MA20–MA22).

- Contract checked first: `muse/adda-backend-next` head
  unchanged **3cd1b583** (MB22). `docs/ADDA_API_CONTRACT.md`
  lists `push_register`/`push_unregister` in the op surface
  but publishes **no payload schema**; Muse 1's report states
  push tokens are stored hashed, no provider is configured, a
  token vault is required, and push delivery stays disabled
  until CP02 identity/MLS gates pass. No payload was invented
  and no delivery is claimed.
- Defects found: notification settings printed the full push
  token in the UI; `main.dart` created a fresh
  `NotificationPrefs` on every build so settings never stuck;
  no deep-link parser/router existed; notification routing
  covered only message type with no app-lock/auth gating;
  quiet hours/mute/permission/preview rules were scattered.
- Implemented: new `lib/m04/notifications.dart` —
  `decideNotification` single decision point for
  message/call/meetup/reminder (disabled, permission state,
  per-conversation mute, archived, quiet hours with meetup
  exception, calls ring through quiet hours but never
  through disabled/permission/mute; content-free text unless
  BOTH notification-preview and chat-list-preview opt-ins are
  on); strict `adda://chat|meetup|call|settings` deep-link
  parser (foreign schemes rejected — App Links domain
  unverified, sensitive query keys, userinfo/ports, malformed
  ids rejected); notification payload parser for all kinds
  (sensitive keys rejected, never carries message text);
  `LockSafeRouter` — taps/links never bypass app lock or
  auth, route held pending bound to its account, 5-minute
  expiry, wrong-account and logout/revocation drops;
  `PushRegistrationController` lifecycle (sign-in +
  permission required, account switch unregisters previous,
  logout/revocation unregister, rotate, synthetic labelled,
  platform failure honest). Token masked in settings UI
  (`maskPushToken`); shared prefs instance wired in main.
  MA05 permission gateway/fakes and MA06 quiet hours preserved.
- Tests actually run: dart format touched files; analyze
  **No issues found**; new `test/ma22_notifications_test.dart`
  13 passed (content-free default, dual preview opt-in,
  suppression matrix, quiet-hours/call/meetup rules, deep-link
  valid/reject, payload kinds, lock-held route executes after
  unlock, signed-out/wrong-account/expired/logout routing,
  registration lifecycle + masking, platform honesty,
  settings widget); full suite **486 passed / 37 skipped / 0 failed** (473 + 13).
- Mocked / blocked: **no push provider/FCM, no delivery** —
  synthetic tokens only, labelled; backend `push_register`
  schema unpublished + token vault/provider/CP02 gates
  (owner/Muse 1); native notification/permission channels and
  AndroidManifest deep-link intent filters pending Android
  shell; App Links domain unverified; physical-device
  notification/lock-screen verification MA32.
- Reviewer check first: `LockSafeRouter` pending/flush rules
  and `decideNotification` suppression order in
  `lib/m04/notifications.dart` + `test/ma22_notifications_test.dart`.

### Next: MA23

Meetups and communities (brief §16): location privacy, no
continuous location; check backend docs for meetup/community
contract changes first.

### MA23 — Meetups and Communities

- Status: LOCALLY VERIFIED (batch push MA23–MA25 by parent;
  MA20–MA22 batch pushed as `e50c5d2b`). Resulting commit:
  this commit.
- Contract checked first: `muse/adda-backend-next` head
  unchanged **3cd1b583** (MB22). MB07 published
  `poll_convert` (closed poll, winning option, creator/owner,
  idempotent); no community, location-sharing, report or
  block payload schema is published — none was invented;
  safety/community actions are local/synthetic and labelled.
- Defects found: waitlist never promoted when seats freed;
  MA06 `.ics` export always embedded the exact place; no
  host controls (capacity edit, attendee removal, RSVP lock);
  no report/block; no community visibility/join requests/
  moderators; reminders bypassed the MA22 decision engine.
- Implemented: new `lib/m04/meetups.dart` —
  `visiblePlace` projection (hidden / approximate area /
  exact only for host + confirmed attendees, blocked viewers
  see nothing), privacy-aware `buildPrivateIcs`, one-time
  expiring location share (≤2h, coarse label, deliberately
  no continuous/stream API — Adda never tracks continuous
  location), FIFO `Waitlist` promotion on RSVP cancel /
  capacity increase / attendee removal (blocked skipped),
  host-only capacity (never below confirmed), remove
  attendee, RSVP lock; community visibility
  (private/invite-only/public-preview with name/description/
  member-count only), deduped join requests, moderator
  approve/remove (owner irremovable, blocked never admitted);
  synthetic-labelled report/block (blocked hidden, cannot
  RSVP/join); reminder decisions routed through MA22
  `decideNotification` (quiet/mute/permission/content-free,
  place never in text). `MeetupSafetyPanel` wired into
  meetup detail (precision chips, RSVP lock, waitlist,
  report/block). MA06 create/RSVP/polls/calendar preserved.
- Tests actually run: dart format touched files; analyze
  **No issues found**; new `test/ma23_meetups_test.dart`
  9 passed (place projection, ics non-leak, one-time expiry,
  waitlist promotion, host-only/lock, join/moderator/preview,
  report/block, MA22 reminder decision, panel widget);
  full suite **495 passed / 37 skipped / 0 failed** (486 + 9).
- Mocked / blocked: no server moderation/community/location
  contract (owner/Muse 1); reports/blocks local only;
  native calendar/alarm channels pending Android shell;
  physical-device verification MA32.
- Reviewer check first: `visiblePlace` + `buildPrivateIcs`
  non-leak and waitlist promotion in `lib/m04/meetups.dart`
  + `test/ma23_meetups_test.dart`.

### Next: MA24

Scheduled messages/reminders (brief §17): UTC contract,
local display, passed time ≠ delivered.

### MA24 — Scheduled Messages and Reminders

- Status: LOCALLY VERIFIED (batch push MA23–MA25 by parent).
  Resulting commit: this commit.
- Contract checked first: `muse/adda-backend-next` head
  unchanged **3cd1b583** (MB22). `docs/ADDA_API_CONTRACT.md`
  lists `schedule/reschedule/cancel/list` (20/min) but
  publishes no payload schema; existing typed-client shape
  {room, clientId, envelope, sendAt UTC ISO, reply?} used
  unchanged, no fields invented. Envelope is base64, not
  encryption.
- Defects found: no client cap/horizon (audit P3: server has
  none either), no minimum lead, passed-time jobs stayed
  "pending" (implying delivery), no edit path, offline
  schedule failure lost the intent, no reminder
  snooze/missed model.
- Implemented: new `lib/m04/scheduled.dart` — time
  validation (future, ≥1min lead, ≤1y horizon), 50 pending
  cap, `ScheduleZone` UTC-storage/local-display conversion
  (Asia/Dhaka +06:00 tested, negative offsets round-trip;
  device DST via `DateTime.toLocal`), state derivation where
  passed time = "awaiting server dispatch, not yet
  delivered" and only server terminal status confirms
  dispatch (never recipient delivery), offline
  `ScheduledIntent` queue (this phone only, will not send
  while offline, retry reuses clientId, stale intents
  dropped honestly instead of firing late; gated-off
  `unavailable` never queued), local edit in place vs server
  edit honestly refused (cancel + re-schedule, text not
  returned), reminders (message/meetup/custom) with
  due/missed/snooze/done routed through MA22
  `decideNotification` (quiet hours/mute/permission,
  always content-free). List UI shows honest state labels.
- Tests actually run: dart format touched files; analyze
  **No issues found**; new `test/ma24_scheduled_test.dart`
  10 passed (timezone conversion, validation, passed≠delivered,
  local schedule/edit/cancel, cap, offline stale, reminder
  states + quiet-hours suppression). First full run had 1
  failure (existing B06 test: gated-off must surface, not
  queue) — fixed, assertions unchanged. Full suite
  **505 passed / 37 skipped / 0 failed** (495 + 10).
- Mocked / blocked: no published schedule schema or server
  cap/horizon (Muse 1); no live backend run; native alarm
  delivery pending Android shell; physical-device
  offline/reboot verification MA32.
- Reviewer check first: passed-time/offline honesty in
  `lib/m04/scheduled.dart` + `retryScheduledIntents` in
  `lib/network_ui.dart`; then `test/ma24_scheduled_test.dart`.

## MA25 — Settings, Privacy and Account Controls

- Status: IMPLEMENTED + LOCALLY VERIFIED (local commit below;
  parent batch-pushes MA23-25).
- Defects found: privacy screen defaulted last-seen to
  Everyone, contradicting its hidden-by-default promise;
  Settings Privacy/Blocked rows were dead-end previews despite
  local capability; no blocked list, data export/delete, or
  help/about/version; language + notification rows implied
  working localisation/push.
- Implemented: new `lib/m04/settings.dart` — `settingsAudit`
  classifying every control (workingLocal / workingBackend /
  previewOnly / unavailable) with honest labels audited
  against MA14-24; `BlockedUsersScreen` wired to the real
  local block list (device-local label, unblock confirm);
  `DataControlsScreen` (counts-only local export summary, no
  message text; delete-account flow states no published
  operation and deletes nothing, never fake success; local
  wipe labelled unavailable where unwired, confirm where
  wired); `HelpAboutScreen` (version 0.1.0+1, preview
  identity, encryption/push status). Settings rows wired in
  `main.dart`; language/notification subtitles honest;
  last-seen default now Nobody. Appearance, previews, quiet
  hours, storage panel preserved.
- Tests actually run: dart format touched files; analyze
  **No issues found**; new `test/ma25_settings_test.dart`
  6 passed (audit completeness/no-overclaim, hidden-by-default,
  unblock confirm, export/delete honesty, help/about, wired
  rows). Full suite **511 passed / 37 skipped / 0 failed**
  (505 + 6).
- Mocked / blocked: server block list, server data export
  and account-deletion operation unpublished (owner/Muse 1);
  verified identity/IdP, push provider, reviewed encryption
  gates unchanged; physical-device verification MA32.
- Reviewer check first: `settingsAudit` labels vs rendered
  screens in `lib/m04/settings.dart` +
  `test/ma25_settings_test.dart`; then delete-account honesty.

## MA26 — Accessibility and Localisation

- Status: IMPLEMENTED + LOCALLY VERIFIED (local commit below;
  MA23-25 batch push awaiting rokib approval, parent handles).
- Audit: language preference existed but no string table (chrome
  always English); connection indicator already dot+label;
  IconButtons already tooltip-labelled; text scale + reduced
  motion already wired in MaterialApp builder.
- Implemented: new `lib/core/l10n.dart` — `AppLanguage`
  (English/বাংলা/English+বাংলা from existing preference),
  complete EN+BN string tables (48 keys: navigation, banner,
  common actions, settings, status/lifecycle labels),
  `AddaStringsScope`/`context.tr`, MaterialApp locale en/bn,
  navigation/banner/tab-header/tooltips localised. Honest
  scope: app chrome localised, deeper screens still English —
  profile subtitle + settings audit say so (language now
  workingLocal, not previewOnly). WCAG contrast helpers +
  computed AA verification of all token text pairs (both
  accents × brightness); status descriptors icon+label (never
  colour-alone); 48dp `MinTouchTarget`.
- Tests actually run: dart format touched files; analyze
  **No issues found**; new `test/ma26_accessibility_test.dart`
  7 passed (table completeness/no-copy-paste, preference
  mapping/fallback, computed contrast AA, Bangla chrome at
  2x text scale no overflow, RTL no overflow, semantics label
  + 48dp target, status descriptors). One MA25 finder updated
  for the new language label + audit capability assertion
  (language previewOnly→workingLocal). Full suite
  **518 passed / 37 skipped / 0 failed** (511 + 7).
- Mocked / blocked: deeper-screen strings still English
  (incremental); headless Bangla renders tofu (harness font
  gap — tables/logic tested, not glyphs); TalkBack on a real
  device pending MA32; no RTL language shipped yet (layout
  verified RTL-ready only).
- Reviewer check first: string-table completeness + honest
  scope labels in `lib/core/l10n.dart`; contrast pairs in
  `test/ma26_accessibility_test.dart`.

## MA27 Performance

- Status: IMPLEMENTED + LOCALLY VERIFIED (local commit below;
  MA23-25 batch push still awaiting rokib approval).
- Measured only, headless `flutter test` on this VM, best of 5,
  synthetic data — NOT emulator, NOT physical-device FPS or
  cold-start (MA32). Before -> after:
  - startup hydration, 10k saved messages: 111.6ms -> 95.1ms
    (within run noise; no startup claim)
  - inbox 500 projection (MA17 path): 13.4ms -> 12.5ms
  - totalUnread badge, 500 rooms: 1.10ms -> 1.15ms (but now
    computed once per build instead of 3x in main.dart)
  - thread 1000 messages() repeat read: 0.137ms -> ~0ms
    (cached visible list, invalidated on mutation)
  - search 10k messages, 50-hit cap: 9.3ms -> 7.0ms
  - inbox rows built at 500 conversations: viewport-windowed
    (<60 ListTiles in test viewport, MA17 sliver preserved)
- Implemented: room-id index (room()/messages()/message() O(1),
  was linear scan per row/read); bounded (32-room) cached
  visible-message lists invalidated by version bump on
  _changed()/synchronize(); search bounded top-50 newest hits
  (was collect-all + sort) with per-search sender-name cache;
  unread badge once per build; new `lib/core/performance.dart`
  — explicit image-cache bounds (100 entries / 32MiB, applied
  at startup; no raster images exist yet, guard for real
  media) + bounded LRU cache for derived data.
- Tests actually run: dart format touched files; analyze
  **No issues found**; new `test/ma27_performance_test.dart`
  7 passed (hydration/inbox/thread/search budgets, cache
  invalidation, LRU bound, image-cache bounds, windowed rows).
  Full suite **525 passed / 37 skipped / 0 failed** (518 + 7).
- Mocked / blocked: no emulator/physical measurements, no
  frame-timing/jank profile, no real media decode; budgets
  are regression guards with wide headroom, not device claims.
- Reviewer check first: visible-list cache invalidation in
  `lib/store.dart` (`_visibleVersion` bumps) + bounded search
  in `lib/m04/inbox.dart`.

### Next: MA28

Lifecycle (brief §21): background/foreground, process death,
rotation, low memory, permission changes.

## MA28 Android Lifecycle

- Status: IMPLEMENTED + LOCALLY VERIFIED (local commit below;
  MA23-25 batch push still awaiting rokib approval).
- Defects found: MA15 app-lock timeout existed but nothing
  called onBackground/onForeground (enabling it would never
  lock); no app-level lifecycle flush (only thread onInactive);
  no memory-pressure cache shedding; home tab/selected room
  not persisted, so process death lost navigation context.
- Implemented: new `lib/core/lifecycle.dart`
  `LifecycleCoordinator` — inactive flushes; hidden/paused
  flush once + app-lock background + pause sync; resumed
  applies lock timeout + resume sync + permission recheck
  (grant revoked in Settings while backgrounded is noticed;
  unknown platform state never assumed granted); detached
  flushes. `handleMemoryPressure` sheds derived caches only
  (image cache + store visible-list cache), never
  drafts/outbox/messages. `SyncConstraints` battery/metered
  honest-unknown default, constrained slows polling x4,
  never blocks sending. `NavRestore` account-bound validated
  snapshot (tab range, room exists, 7-day staleness).
  Store persists navTab + selectedRoom in meta (validated on
  load); Home restores tab and persists on change; OrbitApp
  observes lifecycle + memory pressure and flushes/sheds via
  the store passed from main(). Draft + pending clientId
  restore across process death verified (MA19 idempotency).
- Tests actually run: dart format touched files; analyze
  **No issues found**; new `test/ma28_lifecycle_test.dart`
  8 passed (background flush-once/pause/lock-timeout,
  permission revocation noticed + re-grant clears, unknown
  not granted, memory pressure sheds cache not data,
  process-death draft/tab/room restore, NavRestore
  validation, constraints, rotation/resize widget).
  Full suite **533 passed / 37 skipped / 0 failed** (525 + 8).
- Mocked / blocked: no Android shell — real permission
  recheck, battery/metered state, WorkManager/background
  limits and physical process-death/rotation verification
  pending MA32; app lock still off by default (unreviewed),
  coordinator accepts the controller when wired.
- Reviewer check first: state handling in
  `lib/core/lifecycle.dart` + `test/ma28_lifecycle_test.dart`;
  then nav persistence validation in `lib/store.dart`.

### Next: MA29

Diagnostics (brief §22): safe diagnostics, never log
tokens/keys/plaintext/location.

## MA29 Diagnostics and Support

- Status: IMPLEMENTED + LOCALLY VERIFIED (local commit below;
  batch pushes still awaiting rokib approval, parent handles).
- Logging audit: no `print`/`debugPrint`/`developer.log` anywhere
  in `lib/`; structured exceptions expose codes only
  (`ApiException(code, kind)`, `ConnectedFailure(code)`,
  `MlsDecryptFailure(diagnosticCode)`). Defect: no diagnostics
  surface at all, and the one full push token printed in
  settings was already masked in MA22.
- Implemented: new `lib/core/diagnostics.dart`.
  `DiagnosticsLog` bounded 200-event in-memory ring accepting
  structured fields only (category/code/correlationId/count —
  no free text); codes allowlist-sanitized (a token/message
  passed as a code becomes `redacted_code`), MA13 correlation
  ids pattern-validated. `DiagnosticsSnapshot` = app version,
  connection state, environment name, aggregate counts,
  last-sync age, error-code histogram, events.
  `redactText` defence-in-depth over the finished export
  (Bearer, JWT, secret assignments incl. push_token,
  coordinates, emails, long blobs) so preview == export.
  `DiagnosticsScreen` wired from Help & about: verbatim
  preview, copy to clipboard, clear events; send-to-support
  labelled not available, nothing sent automatically.
  Crash boundary: `LocalOnlyCrashReporter` (disabled, sends
  nothing) records error type name only — never message/stack;
  `installLocalErrorHandlers` in main() defers to previous
  handlers. Settings audit gains `diagnostics` workingLocal
  entry with honest label.
- Tests actually run: dart format touched files; analyze
  **No issues found**; new `test/ma29_diagnostics_test.dart`
  7 passed (allowlist sanitization, ring bound/clear,
  seeded-secret redaction proofs for bearer/JWT/tokens/
  push token/coordinates/email/blob, export codes+counts
  only, crash type-only, screen preview/copy/honest support,
  help wiring + audit entry). Full suite
  **540 passed / 37 skipped / 0 failed** (533 + 7).
- Mocked / blocked: no crash-reporting backend or support
  channel (owner decision; stays opt-in + no-plaintext if
  added); share-sheet sending unavailable without Android
  shell/plugin — copy only; events in-memory only by design
  (previous account/session never leaks into an export).
- Reviewer check first: sanitization + `redactText` patterns
  in `lib/core/diagnostics.dart` against the seeded secrets
  in `test/ma29_diagnostics_test.dart`.

### Next: MA30

Testing expansion (brief §23): never delete failing tests.

## MA30 Testing Expansion

- Status: IMPLEMENTED + LOCALLY VERIFIED (local commit below;
  batch pushes still awaiting rokib approval, parent handles).
- Added `test/ma30_integration_test.dart` (8 tests) chaining
  seams instead of repeating unit tests: auth verified ->
  inbox -> offline queued -> flush accepted (never delivered)
  -> incoming sync unread -> content-free notification ->
  diagnostics export without message text/token; revocation
  chain clears auth credentials + connected rooms/outbox +
  diagnostics and queued mail is never sent after; account
  switch isolates inbox/outbox/drafts; error-path matrix
  (every contract code -> kind, gateway transient vs MA19
  permanent-send classifications agree, unknown codes fail
  closed); malformed payloads fail closed at auth + sync;
  honesty guards (settings audit vs encryption/push/delete/
  app-lock gates, MLS gate off, scheduled passed-time +
  reminder quiet hours). One fixture correction during
  development: sync slice must start at cursor 0 (e1 snapshot)
  or the gap guard correctly refuses — assertions unchanged.
- Added `MA30_TEST_INVENTORY.md`: per-milestone coverage map
  MA12-MA29 + pre-MA12 suites, MA30 chains, known gaps.
  No test deleted or weakened.
- Tests actually run: dart format touched file; analyze
  **No issues found**; new file 8 passed; full suite
  **548 passed / 37 skipped / 0 failed** (540 + 8).
- Mocked / blocked: all transports scripted synthetic RPC —
  no live backend, IdP, MLS library, object store, push
  provider or TURN in tests; 37 skipped screenshot goldens =
  headless Bangla/emoji font gap (tofu), not code failures;
  physical-device coverage pending MA32.
- Reviewer check first: the end-to-end chain and revocation
  chain in `test/ma30_integration_test.dart`; then gaps in
  `MA30_TEST_INVENTORY.md`.

### Next: MA31

APK/release prep (brief §24): per-checkpoint APK if shell/CI
allows, SHA-256, no release signing without authorization.

## MA31 APK and Release Preparation

- Status: IMPLEMENTED + LOCALLY VERIFIED (local commit below;
  batch pushes still awaiting rokib approval, parent handles).
  No APK produced; release signing NOT authorized; not Play-ready.
- Attempted build evidence: no `apps/mobile/android/` shell, no
  java/gradle/adb, `ANDROID_HOME`/`JAVA_HOME` empty;
  `flutter build apk --debug` exit 1 "No Android SDK found";
  `flutter doctor` Android toolchain unable to locate SDK.
  `.github/workflows/` absent in this snapshot; per
  PHONE_TESTING.md the APK workflow triggers on
  `codex/alpha1-android-integration`, not this branch.
  Workflows/backend untouched.
- Added `MA31_RELEASE_PREP.md`: debug-APK procedure
  (`Adda-Android-MA31-debug-<short-commit>.apk` + SHA-256 publish/
  verify), versioning, signing policy (no keys in repo, verified
  via git ls-files), manifest/permissions audit spec, R8/ProGuard
  notes, reproducibility record, store-listing checklist.
  Compilation is not Play readiness.
- Added `lib/core/release.dart`: `addaAppVersion` single source
  (0.1.0+1, test-enforced == pubspec; Help & about + diagnostics
  now read it), artifact-name/digest validators, signing policy
  (release unauthorized), `releaseGates` (only analyze+tests
  ready; APK/signing/production/identity/E2EE/push/call-media/
  phone/Play blocked), `permissionAudit`,
  `expectedNativeChannels` (15 adda/* channels must fail honestly
  until shell implements them).
- Tests actually run: dart format touched files; analyze
  **No issues found**; new `test/ma31_release_test.dart`
  10 passed (version==pubspec, naming/digest strictness, signing
  unauthorized, Play-not-ready gates, permission audit).
  Full suite first run 557 passed / 37 skipped / 1 failed
  (network_ui presence test; passes alone — timing flake under
  parallel load, unrelated to MA31); re-run full suite
  **558 passed / 37 skipped / 0 failed** (548 + 10).
- Mocked / blocked: APK artifact (shell/SDK/CI trigger), release
  signing (owner authorization + keystore custody), Play listing/
  data-safety/account-deletion, IdP/push/TURN/MLS gates unchanged.
- Reviewer check first: `releaseGates` honesty in
  `lib/core/release.dart` + attempted-build evidence in
  `MA31_RELEASE_PREP.md`; then permission audit vs manifest when
  the shell lands.

### Next: MA32

Physical-phone acceptance + final handover: two-phone checklist
marked pending owner verification unless actually tested.

## MA32 — Physical-phone acceptance + final handover

- Status: IMPLEMENTED + LOCALLY VERIFIED (docs + guard test).
  Physical-phone acceptance: **PENDING OWNER VERIFICATION**.
  No physical phone was available in this environment; nothing
  below is PHYSICAL DEVICE VERIFIED. INDEPENDENT REVIEW REQUIRED
  (ChatGPT) before integration or release — do not merge yet.

### Branch and commits

- Branch: `muse/adda-android-next` (from integration `7298565e36`).
  Never merged to main; backend/workflows/packages untouched.
- Local final commit: this MA32 commit on top of MA31 `272ff62`
  (exact SHA recorded by parent on push; a commit cannot contain
  its own SHA).
- Pushed batch SHAs: MA12 `79e9ee57`, MA13 `91fcf3bd`,
  MA14–MA16 `870c8fc5`, MA17–MA19 `e7e72cd3`, MA20–MA22 `e50c5d2b`.
- **MA23–MA32 pending rokib approval push** (local commits:
  MA23 `eed9876`, MA24 `a22de76`, MA25 `40124c7`, MA26 `b6ec6d8`,
  MA27 `9d39544`, MA28 `c0126c1`, MA29 `23490a0`, MA30 `330954e`,
  MA31 `272ff62`, MA32 this commit). Local commits MA12–MA22:
  `b8b6f48`, `c8ab978`, `0eefcbd`, `d2a9ac6`, `18bd531`,
  `8124fb3`, `475e3a9`, `4dd6865`, `da8d15c`, `a08bdf5`, `3827771`.

### Milestone status (MA12–MA32)

All 21 milestones implemented + locally verified; none
integration-verified or physical-device-verified; unreviewed
features remain off. Incomplete-by-design (gated, labelled):
MA14 verified identity (no IdP), MA15 native Keystore/biometric
(no Android shell), MA16 reviewed MLS (adapter only, encryption
NOT complete), MA20 real media bytes (no object store), MA21 call
media (signalling only, no WebRTC/TURN), MA22 push delivery (no
provider), MA31 APK (no shell/SDK/CI trigger on this branch),
MA32 phone acceptance (pending owner). Per-milestone detail,
tests actually run, mocked/blocked and reviewer-check-first are
in each section above.

### Verification totals (actually run)

- Flutter 3.38.9. Final: `flutter analyze` **No issues found**;
  full `flutter test` **561 passed / 37 skipped / 0 failed**
  (MA31 baseline 558/37 + 3 MA32 guard tests). Skips = uncommitted
  screenshot goldens (headless Bangla/emoji font gap).
- Latest APK: **none**. No `apps/mobile/android/` shell, no
  Java/Android SDK locally (`flutter build apk` exit 1), APK CI
  triggers only on `codex/alpha1-android-integration`. Procedure
  + naming/SHA-256: `MA31_RELEASE_PREP.md`. Release signing not
  authorized; no keys in repo; compilation is not Play readiness.

### Screenshots (generated, inspected, not committed)

In `~/workspace/goals/adda-android-m04-connected-messaging/files/`:
`ma14_welcome.png`, `ma17_inbox_hidden_previews.png`,
`ma18_thread.png`, plus marathon-era `m04_cp1_*`, `m04_cp2_*`,
`m04_ma01b_*`–`m04_ma11_*` (inbox, thread, sign-in, sessions,
offline, storage, attachments, notifications, meetup, privacy,
voice, calls). Bangla/emoji tofu in headless shots is a harness
font gap, not a code defect.

### Startup / install / backend configuration

- Local: `cd apps/mobile && flutter pub get && flutter analyze
  && flutter test`. Preview mode needs no backend (synthetic,
  labelled). Network Lab: lab environment is loopback-only by
  default; staging requires explicit
  `--dart-define=ADDA_ENV=staging
  --dart-define=ADDA_API_URL=https://…`; production additionally
  requires `ADDA_PRODUCTION_APPROVED=true` (fail-closed, MA13).
  Backend contracts: `docs/` on `muse/adda-backend-next`
  (head `3cd1b583` at MA32). RPC v1 `POST /v1/rpc`, Bearer
  envelope; no WebSocket contract — HTTP RPC + `sync_all`
  long-poll.
- Phone install: only via CI APK from the integration branch
  today (`PHONE_TESTING.md`); verify published SHA-256 before
  installing, fictional data only.

### Required API / backend changes (owner / Muse 1)

1. `device_revoke`/`device_rename` exact-key schema unpublished
   (client fails honestly; `logout_all` is the contracted path).
2. `push_register`/`push_unregister` payload schema unpublished;
   token vault + provider + CP02 gates before delivery.
3. Schedule op payload schema + server cap/horizon unpublished.
4. Object-store/byte endpoint for attachments (reserve/complete/
   grant metadata exist; bytes have nowhere to go).
5. Delivered signal in RPC contract (send-accepted exists;
   `delivered` is modelled, never produced).
6. Room aliases in connected summaries (Direct/Group labels).
7. Server block list, data export, account-deletion operations.
8. Community/location/report payload schemas; group call roster
   events; `packages/network_dart` `completeAttachment` must send
   the MB16 digest (out of this Muse's scope).
9. Real IdP configuration; reviewed MLS library integration +
   interop vectors; WebRTC/TURN provider decisions.

### Known bugs / limitations

- No live-backend, IdP, MLS, object-store, push or TURN run has
  ever been executed from this client; transports in tests are
  scripted synthetic RPC.
- Local persistence is app-private but **not encrypted at rest**
  until CP02/reviewed MLS; app lock (off by default) does not
  encrypt. Native Keystore/biometric/PiP/notification channels
  absent without Android shell; platform implementations fail
  honestly, never fake success.
- Deeper-screen strings still English (chrome localised EN/BN);
  performance numbers are headless only, not device FPS.
- One timing-flake failure seen once in MA31 full run
  (`network_ui` presence; passes alone and on re-run).

### Security limitations

Preview sign-in is not verified identity; synthetic envelope is
base64, not encryption; no E2EE indicator on synthetic paths;
private messaging gated until reviewed cross-device encryption +
membership + revocation tests pass. Diagnostics export contains
codes/counts only (seeded-secret redaction tested). No plaintext
secrets in ordinary storage (guard-tested); refresh token only
via Keystore-wrapped vault boundary. Compromised-device and
recovery limits documented in `MA15_SECURITY_STORAGE.md`.

### Genuinely working vs prototype

| Genuinely working (locally verified) | Prototype / gated / labelled |
|---|---|
| Inbox/thread UI, lifecycle states, offline outbox + recovery, drafts, search, pagination | Verified identity, passkeys, recovery |
| Contract-shaped RPC client, fail-closed environments, connection states | MLS encryption (adapter + fake only) |
| Sessions/devices/logout-all wiring, auth state machine | Media/voice bytes, call media, push delivery |
| Settings/privacy honesty, blocked list (local), diagnostics redaction | Server block/export/delete, communities server side |
| Bangla chrome, accessibility semantics/contrast, lifecycle restore | App lock biometric, Keystore native side, PiP |
| Meetup waitlist/host/location-privacy logic, scheduled honesty | APK/Play release, phone acceptance |

### Two-physical-phone acceptance checklist — PENDING OWNER VERIFICATION

Record phone model, Android version, APK SHA-256 per run.
Fictional accounts/data only. Deny each permission once first.

- [ ] Install CI APK; SHA-256 matches; Adda branding; themes.
- [ ] Sign-in: preview labelled; verified path honest if IdP set;
      second-device approval; sessions list; logout-all revokes.
- [ ] Messaging both phones: send/reply/edit/delete/forward,
      unread private, group add/remove, lifecycle labels truthful.
- [ ] Offline: airplane-mode queue, reconnect exactly-once,
      kill app mid-queue, restart restores draft/outbox/nav.
- [ ] Media/voice: picker, progress/cancel/retry, viewer,
      unsafe-file block, voice record/playback (when native).
- [ ] Calls: incoming/outgoing, camera off until consent, mute/
      speaker/flip, reconnect, poor-network fallback (media test
      required before any real-call claim).
- [ ] Notifications: lock-screen content-free default, quiet
      hours, mute, deep link never bypasses app lock/auth.
- [ ] App lock/biometric + Keystore invalidation, backup restore.
- [ ] TalkBack full pass, large text 2×, Bangla rendering,
      contrast in sunlight, touch targets.
- [ ] Process death/rotation/low-memory, permission revocation
      in Settings while backgrounded, battery/metered behaviour.
- [ ] Meetup RSVP/waitlist/reminder, scheduled message timing,
      diagnostics export contains no message text/token.

### Next tasks (ChatGPT review first)

1. Review MA12–MA32 sections + reviewer-check-first items;
   approve MA23–MA32 batch push, then integration decision.
2. Owner/Muse 1: publish missing schemas above; configure IdP;
   object store; push provider; TURN; MLS library spike.
3. Android shell + CI APK on this branch; then run the phone
   checklist on two physical devices (five accounts for Alpha).
4. Only after reviewed encryption + identity + media gates:
   enable gated features one by one with cross-device tests.

- Tests actually run (MA32): format touched test file; analyze;
  new `test/ma32_handover_test.dart` 3 guard tests (pending
  markers, no-APK/gates-blocked, working-vs-prototype + API
  gaps present); full suite **561 passed / 37 skipped / 0 failed**.
- Reviewer check first: this handover vs per-milestone sections
  (status labels, pushed vs local SHAs), then
  `lib/core/release.dart` gates and `MA31_RELEASE_PREP.md`.

## A-UI-01 — Meetup backend wiring (MB18)

- Base: `muse/adda-android-next` content (MA12–MA32, pushed
  head `a46bc831`); cooperative branch `muse/adda-android-coop`.
  Verify against the branch head that contains this section.
- Contract: `docs/ADDA_API_CONTRACT.md` on
  `muse/adda-backend-next` (fetched 2026-12-25): `meetup_create`
  `{room, startsAt, title?, location?}` group rooms only,
  `meetup_list` `{room}`, `meetup_rsvp` `{id, going}`,
  `meetup_cancel` `{id}` creator/owner; cancelled meetups
  reject RSVPs; location never to non-members.
- Implemented (apps/mobile only): `lib/m04/meetup_backend.dart`
  — `BackendMeetupRepository` over the MA13 `AddaRpcGateway`
  with exact payloads, client validation mirroring contract
  limits (future start ≤1 year, title ≤120, location ≤200),
  strict fail-closed parsing, location-privacy projection
  (non-member never sees location even if a payload carries
  it; MA23 `visiblePlace` precision applies when the host
  chose it), `MeetupBackendController` that mutates local
  state only after server acceptance (failed RPC changes
  nothing and surfaces an error), and `BackendMeetupPanel`
  wired into the meetup detail screen via an optional
  `SpacesController.meetupBackend` injection.
- Feature flag: `MeetupBackendFlags.backendMeetups` defaults
  **off** (unreviewed). Default UI remains the local synthetic
  meetup flow, labelled synthetic; no live-backend claim.
- Contract gaps for Muse 1 (response shapes are not published
  in the contract; parsing accepts a bare array or
  `{meetups:[...]}` for list and a full object or `{id}` for
  create, and reads `id/startsAt/title/location/creator|
  creatorId/cancelled/goingCount/myRsvp|going`):
  1. Exact response object for each op (field names/types).
  2. Whether `meetup_list` includes cancelled/past meetups.
  3. RSVP count fields (going only, or going/not-going) and
     caller-RSVP field name.
  4. Whether create returns the full meetup or only an id.
  5. Error code when RSVPing a cancelled meetup / cancelling
     as non-creator (assumed `unavailable`/`invalid_request`).
- Mocked/blocked: fake transport in tests only; no live
  backend, APK, or two-phone verification for this checkpoint.
- Reviewer check first: payload exactness + failure honesty
  in `test/a_ui_01_meetups_test.dart`, then the contract gaps
  above against Muse 1's MB18 implementation.
- Tests actually run (A-UI-01): `dart format` on touched
  files; `flutter analyze` clean (full app); new
  `test/a_ui_01_meetups_test.dart` 17/17; full `flutter test`
  **578 passed / 37 skipped / 0 failed** (baseline 561/37
  re-verified inside the same run: 561 pre-existing + 17 new).

## A-UI-02 — History backward pagination (MB14)

- Base: cooperative branch `muse/adda-android-coop` after
  A-UI-01. Verify against the branch head that contains this
  section.
- Contract: `docs/ADDA_API_CONTRACT.md` on
  `muse/adda-backend-next` (fetched 2026-12-25): `history`
  `{room, before? (seq, exclusive), limit? (1–100, default
  50)}`, active members only, join floor enforced, hidden
  pre-join targets redacted as in `sync`; result `{rev,
  floor, events (newest first), nextBefore, more}`. Delivery
  semantics: send-accepted is not delivered; idempotent on
  `(sender, clientId)`; ordering by per-room `seq`.
- Implemented (apps/mobile only):
  `lib/m04/history_backend.dart` — `BackendHistoryRepository`
  over the MA13 `AddaRpcGateway` (exact payload, limit
  clamped 1–100, `history` added to idempotent ops) with
  strict fail-closed parsing of `rev`/`floor`/`events`/
  `nextBefore`/`more` (wrong-room, pre-join seq ≤ floor,
  seq ≥ exclusive `before`, non-descending/duplicate seq,
  `more` without a progressing cursor all rejected; redacted
  `hidden` events accepted as in sync). Wired into
  `MultiRoomController.loadOlderMessages`: cursor walks
  `nextBefore` (initially oldest loaded seq), stops at join
  floor / `more=false`, ingests oldest-first through the
  existing sync-event path with dedupe by id, seq and
  (sender, clientId), pending/outbox never dropped, failed
  fetch changes nothing (no window widening, no cursor move)
  and surfaces an honest error/retry label in the thread UI
  (`a-ui-02-status`). A join floor that moves mid-walk stops
  paging as `roster_changed` instead of crossing it.
- Feature flag: `HistoryBackendFlags.backendHistory`
  defaults **off** (unreviewed). Flag off keeps the existing
  local-window older loading over already-synced events
  (MA18 behaviour, incl. `sync` widening), labelled
  "backend history paging is off in this build"; no live
  claim either way.
- Contract gaps for Muse 1:
  1. Are `history` event objects identical in shape to
     `sync`/`sync_all` events? Assumed yes; existing sync
     ingestion is reused. Confirm field set (id/room/seq/
     kind/sender/envelope/clientId/reply/target).
  2. `rev` semantics for history: roster revision at fetch
     time? Must paging abort if it changes mid-walk?
     (Currently: parsed strictly, not acted on; a moved
     join floor aborts as `roster_changed`.)
  3. Does `nextBefore` equal the oldest returned seq, or
     may it skip redacted seqs? Is it null exactly when
     `more` is false? (Currently: any progressing cursor
     accepted; walk stops on `more=false`, null cursor, or
     cursor ≤ floor+1.)
  4. History-specific error codes: `before` beyond head /
     at-or-below floor / non-member (assumed shared
     `invalid_request`/`unavailable`).
  5. Are edit/delete/heart events included in history, or
     only messages? (Currently ingested like sync events.)
- Mocked/blocked: fake transport in tests only; no live
  backend, APK, or two-phone verification for this
  checkpoint.
- Reviewer check first: cursor/floor/failure-honesty tests
  in `test/a_ui_02_history_test.dart`, then the contract
  gaps above against Muse 1's MB14 implementation.
- Tests actually run (A-UI-02): `dart format` on touched
  files; `flutter analyze` clean (full app); new
  `test/a_ui_02_history_test.dart` 11/11; full `flutter test`
  **589 passed / 37 skipped / 0 failed** (baseline 578/37
  from A-UI-01 + 11 new, re-verified in the same run).

## MA34 — Meetup backend wiring (MB18) + REV-01 adaptation

- Local commits on `muse/adda-android-ma34-36-local` (from
  MA32 `51cd58f`): meetup wiring cherry-pick + REV-01
  adaptation. Parent rebases onto integration-next and pushes;
  this agent did not push (GitHub 429 hard stop). Status lines
  below are true once that push lands.
- REV-01: `meetup_list` treated as upcoming/non-cancelled
  only — repository `list()` and controller `refresh()` filter
  `!cancelled && startsAt > now` defensively; a cancelled
  meetup leaves the local list after server-accepted cancel
  (does not stay marked cancelled); RSVP payload exactly
  `{id, going}`; cancel counts are not assumed joined into the
  list. Strict ISO `startsAt`: `T` separator and explicit
  timezone (`Z`/offset) required — date-only, space-separated
  and timezone-less values rejected, invalid month/day
  rejected. Draft title/location kept on failed create,
  cleared only after server acceptance. Failures (incl.
  `unavailable`) surface honestly, state unchanged.
- Flag `backendMeetups` default off, production-forced-off
  (MA36 resolver). Fake transport in tests only.

## MA35 — History backward pagination (MB14) + REV-02

- Local commits: history cherry-pick + tombstone test.
  Dedupe by seq/id/(sender,clientId), stop on `more=false` /
  null cursor / join floor, pre-join (seq ≤ floor) rejected,
  tombstoned message never resurrected by an older page
  (projects deleted), `hidden` redaction accepted and rendered
  as a redacted placeholder only (MA36), never content.
- REV-02 `cursor_ahead`: paging stops entirely, honest error
  surfaced, same cursor never auto-retried (MA36).
- Flag `backendHistory` default off, production-forced-off.

## MA36 — Contract-shape audit/fixes + REV-02

### Audit table (wired / unwired / blocked)

| Area | Verdict |
|---|---|
| device_rename `{id,label}` / device_revoke `{id}` | Adapter wired + strict validation (label trimmed 1–64 code points, no C0/DEL/C1 controls; rename response exactly `{id,label}`; revoke response `{id,revokedAt}`); panel Rename/Revoke wired + refresh after. Aligned with MA33 worker adapter (worker wins on merge; C1 range is the only addition). No acting-account field. |
| call_signal_poll cursor | Fixed: cursor advances through last returned signal; >50 in one poll caps processing at 50, cursor stops there, remainder re-polled. |
| attachment_grant_redeem | Adapter fixed: separate `RedeemedAttachment {id,room,sizeBytes,kind,blobRef,sha256?}`, no `status`/`isReady` requirement. UI unwired (no download UI consumes it yet). Digest required before reserve (no orphan reservation). Quota errors surfaced honestly (code matched defensively on `*quota*`; exact code is a contract question). |
| Prototype flags | Central `PrototypeFlagResolver` keyed off `EnvironmentConfig`: lab/staging opt-in default off, production forced off regardless of constructor. Applied to meetup, history, MLS (`a05`), deviceApprovalLab (default changed true→off). Flag ids `b05`/`b07`/`a07` NOT FOUND in this tree — if added they must resolve through the same gate. |
| MLS-suspended send/edit | No suspended error code exists in this tree's contract surface, so none was invented: raw failure code surfaces in the notice (`lastWriteErrorCode`), composer text/editing state and outbox entry kept, auto-retry bounded (existing outbox max attempts) then manual. `MlsCoordinator.assertSendAllowed` is NOT wired into send/edit: no MLS coordinator is available in that path (send path is the non-MLS connected controller; wiring it would be fake integration). Contract question below. |
| Schedule horizon | 365→366 days (validator, network_ui picker, meetup pickers); 366 allowed, 367 rejected. Schedule is lab-wired (Network Lab `scheduleMessage`); main-app scheduling remains local/prototype. |
| push_register / push_unregister | BLOCKED-ON-CONTRACT: schema unpublished, no provider; content-free notification boundary matches (no content in push payload by design here); no registration faked. |
| REV-02 welcome dedupe | Done: duplicate welcomes (room, epoch, blob) processed exactly once, in-batch and across claims. |
| REV-02 MLS removal UI | Done (flag-off/lab): `MlsMemberRemovalPanel` + removal state (`removedDevicesByRoom`, notice) recorded only after server-accepted commit; off state is an honest disabled label. Panel not yet mounted in a production screen (MLS off). |
| REV-02 refresh 429 backoff | Done: gateway retries `rate_limited` with 5s→10s→… (cap 30s) backoff instead of 250ms. |
| REV-02 quota errors | Surfaced honestly in media sessions (see above). |
| REV-02 redeem blobRef | Included in redeem result type (above). |

### Keystore proof-of-possession interface proposal (for Muse 1)

Existing client seam: `DeviceProofProvider`
(`lib/m04/account.dart`): `publicKeySpki()` (P-256, DER SPKI
base64url), `signChallenge(challengeUtf8)` (ECDSA SHA-256,
DER signature base64url), `isHardwareBacked`; platform-channel
implementation `adda/device_proof`, fake for tests labelled
not-Keystore. Proposal — exact contract asks:

1. Registration binding op: name + exact request/response.
   Proposed `device_key_register {publicKeySpki, label?}` →
   `{id, keyThumbprint}` where thumbprint = base64url
   SHA-256 of SPKI (confirm algorithm/encoding; devices list
   already carries nullable `keyThumbprint`). Is registration
   allowed before/without a session, and how is it bound to
   the acting account (token only)?
2. Challenge op: proposed `device_proof_challenge {id}` →
   `{challenge, expiresAt}` — challenge format (opaque string
   signed as exact UTF-8? structured with domain separator,
   e.g. `adda-device-proof:v1:<id>:<nonce>:<expiresAt>`?),
   nonce length, expiry, single-use semantics.
3. Verify op: proposed `device_proof_verify {id, challenge,
   signature}` → `{verified, verifiedAt}` — or is proof
   attached to other ops instead of a standalone verify?
4. Where proof is required: session refresh? sensitive ops
   (device_revoke, logout_all, MLS key-package register)?
   Every RPC (header vs data field)? Step-up only?
5. Error codes: unknown device, expired/reused challenge,
   bad signature, key mismatch/rotated, hardware-attestation
   required/rejected. Rate limits for challenge issuance.
6. Key rotation/revocation: re-register replaces thumbprint?
   What happens to sessions bound to the old key?
7. Attestation: is Android Keystore attestation certificate
   chain required, optional, or out of scope for v1?

No PoP op is implemented client-side beyond the existing
provider seam; nothing claims hardware-backed proof today.

### Contract questions for Muse 1 (MA34–MA36)

1. Meetup response shapes (see A-UI-01 gaps); does
   `meetup_list` ever include cancelled/past (client filters
   either way)? RSVP count fields / caller-RSVP field name.
2. History event shape vs sync; `rev` semantics mid-walk;
   `nextBefore` exactness; edit/delete/heart inclusion;
   should `hidden` render as a placeholder (current) or be
   invisible? `cursor_ahead` recovery: full resync expected?
3. MLS-suspended send/edit error code (none in tree): exact
   code, retryable or permanent, and does it apply to
   `send`/`edit` on non-MLS rooms?
4. Attachment quota error code (exact string) and whether
   redeem `sha256` is always present; byte-fetch endpoint
   for `blobRef` (still none client-side).
5. push_register/unregister schema + content-free payload
   confirmation (blocked-on-contract above).
6. Flag ids `b05`/`b07`/`a07`: what features, and should the
   client mirror them through the prototype resolver?
7. Keystore PoP asks 1–7 above.
8. REV-02 base `b6c034a4` apps/mobile delta vs `f8a65b8b` is
   UNVERIFIED by this agent (no GitHub access); parent
   verifies overlap before push.

### Mocked / blocked

Fake transports in tests only; no live backend, APK, CI or
two-phone verification. Flags off. MA33 CI/APK blocker is
with Muse 1 (workflow patch 403).

## MA37 — Exact-shape parsers, push adapter, MLS-suspended UX

Base: `muse/adda-android-ci-fix` @ `275cd660` (MA34–MA36
accepted by Muse 1). Contract: `docs/ADDA_API_CONTRACT.md`
on integration-next `b6c034a4`, read live via GitHub
connector. Flags off; `apps/mobile` only. Flags `b05`/`b07`/
`a07` are backend flags (staging off, production forced
off) — no client flags invented with those IDs; corresponding
client features keep preview/synthetic labelling. No
notification-prefs op exists; prefs stay local, labelled.
No production Keystore ops implemented (proposal in review).

1. **Meetup exact shapes** (`lib/m04/meetup_backend.dart`):
   object exact `{id, room, title, location, startsAt,
   createdBy, cancelledAt, going, myRsvp}`; extra/missing/
   wrong-type/wrong-room/untrimmed fields fail closed.
   Create requires `going:0, myRsvp:null, cancelledAt:null`
   (no id-only form). List is bare array only, max 100,
   upcoming non-cancelled, `startsAt` ascending — violations
   rejected, not filtered. RSVP result ONLY `{id, going}`
   (validated against request; counts refetched via list).
   Cancel result validated `cancelledAt` set with counts not
   joined (`going:0, myRsvp:null`); counts never displayed
   from cancel response.
2. **History exact shapes** (`lib/m04/history_backend.dart`):
   result exact `{rev, floor, events, nextBefore, more}`,
   `nextBefore` null exactly when `more` is false and equal
   to oldest returned seq when paging; full event exact
   `{id, room, seq, sender, deviceId, clientId, rev,
   envelope, reply, kind, target, at}`; hidden exact
   `{room, seq, rev, kind:"hidden"}` only (any leaked field
   rejected). Int types strict (no doubles), page size
   bounded by requested limit. `cursor_ahead` handling
   unchanged: paging stops, no retry loop.
3. **Push adapter** (`lib/m04/push_backend.dart`, new):
   `push_register {provider:"fcm"|"apns"|"webpush", token}`
   token 16–512, result exact `{provider, registered:true}`;
   `push_unregister {provider}` result exact
   `{provider, registered:false}`. Client flag default off,
   production forced off via prototype resolver. Synthetic
   tokens never sent to backend. Registration state is
   `registeredBackendNoDispatch` with explicit no-dispatch
   copy — no provider/delivery claim, content-free only.
   Account switch unregisters previous provider first;
   `AuthSessionController.onBeforeLogoutAll` hook unregisters
   best-effort before `logout_all` (server deletes
   registrations regardless; hook failure never blocks).
4. **MLS-suspended UX** (`lib/m04/connected.dart`,
   `connected_conversation.dart`): send/edit `unavailable`
   marks the room sending-paused; banner + notice copy
   "Sending paused — your message is kept and will retry. It
   has not been delivered." Draft and outbox entry are kept,
   bounded retry applies (`unavailable` is not permanent),
   no delivered state is shown, success clears paused. No
   error code invented beyond contract `unavailable`.

Tests: `test/ma37_push_mls_test.dart` (7 new) plus exact-shape
updates to A-UI-01/A-UI-02 fixtures and assertions. Actual
counts are recorded in the MA37 checkpoint report to Muse 1
(re-run on the exact pushed tree). Fake transport only; no
live backend, APK, CI or two-phone claim.

## MA38 — REV-03 rebase + core-gate client adaptation

Base: `muse/adda-integration-next` @ `821beab2` (REV-03).
Verified live: integration-next `821beab2`, ci-fix
`efac5f2e` (MA37 accepted), backend-next `74e3fa03`.
REV-03 `apps/mobile` tree is byte-identical to `b6c034a4`
(128 files, blob-SHA compared via GitHub connector), and
the local rehearsal tree matched `efac5f2e` exactly
(0 mismatches), so MA33–MA37 needed no content rebase —
only REV-03 client adaptation. Contract read live:
`docs/ADDA_API_CONTRACT.md` @ `821beab2`.

1. **Flag mirror** (`lib/core/feature_flags.dart`, new):
   full b01/b03/b05/b06/b07/a07/a05/core mirror. Opt-in
   default off in lab/staging, production forced off,
   `a05` lab only, staging `core` requires synthetic ack.
   No semantics beyond contract.
2. **X1 core gate** (`CoreGate` + `connected.dart`):
   content ops classified exactly per contract; account
   ops never gated; unknown ops fail closed. While core
   is gated, `unavailable` from inbox/sync/send preserves
   rooms, drafts and outbox (never forgotten as access
   loss), sets `coreGateUnavailable`, and the conversation
   shows the preview label (`ma38-core-gate`): core
   messaging preview/synthetic, not E2EE, account
   settings still work.
3. **Review defects verified with tests**: meetup exact
   view incl. null `myRsvp` (going = count); MLS welcome
   claim is a bare array `[{id,room,epoch,welcome}]`
   deduped by welcome `id` (was `{welcomes:[...]}` +
   room/epoch/blob — fixed, fixtures updated);
   `keyThumbprint` is RFC 7638 JWK thumbprint, server
   value only grouped for display, never SPKI-derived.
   Hidden history renders as a divider. Registration
   closed-by-default copy. Strict flag-spec parser
   (unknown/malformed throws). Unknown ops fail closed.
4. **REV-03 details**: `last_device` (409) mapped +
   explained in devices UI (second device/recovery, no
   retry loop); attachment reserve now requires `sha256`
   locally (C3) and redeem requires `sha256` present.

## MA39 — Synthetic two-phone runbook (prep only)

`TWO_PHONE_RUNBOOK.md` + `lib/core/two_phone_runbook.dart`:
checklist (install/digest, account ops, core gate,
gated features, comfort), redacted diagnostics guidance,
results template (pass/fail/blocked, gate names) copied
from in-app Diagnostics. Prep only — NOT acceptance;
synthetic data only; template redacts tokens/content/PII.

## MA40 — Comfort UX pass

Audit (360x720, large text, reduced motion, semantics,
Bangla, two-tap, friendship-first) + fixes: single
button announcement per inbox row incl. preview/time
(visual subtree excluded); reduced-motion honoured by
unread badge + onboarding dots; settings switch reports
effective system state; "Text size" label; compounded
text scale capped at 2.5; nav bar height grows with
scale; onboarding page scrollable; Bangla search/composer
keys wired; `flutter_localizations` delegates added
(bn locale previously broke AppBar/RefreshIndicator).
Friendship-first verified: no dating/couple defaults,
no public scores. Widget tests at 360x720 Bangla large
text + semantics + settings (`test/ma40_comfort_test.dart`).

Tests MA38–MA40: actual counts recorded in the checkpoint
report to Muse 1 (format + analyze + full flutter test
re-run on the exact pushed tree). Fake transport only;
no live backend, APK, CI or two-phone claim. Flags off.
CI/APK/Keystore contract remain Muse 1's. Overall stays
78/100 until CI green + APK + integration.

## MA41 — Adversarial self-review (auth, purge, logging, parsers)

Scope audited: `lib/core/auth_session.dart`,
`lib/m04/connected.dart`, account-switch/logout purge,
secret-logging grep over `lib/`, and meetup / history /
push / flags / MLS-welcome parsers. Regression tests:
`test/ma41_adversarial_test.dart` (23 tests). Flags stay
off; no fake claims added. Findings by severity:

### High

1. **MLS welcome claim partial state + lost welcomes**
   (`lib/core/mls.dart` `claimWelcomes`). A malformed tail
   entry threw after earlier welcomes had already joined
   groups; an id was marked seen *before* `processWelcome`,
   so a processing failure made that welcome unclaimable
   forever; negative epoch, empty room/welcome and
   unbounded batch size were accepted. Fix: validate the
   whole batch first (exact shape, epoch ≥ 0, bounded
   control-free id/room, bounded welcome, ≤100 entries),
   mark seen only after successful processing.
2. **Inbox page partial mutation** (`lib/m04/connected.dart`
   `loadInbox`). A malformed entry mid-page threw a cast
   error after refresh had already forgotten rooms.
   Fix: validate the whole page before mutating anything;
   oversized page (>500), duplicate room ids and malformed
   `nextCursor` fail closed as `bad_response`, prior
   rooms/drafts untouched.

### Medium

3. **Diagnostics never cleared on switch/logout/revoke**
   (`lib/m04/connected.dart`, `lib/core/auth_session.dart`).
   The diagnostics contract requires clearing; no caller
   did, so a previous account's error codes/correlation
   ids leaked into the next account's export. Fix: clear
   in `switchAccount`/`logoutLocal`/`handleRevoked` and
   on auth sign-out/preview; also reset
   `coreGateUnavailable`/`lastWriteErrorCode`.
4. **Auth restore retained credentials** when
   `sessions_list` had no current session (phase
   `authRequired`, token + sensitive state kept), and a
   previous account's device list survived into a new
   restore. Fix: purge exactly like the revoked path;
   drop devices before the first await.
5. **Sign-out could be aborted by failures**
   (`lib/core/auth_session.dart`). `logoutAll` server
   failure left verified phase, credentials and sensitive
   state on this device; a throwing `credentials.clear()`
   skipped the sensitive-state callback and notify;
   non-API transport errors skipped local sign-out.
   Fix: local purge always completes (error still
   rethrown/surfaced honestly for `logoutAll`; panel copy
   now says other devices are unconfirmed).
6. **Meetup controller stale refresh** (`lib/m04/meetup_backend.dart`).
   No generation guard: a slow refresh for room A could
   overwrite room B's list (member-only locations) and
   late completions notified after dispose. Fix:
   generation + disposed guards on refresh/create/rsvp/
   cancel local mutations.
7. **DateTime normalization accepted invalid dates**
   (meetup `startsAt`, history `at`, session/device
   timestamps, inbox `muteUntil`/`lastMessage.at`).
   `DateTime.tryParse` normalizes `2026-13-40T25:61:61+99:99`
   into a different valid date, moving expiry/meetup
   boundaries. Fix: shared `parseStrictIso8601`
   (`lib/core/network.dart`) validating every component
   and UTC offset range; malformed device timestamps now
   fail closed instead of silently becoming null.
8. **Diagnostics redaction gaps** (`lib/core/diagnostics.dart`).
   JSON-quoted short secrets (`"password": "hunter2"`,
   `"accessToken": "…"`) passed `redactText`; phone
   numbers were not redacted; snapshot `appVersion` and
   count keys were unsanitized free-text channels into
   the export. Fix: quoted/camelCase assignment pattern,
   phone pattern, allowlisted version/count keys.
9. **Parser bounds/control characters** (meetup, history,
   push, sessions/devices, room summaries). Unbounded or
   control-char ids/titles/locations/envelopes, duplicate
   meetup/history ids, unknown history event kinds,
   whitespace/control push tokens, and `logout_all`
   `ended` as negative/double/huge were accepted or
   coerced. Fix: bounded control-free strings, duplicate
   rejection, history kind allowlist
   (message/edit/delete/heart/unheart), push-token
   charset check, `ended` exact bounded int, session/
   device list caps. Sync payload wrong types
   (`rev: "one"`, `seq: "two"`) crashed on casts; now
   per-room `bad_response` with no cursor movement, and
   event/receipt lists are bounded.
10. **Server error-code echo** (`lib/core/network.dart`).
    Arbitrary server "codes" reached UI/diagnostics
    verbatim. Fix: only machine-shaped codes
    (`^[a-z][a-z0-9_]{0,63}$`) pass; others collapse to
    `bad_response`. Flag-spec and `ADDA_ENV` parse errors
    no longer echo input; flag spec is length-bounded.

### Low / info / accepted risk

11. **Account switch retains the previous account's
    isolated in-memory + durable namespace** (rooms,
    drafts, outbox) so switching back restores it. This
    is designed, tested multi-account isolation, not a
    purge: nothing is exposed under the new account and
    generation guards stop stale RPC/outbox submission.
    Logout/revocation do purge (in-memory, DraftVault,
    durable namespace, diagnostics). Accepted; if the
    product decision changes to purge-on-switch, it is a
    behaviour change for Muse 1/rokib to approve.
12. **Secret-logging grep clean**: no `print`/`debugPrint`/
    `log(` calls anywhere in `lib/`; diagnostics API takes
    no free text; crash reporter records type only; push
    token display is masked. No fix needed beyond item 8.
13. **Flag-spec duplicate entries keep last-wins**
    (designed and covered by existing MA38 tests; local
    config, not wire data). Accepted.
14. **Inbox page cap is a 500-room DoS bound, not the
    contract limit** — existing UI tests load 120-room
    pages despite a requested limit ≤ 50. Whether the
    server may exceed the requested limit is a contract
    question for Muse 1 (see below).

### Questions for Muse 1 (backend owner)

- May `inbox` return more rooms than the requested
  `limit` (≤50)? Client now bounds at 500 and fails
  closed above that.
- History event kinds: is the allowlist
  message/edit/delete/heart/unheart (+ hidden) complete,
  or are system/member kinds planned? Unknown kinds now
  fail closed.
- Bounds chosen client-side pending contract values:
  welcome batch ≤100, welcome blob ≤256 KiB, envelope
  ≤64 KiB, sessions/devices ≤100, ids ≤128 chars,
  members/receipts ≤4096. Confirm or adjust.
- `logout_all` failure semantics: client now purges this
  device and surfaces that other devices are unconfirmed.
  Confirm that matches the intended contract.

## MA42 — Offline resilience (outbox / sync / drafts)

Audit first: MA19/MA04/MA18 already provided most of this —
exponential backoff (2s→60s cap) with jitter, max 5 automatic
attempts, permanent vs transient failure split, rate-limit
floor, stable clientId across retries/restarts, duplicate
clientId suppression, sync gap refusal + `sync` gap-fill,
cursor_ahead reset, per-room flush ordering, draft + outbox
persistence in the versioned per-account store, honest
queued/failed labels (accepted ≠ delivered). Extended, not
duplicated. Gaps closed:

- **Deterministic jitter**: retry jitter used a fresh
  `Random()` per failure; now an injectable `jitterSource`
  on `MultiRoomController` (clock was already injectable),
  so retry times are exact in tests.
- **Send timeout**: a hung transport left an entry in flight
  forever. Write ops are now bounded by injectable
  `sendTimeout` (30s default, backstop behind the MA13
  gateway timeout); on timeout the entry stays queued with
  code `timeout`, same clientId, never sent/delivered. A
  late ack is observed but ignored; retry/sync echo dedupes.
- **Sync merge stall**: a seq pre-ingested ahead of the
  cursor (history fetch / ack / restored events) under a
  different id stalled the room on a false `sync_gap`. Merge
  now advances over it and the server copy replaces any
  stale local copy; duplicate own-echoes clear pending;
  gap-fill advances over already-applied seqs (wrong-room
  events never advance the cursor).
- **Restart dedupe**: an outbox entry already confirmed in
  restored events (crash between ack and snapshot) is
  dropped on restore instead of being resent.
- **Bounded restore**: persisted `attempts` is clamped to
  `[0, maxAttempts]`; an exhausted entry restores as failed
  (manual retry only). `backoffFor` bounds its shift input
  so corrupt counts cannot overflow into a small delay.
- **Draft bound**: the controller's persisted draft map now
  shares `DraftStore.defaultMaxEntries` (200) with
  least-recently-written eviction, on write and on restore.

Tests: `test/ma42_offline_test.dart` (16) — backoff/jitter
exactness and caps, corrupt-attempt restore, flaky fail-twice-
then-succeed with exact retry times, injected jitter, send
timeout + late ack + deduped retry, partial/malformed acks
(missing event, wrong clientId, missing seq, wrong room)
never confirming, sync-echo confirmation, out-of-order +
duplicate merge, gap-fill with duplicates, pre-ingested seq
merge, draft + failed-entry restart, confirmed-entry restart
drop, serialize/restore round-trip, auto-retry exhaustion
with manual retry, draft bound. Fake transport only.
`dart format` clean on touched files, `flutter analyze` no
issues, full suite 642 passed / 37 skipped (626 base + 16
new; one earlier full run had a single failure that did not
reproduce on re-run).

Honest limits: no live backend, device, or real-network
verification; timeout/ack semantics assume the contract's
`(sender, clientId)` server dedupe (Muse 1 to confirm it
holds for a resend after a client-side timeout where the
server may already have accepted). Draft text length remains
unbounded by design (never silently truncated); only draft
count is capped. Flags off; no delivered state is produced
without a server acceptance signal.

## MA43 — Release readiness audit (no claim)

Docs-only audit extending MA31 (`MA31_RELEASE_PREP.md`,
`lib/core/release.dart`, `ma31_release_test`): new
`RELEASE_READINESS_MA43.md` + `PRIVACY_DRAFT.md`. No code
changed, so `flutter analyze` / `ma31_release_test` were not
re-run for MA43; the audited copy (handed over as
`muse/adda-android-ci-fix` @ `52214c05`, SHA unverified from
inside the copy — no `.git`/workflows/path deps) cannot
resolve `../../packages/*` for a local run. No signed
production APK or Play claim; no gate flipped.

Verified in-tree: version `0.1.0+1` in pubspec equals
`addaAppVersion` — keep, bump versionCode monotonically at
first distributed build (unverified whether a `+1` APK was
already sideloaded). No committed `android/`, manifest or
`build.gradle*`; shell is generated by `tool/prepare*.sh`
(label/icon/`allowBackup="false"`; debug-only `INTERNET` +
localhost/127.0.0.1 cleartext in alpha/network-lab variants).
All 7 `permissionAudit` entries remain `inManifestToday:
false`; flagged `READ_MEDIA_IMAGES` as excess (system photo
picker preferred) and `SCHEDULE_EXACT_ALARM` as
Play-policy-sensitive. No keystore/`.jks`/`.p12`/`.pem`/
`.key`/`key.properties`/APK/AAB and no `signingConfigs` or
store passwords in the tree (git history not auditable from
this copy); release signing still not authorized,
`releaseBuildAllowed: false`. `.gitignore` gap noted:
keystore patterns not yet ignored. Privacy draft states
synthetic/lab-only data, content-free push design with no
provider dispatch, no E2EE claim while `core` is gated and
MLS `a05` is off/lab-only, no server account-deletion op
(UI deletes nothing), `logout_all` session/push-registration
effects per contract (backend unverified here), contact and
retention as owner placeholders.

Exact blockers: CI green + APK artifact (unverified here);
owner-authorized release signing with owner-held key + Play
App Signing decision; final applicationId/label confirmation;
owner two-phone acceptance; verified IdP; reviewed MLS/E2EE;
push provider dispatch; call media/TURN; media bytes/object
store; server account deletion + export; published privacy
policy + data-safety form; native `android/` shell + 15
`adda/*` channels/Keystore; Play listing/rating/target SDK.
Questions for Muse 1 (CI evidence on `52214c05`, prior `+1`
distribution, backend push/retention/deletion facts) and for
the owner (signing-key custody — owner-only, applicationId,
privacy contact/review, acceptance scheduling) are listed in
`RELEASE_READINESS_MA43.md` §7.

## MA44 — Emulator classification + parser-bound alignment

Base: `muse/adda-android-ci-fix` @ `8ba0dd92` (MA41–MA43
accepted by Muse 1, 665/37/0). Contract bounds checked live
in `docs/ADDA_API_CONTRACT.md` + `docs/ADDA_MULTIROOM_API.md`
on integration-next/backend-next. REV-04 shapes NOT coded
(Muse 1: backend-next @ `0a07fba3`, not yet).

Emulator: CI runs `tests/alpha-avd.sh` (outside
`apps/mobile`, not in this tree) → node uiautomator scripts
against alpha/networklab APKs, not flutter integration_test.
Classification: workflow/harness, not Android-side. No
APK artifact was visible at codex `b6af4c5e` while
build/source/verify/dart passed. Android-side verified:
prepare scripts now assert postconditions (labels, ids,
allowBackup, icon, localhost vs 127.0.0.1 debug config) and
are idempotent, stale shell fails explicitly; alpha pairing
labels and network-lab `Mark read` present; `Ready for the
lake?` is a server-seed string, absent from lib. Exact fix
needed from Muse 1 (outside scope): ensure emulator job
receives/builds alpha+networklab APKs, AVD/KVM, network
mode server readiness before adb reverse 4197 + run-as
token + launch, capture uiautomator/logcat on failure.
No emulator/APK run possible here; no APK claim.

Parser bounds aligned to published contract: inbox limit
1–50 cursor, page longer than requested limit is a
violation (`bad_response`) with prior rooms/draft/cursor
kept; history kinds message/edit/delete/heart/unheart/
hidden only (already) + parsePage limit 1–100 guard;
sync/sync_all kind allowlist + requested-limit page bounds
fail-closed keeping prior cursor; call poll raw >50
rejected before payload parsing; attachment list ≤100 +
strict ServerAttachment.parse (id/size/kind/status/sha256/
expiresAt); MLS commit fetch ≤50 whole-page validated.
Draft bound decision: per-draft cap 4000 runes (preview
message cap), never silently truncate — oversize keeps
prior draft exactly and surfaces a notice; restore drops
oversized; composer maxLength 4000; count cap 200 stands.
Preview OrbitStore exception documented (send surfaces
too-long, retry reuses clientId).

## MA45 — Purge-by-default account switch/sign-out/revoke

Account switch purges all non-target accounts (memory,
DraftVault, durable namespaces; previous never persisted),
no isolated retention without encrypted storage.
Logout/clear-local-data/revoke purge ALL accounts, reset
scalars/diagnostics, revoke wipe awaitable, persist-chain
ordering preserved, stray persist/restore cannot resurrect.
Namespace enumeration purge (ma04/ma05/ma15/ma16 prefixes
+ ma06 reminders/quietHours + orbit.local + usb queue)
with read-back verification and failures returned, not
swallowed; appearance/onboarding allowlist untouched.
Auth: push-unregister hook before plain logout, logout_all
and revoke; logout_all failure of any exception type
completes local purge with copy "Signed out on this
device…"; sensitive-clear callback always fires;
revokeDevice(current) signs out locally as revoked.
SessionController switch/logout/revoke purge all
sessions/device lists; enrollment/recovery cleared.
OrbitStore.purge() + main logout honest copy (no "Sample
data kept"); spaces disposed on account change/logout.
No-residue sentinel tests: A+B rooms/drafts/outbox/
diagnostics/device lists gone after switch/logout/clear/
revoke, switch-back empty, durable keys gone.

## MA46 — Deletion/export preview + push lifecycle + privacy

Deletion/export: no contract, preview-only. Export renamed
"Export summary (preview)", audit previewOnly, counts only,
no file, no server export; delete dialog states not
available yet, no deletion contract, deletes nothing;
local-delete success only after wipe, failure honest;
local purge is not account deletion/server erasure.
Push: client never persists raw token and no longer
retains it in memory after registration (provider/state
only, "Registered (token not stored)"); raw token sent
only for server-side hashing, hash-only at rest, flag a07
off, no dispatch. Provider change unregisters old after
new succeeds; account switch unregisters previous first
(failure aborts switch, handle kept); failed re-register
retains prior handle; failed unregister clears local and
honestly reports server may still hold registration;
rotate backend-aware or unavailable, never silent
synthetic rotation; unregisterForSignOut/Revocation/
AccountSwitch hooks exposed for auth wiring. Token-hash
retention/deletion timing: Muse 1 confirmation pending.
PRIVACY_DRAFT updated: purge-by-default, push hash-only,
deletion/export preview, local purge != server erasure,
before-publish checklist.

Tests MA44–MA46: new ma44_ma45 (23) + ma46 (17);
`dart format` touched files, `flutter analyze` no issues,
full `flutter test` 705 passed / 37 skipped / 0 failed on
the exact tree (665 base + 40 new). Flags off; no live
backend/device/APK verification; no fake claims.

## MA47 — Integration readiness audit vs codex b6af4c5e

Deliverable `INTEGRATION_READINESS_MA47.md`: 3-way blob-SHA compare
(local ci-fix tree vs codex/adda-mb11-ma32-review b6af4c5e live vs
MA37 baseline efac5f2e). Identical 91, changed ci-fix-only 44,
new MA38–46 files 11, only-codex 0, both-changed/conflict-risk 0 —
codex apps/mobile is byte-identical to MA37; post-MA37 codex work
touched no mobile file. Ci-fix wins all mobile files (pubspec pair
together; only dep delta SDK flutter_localizations); codex wins
outside apps/mobile. Exclude local strays connected.dart.orig and
.flutter-plugins-dependencies. Prepare-script assumptions, flags
off, REV-04 not coded, cherry-pick order in the doc. No APK/CI claim.

## MA48 — Entry-level performance

Inbox projection exact cache (store.dart, keyed version/me/filter/
search, unmodifiable, shed on low-memory); connected messagesFor
bounded projection cache (≤8 rooms), sync-apply notify coalescing
(60 own-send echoes → 2 notifies, VM), foreground-sync 5s floor +
in-flight guard; attachment terminal entries capped 200 oldest-first
(queued/active/paused/failed never pruned); BoundedLruCache stored
null is a hit. VM measure: inbox search 50×200, 20 cold recomputes
374,610µs vs 20 cached 97µs (worker run; coordinator rerun printed
cold20=214859us warm20=127us). No FPS/device claim. Noted not fixed:
main startup sequential awaits, network_ui 3s poll, eventsById
unbounded in memory, totalUnread time-dependent scan, draft typing
notify, linked-store 15s synchronize.

## MA49 — Bangla/accessibility deep pass

New lib/chrome_l10n.dart (bn digits/chrome helpers); Bangla chrome
across main/settings/profile/auth/inbox/composer/cards/sections/
network_ui/alpha; bn-digit dates/numbers (inbox time, badges,
counts, composer counter, text-size %); inbox semantics Bangla +
traversal, header semantics, visible focus; ≥48dp Text/Outlined
buttons, chips, meetup expand/join, AppBar profile; 2.5× text
360×720 overflows fixed (LivePreview Wrap, MeetupCard stack,
InboxRow flexible time, AppBar name ellipsis). English unchanged.
Remaining: thread.dart chrome, deeper m04 bodies, onboarding/auth
body, network_lab, some formatters (dhakaLabel/formatWhen/bytes),
bubble TimeOfDay digits.

Tests MA47–MA49: new ma48 (5) + ma49 (9); dart format touched
23 files 0 changed, flutter analyze no issues, full flutter test
719 passed / 37 skipped / 0 failed on exact tree (705 + 14 new).
Flags off; REV-04 not coded; no live backend/device/APK claim.

## MA50 — Rebase/integration proof vs codex 8ab173b1 (REV-04)

`INTEGRATION_READINESS_MA50.md`: 3-way blob compare ci-fix
1e1af8bd vs codex 8ab173b1 vs MA37 efac5f2e. Identical 81,
ci-fix-only changed 54, ci-fix-only new 15, only-codex 0,
both-changed/conflict 0 (150 ci-fix / 135 codex / 135 MA37).
Codex mobile still byte-identical to MA37; REV-04 sync touched no
mobile file, nothing to incorporate. Ci-fix wins mobile, codex
wins outside apps/mobile. Cherry-pick 52214c05 → 8ba0dd92 →
2c0d835b → 1e1af8bd, then this MA50–MA52 batch.

## MA51 — REV-04 client shapes (fail-closed, flags off)

Contract: backend-next 52ed4ed0 ADDA_API_CONTRACT REV-04 section
+ ADDA_MLS_CONTRACT. Hidden stubs: exact {room,seq,rev,
kind:"hidden"} only, label "Message unavailable", blocked-sender
heart stubs indistinguishable and never attributed; absent
receipts not evidence of read/reaction. meetup_create optional
clientId: stable per unchanged draft, reused on retry, new on
edit, cleared on success; idempotent replay (joined counts or
cancelled) accepted, echo validated, list dedupes by id.
MLS state: strict parse; empty members + zero pending = hidden
roster (non-roster device) → fail closed, foreign roster
discarded; reset:true only epoch 0 → wipe + tombstone.
Calls: exact signal/poll shapes, duplicate-seq handling,
CallSignalSession bound to accepting device, end() clears
signals/cursor, in-flight poll after end discarded; controller
clears cursor at finish and discards post-end polls.
attachment_list afterId cursor, page ready/same-room/unique or
fail closed. Session cap copy: 5 live families/device, sixth
ends oldest. Poll addendum (Muse 1 message shape 2026-12-26,
project head accepting delta risk; source=message, pending
delta check against contract docs on a pushed head):
lib/m04/poll_backend.dart exact parser for the identical
create/vote/close/get result {id,room,rev,question,options,
counts,myVote,closed,closesAt}, myVote int index|null
bounds-checked (post-minimization question:null options:[]
counts:[] closed:true with myVote possibly retained, totals
not served), poll_get {poll uuid-v4} / poll_vote {poll,option}
/ poll_create {poll,room,rev,question,options,closesAt?
epoch-ms} adapter, flag b05 default off (staging synthetic-ack,
production forced off), unavailable indistinguishable,
plaintext preview never E2EE, no UI wired (local synthetic
polls unchanged). Close/convert addendum (Muse 1 message
2026-12-26, same pending docs delta): poll_close {poll
uuid-v4} idempotent creator/owner, result poll shape and must
be effectively closed or fail closed; poll_convert {poll,
option, startsAt epoch-ms future ≤90d} exact result {id
meetup, room, poll, option, startsAt ISO, duplicate bool}
with poll/option/startsAt-instant echo validation, duplicate
retry honest, differing retry server id_conflict propagates.
Tolerances for pre-REV-04 lab fakes documented
(mls pendingRekeys absent, bare-list call poll, poll w/o next).

## MA52 — Perf/Bangla remainders

Startup loads concurrent (guardedLoad, semantics preserved);
room-state poll 3s→4s, call-state 2s→3s, unchanged polls don't
notify/rebuild, in-flight guards; totalUnread cached (mute-expiry
keyed), home badge rerouted (VM cold20=29,422µs warm20=158µs,
no FPS claim); draft type() unchanged repeats no-op. Bangla:
thread.dart + network_lab full chrome, network_ui formatWhen/
typing/errors/presence/schedule, call_screen consent/status,
bubble clock bn digits + পূর্বাহ্ণ/অপরাহ্ণ, English unchanged.
Remaining: eventsById bound (connected.dart, pruning semantics
need care), m04 bodies, onboarding/auth body, dhakaLabel/
formatBytes/dayLabel/receiptFor formatters, m02 composer
internals, linked-store 15s synchronize.

Tests MA50–MA52: new ma51 (14) + ma52 (15) + ma51_poll (15);
dart format touched files, flutter analyze no issues, full
flutter test 763 passed / 37 skipped / 0 failed on exact tree
(719 + 44 new). Flags off; no live backend/device/APK/CI claim.

## MA53 — Adversarial review of pending MA50–MA52+poll batch (local, not landed)

Fixes land inside pending-batch files (manifest updated only for new
test/ma53_adversarial_test.dart, 36 tests); separate MA53–MA55 commit
after pending batch pushes. High fixed: MLS reset/revoke wipe-failure
fail-open (tombstone before wipe), reset roster retention, foreign-
account device membership, epoch rollback; meetup room-change showing
previous room member-only locations; store purge leaving scheduled
text/prefs/presence/typing (NetworkUiController.clearSessionState);
enrollment claim/decide exactly-once races + clear() generation;
fingerprint truncation collision. Medium: media echo validation +
attachment_list cursor-in-page + concurrent upload/download guards;
meetup clientId secure-random + factory-poisoning + concurrent-draft;
call generation guards (poll/send/reconnect after end discarded,
local finish on signalling throw), CallSignalSession single-flight;
NetworkUi switch-mid-poll discard + sticky error + echo validation;
poll create rev/closesAt echo, minimized vote rejected, ZWNJ/ZWJ
allowed (Bangla) with tag/format ranges rejected; history stub/page
rev validation; store read-index hidden-message resurrection; error
strings bounded code shape only; deep-link exp overflow; MLS
key-package replenish loop cap; BoundedLruCache runtime bound check.
Low: bnClockLabel token-only, call-screen unknown state generic copy,
320dp/2x overflow, online-dot semantics, thread room-change reset.
Not fixed, for Muse 1: session-cap "5 per device" semantics, poll
convert room echo unavailable, meetup startsAt microsecond echo,
MLS _record exact-shape/epoch + seen-id 10k replay window, call seq
gaps, ServerAttachment extra fields, totalUnread clock-backwards,
synchronize() partial state, scheduled/pref refresh generation,
error strings not re-translated on language switch.

## MA54 — Two-phone runbook refresh (local, prep not acceptance)

TWO_PHONE_RUNBOOK.md + lib/core/two_phone_runbook.dart checklist
14→20 items (session-cap, account-purge, history-hidden-stub,
meetup-idempotent, poll-backend, poll-convert), template artifact +
localBatchInBuild fields, redacted. Current state: CI green
8ab173b1, ORBIT-Alpha-USB zip digest fabcb74f (≠ APK SHA-256),
emulator 1 pass/1 fail, MA50–MA52+poll local not in that artifact
(REV-04/poll items blocked on landing), flags off, overall 80/100.
Synthetic only; no delivery/E2EE/push/call-media claim.

## MA55 — Alpha release-notes draft (docs only, unpublished)

ALPHA_RELEASE_NOTES_DRAFT.md English + mirrored Bangla: Alpha/
preview, synthetic only, CI/artifact facts above, MA33–MA49 summary
flags-off/fake-transport, MA50–MA52+poll locally-not-landed section,
gated list (IdP, reviewed MLS/E2EE, media bytes, call TURN, push
dispatch, Keystore, deletion/export, two-phone, signed APK,
published privacy), tester limits incl. purge-on-switch.

Tests MA53–MA55: dart format touched 0 changed, flutter analyze no
issues, full flutter test 799 passed / 37 skipped / 0 failed exact
tree (763 + 36 MA53; MA54 checklist assertions in existing tests).
Flags off; local only, not landed; no live/device/APK/CI claim.

## MA56–MA58 — Mediums, visual/Bangla tests, diagnostics sentinels (local, not landed)

Separate commit after MA50–52+poll and MA53–MA55 pushes; push
owner-present only. Clarifications: PUSH_SEQUENCE_MA53.md (in
MA53–MA55 manifest, now 6 files) — commit 1 = ma50-52 manifest
24 files incl. MA53 fixes+test (standalone), commit 2 = ma53-55
manifest 6 files, same branch, no rebase, overlap only this
report; commit-1 tree expected 799/37/0 (MA54 added assertions,
not test cases), verify by simulated tree before pushing.
Unfixed-question table with recommendations in that doc.

MA56 fixed all five tasked Mediums: totalUnread clock-backwards
cache interval; scheduled/pref refresh generation guards;
synchronize() atomic projection commit; ServerAttachment
extra-field rejection; call seq-gap confirmation re-poll
(persistent gap still MA36-accepted). 12 tests.
MA57 visual/Bangla: token identity across declaration sites,
contrast ≥4.5:1 all themes, Bangla parity/digits/widgets 24 tests.
MA58 diagnostics sentinels 10 tests; two bugs found and FIXED:
BD local phone formats leaked by redactText; snapshot export
trusted unsanitized DiagnosticEvent fields (now re-sanitized).
Tests exact tree: see final line below after full run.
Tests MA56–MA58 exact tree: analyze no issues, full flutter test 845 passed / 37 skipped / 0 failed (799 + 12 MA56 + 24 MA57 + 10 MA58). Flags off, local only.

## MA59–MA61 — Offline chaos, budget audit, Bangla error/empty (local, not landed)

Separate commit after MA56–MA58; push owner-present only.
MA59: 19 chaos tests; bugs fixed in lib/m04/connected.dart — send/
manual-retry overtaking queued predecessors, unstable outbox sort,
sync duplicate (sender,clientId) bubble, gap-fill wrong-room hidden
stub advancing cursor over missing seq. Never fake delivered.
MA60: BUDGET_AUDIT_MA60.md + tool/budget_audit.dart, VM-measured
only, no FPS/device claim. lib 59 files 37,748 LOC; assets 1 file
1,727 B; gaps: connected.dart.orig dead weight, BoundedLruCache
zero lib callers, poll multiplier unwired, sequential prefs,
uncapped history JSON, 1.4 s splash, no RepaintBoundary. 18 budgets.
MA61: chrome_l10n error-code table + EmptyKind copy EN/BN, display-
time rendering (network_ui/connected/friends/phone/auth), empty
states Bangla title+hint+>=48dp actions, 168px banner overflow
fixed. 13 tests 360x720 bn 2x. Gaps: some capture-time strings.
Tests: 845 + 19 + 13 = 877 expected before MA62.

## MA62 — Muse 1 decisions (local, separate, not landed)

1 session-cap copy only (no evictedSessionIds coded); 2 poll convert
room mismatch bad_response; 3 meetup startsAt .sssZ truncate never
round, instant compare; 4 MLS unknown-field reject, epoch prior+1/
reset 0, seen-id FIFO eviction; 5 call gaps filtered, cursor
authoritative nextCursor; 6 attachment/RedeemedAttachment/grant
extra fields fail closed; 7 unread note only; 8 synchronize partial
bad_response + rev monotonic, prior intact; 9 scheduled/pref wait
exact keys note only; 10 unknown error codes generic l10n, never raw.
16 new tests. Full exact tree: analyze lib+changed tests no issues,
flutter test 893 passed / 37 skipped / 0 failed. Flags off, local
only, no live/device/APK/CI claim. Manifests ma59-61-paths.bin,
ma62-paths.bin; overlap files overwrite in sequence order.

## MA63–MA65 — Flag matrix, deep-link safety, privacy copy (local, not landed)

Separate commit after MA62; push owner-present only. Flags off.
MA63 FLAG_SURFACE_AUDIT_MA63.md 15-row matrix (8 backend flags,
per-feature classes, ORBIT_USB); nothing requested-on in lib.
Fixes: MLS staging leak (a05 lab-only), account verified/passkey/
recovery effective getters, history staging synthetic-ack,
PrototypeFlagResolver only narrows. 26 tests. Open: b05 meetup vs
poll staging-ack inconsistency needs Muse 1 contract call; mirror-
only flags, labelFor unused, ORBIT_USB no prod forcing.
MA64 deep-link primitives have no production caller yet (integrator
must clearPending on switch/logout/revoke/purge). Hardened parsers
(userinfo/port/fragment/query allowlist/canonical shape), expired
code not usable, redacted toString, AccountScreen session-listener
purge, notification payload exact keys, LockSafeRouter unbound/
wrong-account drops, new LockSafeAccountLinkRouter, diagnostics
deep-link scrubbing. 20 tests.
MA65 PRIVACY_COPY_AUDIT_MA65.md; 14 copy fixes EN/BN (onboarding
not-E2EE/no-sync, unpublished terms, preview code no SMS, recovery,
MLS panel title, stored reviewedEncrypted forced synthetic, call
signalling-only, diagnostics check-before-sharing, verified-identity
and uploaded labels, privacy absolutes qualified); lexical scanner
test over lib strings. 5 tests. Docs already honest.
Tests MA63–MA65 exact tree: format touched 0 changed (network_lab
controls bounded/scrollable after longer signalling-only labels),
analyze lib+new tests no issues, full flutter test 944 passed /
37 skipped / 0 failed (893 + 26 + 20 + 5). Manifest
ma63-65-paths.bin 27 files; overlaps overwrite in sequence order.

## MA66–MA68 (local, not pushed)
- MA66 b05 unified: meetup/poll/mirror identical staging synthetic-ack, production forced off, repository gate zero transport while off, server unavailable identical label + stale locations cleared, mirror never authority (unknown id off, server wins), ORBIT_USB guard lab/debug only, production/staging/unknown/approved fail closed. 14 tests.
- MA67 TalkBack: traversal EN/BN 360x720, duplicate announcements removed, unlabelled/ambiguous controls named, gesture actions as custom actions, states/live regions. 18 tests, headless semantics only.
- MA68 corruption: persisted store/drafts/outbox/auth/prefs/diagnostics/MLS/scheduled/spaces/attachments/secure/nav/USB malformed/truncated/version/oversized fail-safe, cleaned rewrite/quarantine bounded, no residue. 24 tests. MA41 welcome error type updated (charset validated up front, still claimable).
- Full flutter test: 999 passed / 37 skipped / 1 failed before MA41 expectation update; targeted rerun ma41+ma66+ma67+ma68 all passed, expected 1000/37/0. Manifest ma66-68-paths.bin 42 files, sequence after MA63-65, overlaps overwrite in order. Flags off, no push.

## MA70 — Search/filter Bangla/blocked/hidden correctness (local, not pushed)

Bugs fixed: (1) no normalization anywhere — Bangla NFC/NFD
(কো vs কো, precomposed ড়/য়, ৌ), ZWJ/ZWNJ variants (র‍্য,
ক্‌ষ), Bengali vs ASCII digits (৫টা vs 5টা), curly apostrophe
(I’ll vs i'll) and ß/ς/ligature case folding all missed. New
lib/core/search_text.dart normalizeForSearch (canonical
decomposition for Bengali + Latin-1 — Dart core has no Unicode
normalization and no package is bundled, so other scripts are
not claimed; ZWSP/ZWNJ/ZWJ stripped, bn digits folded,
whitespace collapsed) now used by inbox search, message
search, in-thread search, saved/moments search and title
filter. (2) store.inbox scanned raw _byRoom: hidden-for-me
text and blocked group senders matched and leaked via the
room row. (3) Blocked sender's group messages were searchable
by text and sender name, leaked in inbox preview and saved
moments; new OrbitStore.searchable() (not hidden-for-me, not
blocked-by-me) gates search, bookmarks and preview masking.
(4) Message hits ignored the active chip filter
(Groups/Direct/Unread/Archived leaked hits); UI now passes
roomFilter, 'All' keeps archived-included-and-labelled.
(5) Zero-width-only query counted as searching/matching;
now normalizes to empty = no search. Moments query was
untrimmed. (6) Unknown filter value left no chip selected;
setFilter falls back to 'All'. Muted stays searchable
(notifications-only; badge still excludes muted/archived).
Files: lib/core/search_text.dart (new), lib/store.dart,
lib/m04/inbox.dart, lib/m04/inbox_projection.dart,
lib/m04/message_lifecycle.dart, lib/m04/advanced_chat.dart,
lib/main.dart, lib/thread.dart,
test/ma70_search_filter_test.dart (14 tests, all passed).
Format touched files; flutter analyze on 9 touched files: no
issues. Existing m04_inbox local-search test passed targeted
(full m04 file load timed out once under parallel-worker
load; coordinator full suite to confirm). Flags off, no push.

## MA71 — Composer resilience (local, not pushed)

Audit: draft persistence/restore cap 4000, attachment/voice
placeholder honesty, send-disabled-empty, rapid send/double
tap, offline queue, Bangla input. Bugs found and FIXED:
(1) Preview OrbitStore.type() stored/persisted oversized
drafts that restore then dropped whole (prior draft lost);
now rejects >4000 runes keeping prior draft+pendingId
(oversize-from-empty still mints a stable pendingId for
fix-and-retry), 200-draft LRU bound enforced in-session;
MA44 deliberate-exception test updated. OrbitComposer
counter counted trimmed runes, hiding padding over cap;
now raw runes. (2) Connected composer maxLength:4000
truncated by UTF-16 units (emoji/Bangla paste silently
cut); removed — DraftStore rune cap + draftNotice, which
was set but never shown, now rendered EN/BN. Send was
always enabled; now disabled style+semantics while
empty/whitespace/busy, touch wired with guard so same-frame
tap after typing still sends. (3) Connected _send cleared
text typed while a send was in flight, left _busy stuck on
a throwing write, edit text overwrote the room draft, and
reply/edit cancel cleared the composer; all fixed (edit
cancel restores pre-edit draft, reply cancel keeps text).
Reused conversation state leaked draft/reply/edit/queue/
recorder across room/account switches; didUpdateWidget
resets. Thread submit/schedule completion could clear a
different room's draft; room captured. Wave insert appended
and lost selection; now inserts at cursor. (4) Connected
sendMessage/editMessage accepted empty/oversized text into
the offline outbox/wire; controller now validates/trims.
Offline-queued sends returned plain failure, so the
composer kept the text and invited a duplicate resend;
lastQueuedClientId now signals outbox capture — composer
clears, notice says queued/not delivered, never delivered.
(5) Attachment/voice preview double taps enqueued
duplicates (fresh clientId per tap); one-shot guards inside
callbacks. Captions >4000 were accepted then dropped whole
on restore; queue rejects, previews disable + error EN/BN.
Voice concurrent start raced permission/temp/recorder;
guarded. Hold-release during async start left recording
stuck with no finger down; released-while-starting cancels,
dispose cancels. (6) Bangla: connected hint/send/save/
attach/cancel/queued/draft notices, attach flow + queue
snackbar, voice mic semantics/record/send/caption labels
now EN/BN with synthetic/no-upload/no-recording wording
kept honest; no fake upload/recording/send anywhere.
Files: lib/store.dart, lib/thread.dart, lib/m02/composer.dart,
lib/m04/connected.dart, lib/m04/connected_conversation.dart,
lib/m04/attachments.dart, lib/m04/voice.dart,
test/ma71_composer_test.dart (18 tests, all passed),
test/ma44_ma45_test.dart (expectation updated).
Format touched; flutter analyze 9 touched files: no issues.
Targeted regressions passed: ma71+ma44 (41), m04_ma01c,
m04_ma05+m04_ma08 (43 passed/4 skipped), m04_thread.
No full suite (per task). Flags off, local only, no push;
no live/device/APK/CI claim.

## MA69–MA71 (local, not pushed)
MA69 push-sequence verification in PUSH_SEQUENCE_VERIFICATION_MA69.md: base 1e1af8bd unavailable locally, standalone intermediate trees NOT proven (86 later-content import edges); overlay accounting exact, cumulative test counts exact stages 799/799/845/877/893/944/1000 (stage3-4 one flaky presence test). Checkpoint zip workspace ma69-checkpoint.zip sha256 0a6db6ac... unzip -t OK (pre-MA70/71 edits in union files).
MA70 search/filter and MA71 composer sections above. Full exact tree: analyze lib+test no issues, flutter test 1032 passed/37 skipped/0 failed. Manifest ma69-71-paths.bin 18 files sequence after MA66-68.

## MA72–MA74 (local, not pushed)
- MA72 merged checkpoint: one commit MA50–71 union 90 paths, ZIP ma72-checkpoint.zip sha256 89f53e18… frozen pre-MA73/74; recomputed union MA50–74 = 95 paths (ma50-74-union-paths.bin), must rebuild ZIP/hashes before push. Stage counts history, not standalone.
- MA73 quiet-hours UX: EN/BN summary overnight bn digits, invalid/equal/no-days inactive+warning, ≥48dp, honest local/push-not-active/calls-ring copy, 11 tests.
- MA74 Moments/Spaces empty: search/filter empty correct titles/actions, preview-labelled spaces/meetups/polls hints EN/BN, header semantics, friendship-first pinned, 8 tests.

## MA75–MA77 (local, not pushed)
- MA75 Live comfort: LivePreview controls/rooms single honest TalkBack stops EN/BN, no media/permission copy, synthetic call UI fully EN/BN, live-region status, participant semantics, 360x720 2.5x/reduced-motion, 10 tests. Coordinator main Live subtitles BN.
- MA76 profile audit: friends payload blocked/hidden/duplicate/contact-field leakage fixed, trusted-device claim removed, invite TalkBack exposure fixed, EN/BN, 360x720 2.5x >=48dp, friendship-first, 6 tests. Coordinator profile subtitles BN.
- MA77 error l10n: network/auth/phone/scheduled errors stored codes rendered display-time EN/BN, raw server/exception never echoed, unknown generic; thread sendErrorCode display-time; MA61 expectations updated. 10 tests.
Full exact tree MA75-77: analyze lib+test no issues, flutter test 1077 passed/37 skipped/0 failed. Manifest ma75-77-paths.bin 17 files; union MA50-77 98 paths, ZIP ma77-checkpoint.zip rebuilt after this line.

## MA78–MA80 (local, not pushed)
- MA78 onboarding/auth EN/BN picker persisted, preview-code/no-SMS/not-verified/no-upload honest copy, recovery disabled collects nothing, button growth/48dp/heading/live dots/scroll reset, 10 tests.
- MA79 media honesty: Moments sync claim removed local-only EN/BN, attachment/viewer/cache/voice synthetic/not-encrypted labels EN/BN, blocked reason codes BN, semantics/48dp/360 large overflows fixed, 15 tests.
- MA80 full regression exact tree: analyze lib+test no issues, flutter test 1102 passed/37 skipped/0 failed (1077+10+15). Union MA50-80 100 paths ma50-80-union-paths.bin; ZIP ma80-checkpoint.zip rebuilt after this line, hash in checkpoint handoff. One merged commit, push owner-present, flags off.

## MA81–MA84 (local, not pushed)
- MA81 inbox honesty/comfort: delivery labels allowlisted EN/BN unknown suppressed, draft suppresses delivery, empty preview BN, hit/row large-text stacking, sample plan labelled, search-empty on-this-phone scope, 15 tests.
- MA82 call honesty: signalling-only/no media/no TURN/no encryption/camera+mic off EN/BN, mic default muted, audio-only claim removed, display-time status, BN history unknown, 48dp/scrollable consent, 9 tests.
- MA83 backup/export preview: backup unavailable preview row, Data Controls/Diagnostics/Storage BN, export count key allowlist/clamp, diagnostics pre-share redaction warning exact copy, storage purge failure honest local≠erasure, dialogs scrollable 48dp, 5 tests.
- MA84 Bangla account/notifications: enrollment/recovery + notifications attachments EN/BN display-time, error codes only raw never echoed, content-free notifications, 11 tests.
Full exact tree: analyze lib+test no issues, flutter test 1142 passed/37 skipped/0 failed (1102+15+9+5+11). Union MA50-84 refreshed, ZIP rebuilt, hash in handoff. One merged commit push owner-present flags off.

## MA85–MA87 (local, not pushed)
- MA85 Spaces: meetup/poll form bodies, AvailabilityPicker, PollCard, Space/Meetup detail, safety panel, populated rows EN/BN (EN unchanged), dhakaLabel BN; preview/local/not-shared banners at create/detail, offline-queue sync promise removed (in-memory, not sent), ≥48dp, header/selected/live-region semantics, empty invite/availability states, friendship-first source scan, 10 tests.
- MA86 scheduled: state labels display-time EN/BN unknown generic raw never echoed, pending = on server not sent yet, local preview/unknown states, exact terminal-state derivation, offline intents listed/cancellable/retry-on-refresh, generation guards vs purge/switch, unknown-id errors, terminal menus removed, timezone label honest (Dhaka only when zone is Dhaka) bn digits, raw room ids hidden, ≥48dp, 15 tests.
- MA87 freeze audit: final blockers unchanged gated (push approval/head verify; REV-05R shapes; integrator clearPending/native shell/Keystore; IdP; reviewed MLS/E2EE; media bytes; call media/TURN; push dispatch; deletion/export contract; privacy/signing/applicationId/Play; combined CI/APK SHA; emulator second fail; two-phone; BN native review). Flags off, no live/device/APK/CI claim. Union MA50–87 refreshed, ZIP rebuilt, hash in handoff. One merged commit push owner-present.

## MA88–MA90 (local, not pushed)
- MA88 BackendMeetupPanel EN/BN display-time (status/honesty/error known-sentence map unknown generic raw never echoed), flag-off preview/not-shared + member-only location, lab server-readable/not-encrypted, header/live-region, ≥48dp Wrap actions, Dhaka-labelled time, 10 tests.
- MA89 availability honesty: seedDemo fake perpetual Available removed (Hidden default), summary excludes self, preview-not-live label, stale/future/hidden presence fail-closed BN, sync failure local+expiring EN/BN no raw, TTL cap 2h, expiry timer rebuild, ≥48dp both dims/reduced-motion, privacy presence BN + sheet overflow 2.5x fixed, 17 tests.
- MA90 full regression exact tree + union ZIP/report below. Flags off, one merged commit push owner-present, no live/device/APK/CI claim.
MA88–MA90 full exact tree: analyze lib+test no issues, flutter test 1194 passed/37 skipped/0 failed (1167+10+17). Union MA50–90 refreshed, ZIP rebuilt, hash in handoff.

## MA91–MA93 (local, not pushed) — FINAL, union frozen, no MA94+
- MA91 remaining EN strings: AdvancedPrivacy non-presence rows, connected More-features menu (stable dispatch keys), linkedPlan card/RSVP sheet EN/BN display-time unknown generic raw never echoed, 8 tests. Gap: connected body 577px overflow 360x720 2x pre-existing.
- MA92 presence freshness fail-closed: PresenceInfo online needs lastSeen in [now-5m,now] or expiry-only (now,now+5m], missing/future/unbounded = Online status unknown EN/BN, privacy-hidden stays null; room_state receipt-stamped 15s window, poll failure/session clear, boundary timer; thread/lab labels. 13 tests. Gaps: PresenceInfo no production caller, server timestamp contract, typing unbounded, Spaces null-expiry availability.
- MA93 freeze packet FREEZE_PACKET_MA93.md: one merged commit MA50-93, verify remote head exactly 1e1af8bd STOP if moved, one owner-present approval, read head back. Union/ZIP hashes in handoff.
Full exact tree: analyze lib+test no issues, flutter test 1215 passed/37 skipped/0 failed (1194+8+13). Flags off, apps/mobile only, no live/device/APK/CI claim.

## MA94–MA102 (local, not pushed; base pushed 6df6eda4)
- MA94 native shell/Keystore honesty: vault/MLS store backed only after well-formed native success (was true with native absent), encoded aliases, clearAll/wipe native deleteKey best-effort, platform errors sanitized, SPKI 91-byte DER + DER ECDSA signature shape, alias validation, SecretGuard JWT/Bearer/PEM. 13 tests.
- MA95 Zitadel/IdP gated prep: new lib/core/idp_prep.dart pure fail-closed OIDC config validation (https issuer, app-link redirect, scope allowlist, PKCE S256, code only), gateway always unconfigured even valid+flag, EN/BN labels, state/nonce redacted. No network/browser/credentials. 12 tests.
- MA96 MLS gated prep: canonical blob validation, FakeMlsEngine bounds, indicator established requires proven Keystore custody, MlsPrepReadiness blockers EN/BN never ready with fake/unavailable/production/a05-off. No crypto invented. 13 tests. ma16 dishonest isKeystoreBacked expectation updated.
- MA97 two-phone runbook refreshed MA54→MA93 pushed 6df6eda4/1215, combined CI/APK pending, 8ab173b1 artifact excludes MA50-93, 20 ids stable + 8 new, template fields. 5 tests.
- MA98 chaos/offline: typing ids cap64/dedupe/shape, online cap512, TypingTracker caps/TTL clamp, Spaces availability null/far-future expiry fails closed hidden (bounded (now,now+2h]), summary cap50. Dishonest expectations updated m04_ma06/ma89/ma38. 16 tests.
- MA99 a11y: connected 577px overflow 360x720 2x fixed (composer stacks >1.3, header capped scrollable, attach 48dp), typing live-region, availability semantics. 5 tests.
- MA100 blockers audit BLOCKERS_AUDIT_MA100.md client/Muse1/owner split, gated never claimed. MA101 availability overflow "+N more" EN/BN. 7 tests.
- MA102 full regression exact tree: analyze lib+test no issues, flutter test 1286 passed/37 skipped/0 failed (1215+38+26+7). Union/ZIP hashes in handoff. Flags off, apps/mobile only, no GitHub/push, no live/device/APK/CI claim. Push later: one merged commit on 6df6eda4 owner-present, verify head stop if moved.

## MA103–MA110 (local, not pushed; base MA102 1286)
- MA103 GroupMembers/banners/linkedSpaces EN/BN display-time unknown generic raw never echoed, 6 tests.
- MA104 settings audit rows/blocked/help + auth-session/voice/MLS capture-time keys EN/BN raw ids/errors never echoed, 7 tests.
- MA105 deep-link clearPending registry + call sites switch/logout/revoke/purge/wipe throw-safe fail-closed, 7 tests. Integrator still registers routers/passes registry.clearAll.
- MA106 SecretGuard structural JWT/JWE + SPKI/DER coordinate/range/canonical bounds, shape only no crypto claim, 6 tests. ma38 thumbprint canonical-tail expectation updated.
- MA107 chaos bounds caps/dedupe/shape fail-closed sync/connected/attachments/advanced/spaces/meetups/scheduled/search, honest truncation EN/BN, 20 tests.
- MA108 a11y 15 screens 360x720 2x/2.5x EN/BN no overflow, VoiceNote fixed, live regions/48dp, 65 tests headless only.
- MA109 honesty scanner extended verified/backup/sync/upload/delivery/encryption EN/BN same-clause qualifier; copy fixed, 6 tests + ma65 scanner. ma67 label/tap expectation updated.
- MA110 full regression exact tree: analyze lib+test no issues, flutter test 1403 passed / 37 skipped / 0 failed (1286+26+91). Union/ZIP hashes in handoff. Flags off, apps/mobile only, no GitHub/push, no live/device/APK/CI claim. Gated unchanged.

## MA111–MA118 (local, not pushed; base combined codex a351dc1d)
- MA111 CI build/preview reproduce/fix: bare `flutter analyze` (CI scope incl. tool/) exited 1 with 21 avoid_print infos in union-new tool/budget_audit.dart while `analyze lib test` was clean; scoped ignore_for_file with CLI justification, whole-tree format drift fixed (ma56/ma67/budget_audit), 4 guard tests incl. pilot contract cmp. Whole-tree analyze + format clean; prepare.sh + bundle pass in clean copy; APK not built locally (no Android SDK), no CI claim. Other candidates audited: REV-05R pilot/lockfile/package drift, goldens, flakes — not reproduced locally.
- MA112 notification sender/preview bounds fail-closed content-free, 7 tests. MA113 network_ui scheduled lists setter shape/dedupe/cap + unmodifiable, 8 tests (ma24/ma86 .add updated). MA114 core public mutable collections copy/unmodifiable guards, 8 tests. MA115 perf ratio median-of-5 thresholds unchanged + presence heartbeat hide race fixed, 5 tests.
- MA116 phone/linked EN/BN display-time, 2 tests. MA117 partition a11y 360x720 2x/2.5x >=48dp semantics, 10 tests. MA118 honesty queued-not-delivered/push-not-active/privacy qualifiers EN/BN incl. chrome_l10n offline copy (ma61 expectation updated), 5 tests.
Full exact tree: bare flutter analyze no issues, dart format lib+test+tool 0 changed, flutter test 1452 passed / 37 skipped / 0 failed (1403+4+28+17). Union/ZIP hashes in handoff. Flags off, apps/mobile only, no GitHub/push, no live/device/APK/CI claim. Gated unchanged.

## MA119 CI pubspec fix (local, base cb1cd184)
Root: pubspec.yaml/pubspec.lock were not in MA50-118 union; codex
pubspec lacked flutter_localizations (lib/test import it, 24 refs),
lock lacked flutter_localizations/intl. Reproduced clean copy with
codex pubspec: pub get --enforce-lockfile fails, bare flutter
analyze 192 issues (ma99 undefined Global*Localizations; CI 214
with exact codex tree). Fix batch includes pubspec.yaml +
pubspec.lock (local exact) + ma119 guard test. Clean copy with
fix: prepare.sh 0, format 0, bare analyze no issues, bundle debug
+ ORBIT_USB pass; APK not built locally (no Android SDK/Java).
Exact tree: analyze no issues, test 1454/37/0. Flags off.

## P01–P08 production acceleration gated prep (local, base e6027d9e, not pushed)
- New lib/core/production_prep.dart: fail-closed evidence checklists, flags off, grants nothing. P01 emulator (SDK/JDK/image/API>=24 evidence floor/ABI/boot/instrumentation), P02 APK (artifact SHA-256, built-from commit, owner-authorized release signing — debug key and caller-asserted release both stay blocked while currentSigningPolicy unauthorized, applicationId, versionCode, allowBackup, two-phone), P03 Keystore (native channel, wrap/unwrap+deleteKey device proof, versioned aliases, biometric, attestation, backup exclusion), P04 MLS (MA96 blockers carried verbatim + interop vectors, key-package expiry, backup/restore, metadata policy; fake engine never clears), P05 attachments (a07, byte transport, object store, resumable, malware scan, download digest, retention; validators: 25 MiB cap, canonical base64url SHA-256 43 chars final A/Q/g/w), P06 WebRTC (valid ICE incl. turns:, embedded TURN credentials rejected, short-lived credentials, device-bound signalling, consent/codec/media-encryption review; DTLS-SRTP never labelled E2EE), P07 aggregate ProductionPrepReport/currentProductionPrep EN/BN honest summary, unmodifiable blockers. Current state: all six areas blocked.
- PRODUCTION_PREP_P01_P08.md documents evidence per area and current blocked state. MA65 honesty scanner initially flagged unqualified MLS E2EE area label; fixed with same-clause not-active qualifier EN/BN.
- P08 exact tree: dart format lib+test+tool 0 changed, bare flutter analyze no issues, flutter test 1480 passed/37 skipped/0 failed (1454+26). Batch manifest/ZIP hashes in handoff. No push, no CI/APK/emulator/device/two-phone claim; gated unchanged.

- P01–P08 rebase re-check vs e6027d9e (2026-12-26, no push): head verified live exact; complete manifest diff remote 222 / local 227 / identical 221 / differing 1 (this report) / only-remote 0 / only-local 5 (3 new P01–P08 files + INT10_RECONCILIATION.md still unpushed, excluded + dead connected.dart.orig excluded). REV09–REV11 touched no apps/mobile file vs 93e80194; no conflict. Analyze/test rerun exact tree recorded in handoff; manifest/ZIP rebuilt after this line.
