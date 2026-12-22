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
