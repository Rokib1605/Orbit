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
  Resulting commit: this commit (parent pushes, records SHA).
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
- Resulting commit: this commit (parent batch-pushes after MA16).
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
- Resulting commit: this commit (parent batch-pushes
  MA14–MA16; SHA recorded by parent after push).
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
