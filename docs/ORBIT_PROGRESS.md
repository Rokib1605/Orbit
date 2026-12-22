# ORBIT Alpha 1 development progress

## 20 December 2026

Current integration branch: `codex/alpha1-android-integration`. Muse submitted M03 at `muse/alpha1-m03`.

| Work | State | Evidence |
| --- | --- | --- |
| Linked Android M01/M02 | Verified historical USB rehearsal | Android 14 emulator and browser pilot at 58a4089d |
| A03 local friends slice | Implemented on connected Android | Create and accept invites, block/unblock. Backend and five-client Dart checks pass. Browser pilot passed at fcf3d8cf. Initial new widget test failed at fcf3d8cf. Fixed and verified Flutter format, analysis and widget tests at 42e6f1e. [Android APK/emulator run](https://github.com/Rokib1605/Orbit/actions/runs/50657601929) built the debug APK successfully. 36 widget tests passed, 3 missing screenshot references skipped. The Android 14 emulator passed pairing, live response, swipe reply, Bangla group message, RSVP and revocation on the built APK. The new friends screen has widget and Dart/HTTP coverage. Physical phones remain untested. [APK artifact](https://github.com/Rokib1605/Orbit/actions/runs/50657601929/artifacts/17378497872). |
| A02 network delivery core | Implemented isolated foundation | Five embedded and five real PostgreSQL server scenarios passed at 29aa237c ([CI run](https://github.com/Rokib1605/Orbit/actions/runs/50657901807)). Six migration/session/relationship scenarios passed in real PostgreSQL CI at 3cb2d801 ([run](https://github.com/Rokib1605/Orbit/actions/runs/50658044349)). Eight scenarios pass in both embedded and PostgreSQL 17 server CI at 70053b28, including versioned dispatch and two Dart clients ([network run](https://github.com/Rokib1605/Orbit/actions/runs/50658356347)). No live service or credentials. |
| A03 network sessions slice | Implemented internal lifecycle | Hashed opaque tokens, rotating refresh, absolute expiry, reuse invalidation, logout and device enforcement. External provider and physical device proof absent. |
| A03 / A04 network friends and room slice | Implemented internal methods | Hashed invites, acceptance, block/unblock, unique direct-room creation, group permissions and scoped room listing. No public transport. |
| A04 versioned network contract slice | Tested isolated transport | Independent Dart v1 client, two synthetic sessions, loopback transport and real database operations. No APK network mode or remote service. |
| A04 independent internet messaging | Pending | Needs authenticated network service, connected client, security gates and two physical devices. |
| A05 CP02 reviewed encryption | Pending | Isolated browser experiment only. |
| A06 connected edits and deletes | Pending | Existing replies, reactions, reads and retry remain in USB rehearsal. |

### Rerun

- Root: `npm ci && npm run check` (55 Node tests and build passed after the friends slice).
- Dart 3.10.7: `dart analyze packages/alpha_dart && node tests/alpha-dart.mjs` (all four cross-client scenarios passed).
- Network: `npm ci --prefix services/network --ignore-scripts && ORBIT_DART_CONTRACT=1 npm test --prefix services/network` (eight scenarios passed locally with Dart).

The [latest browser pilot](https://github.com/Rokib1605/Orbit/actions/runs/50658356360) passed. The linked Android Actions run passed both build and emulator. The APK artifact includes SHA256SUMS and expires on 3 January 2027. The APK was built from 42e6f1e, and later network-only commits do not alter the Android package. Local browser executable was missing, so browser smoke evidence came from the successful GitHub pilot.

### Next actions

1. Review and integrate M03 when Muse submits it, then rerun the Android emulator and related tests. Correct failures without editing Muse's branch.
2. Build on the verified network v1 Dart and database contract. Retest both CI database environments after each contract change.
3. Implement managed provider/device proof, authenticated HTTP transport for the internal session and friend/room APIs, and a separate Android network adapter after privacy gating. Keep the local rehearsal compatible with M03.

No public deployment or real user data. The network core accepts deliberately synthetic packets and must remain internal. No claim of end-to-end encryption.

## 21 December 2026 — M03 integration

Muse's [M03 CI run #8](https://github.com/Rokib1605/Orbit/actions/runs/50656607531)
passed for `f1a131a34ccc8d870319f533dd0e6171dd928857`.
The [Muse artifact](https://github.com/Rokib1605/Orbit/actions/runs/50656607531/artifacts/17379215438)
is a separate preview; its reported APK SHA-256 is
`f0d9d4859d9ddea3aba1b34f5fe6fdc23bbfd738798b95d8688cca9ab79b6fb9`
(not independently verified against downloaded APK bytes here).

The integration takes the M03 mobile content changes relative to
`58a4089d`, preserving the newer connected friend screen and backend,
rather than merging Muse's main-parent snapshot. The USB build continues
to require a browser-issued link code and does not enter mock auth.
Preview-only onboarding, appearance, friend-code and account flows are
not backend authentication. Connected Live shows an unavailable state
without demo room names. Conversation swipe rows use stable room IDs.
Appearance storage failures do not prevent preview startup.

The integration branch now has two separately built Android packages:
`ORBIT-Alpha-M03-Preview` (local demo and mock login) and
`ORBIT-Alpha-USB` (paired development rehearsal). Both workflows run
format, analysis and tests; the USB workflow also exercises its APK on
Android 14. GitHub Actions results for the combined source are pending.
No device test or independent internet messaging is claimed by this
checkpoint. No real credentials or private messages should be used yet.

Next: verify combined CI, test preview onboarding/theme and USB friend
management on hardware, then continue the real network account/device
transport and guarded Android network adapter. Golden images absent
from the text-only commit must still be reviewed against actual renders.

Local combined-source checks: Dart formatting passed; root type check,
55 Node tests and web build passed. Flutter SDK is unavailable locally,
so Flutter analysis, tests and APK build depend on integration CI.

## 21 December 2026 — reviewed Muse takeover

- Muse continuation `097c95bb8fbf079f83cf5d307244f25a39c1ed19` compared
  against the exact integration tree `cb021ff6`. The 19 changed/added
  files were independently read. The four missing integration workflows
  were **not deleted**. The Muse branch remains unchanged. No newer
  Antigravity/media branch or Alpha 2 continuation was present.
- A01 VERIFIED in previous CI at cb021ff6:
  [Preview](https://github.com/Rokib1605/Orbit/actions/runs/50661808082),
  [USB APK and emulator](https://github.com/Rokib1605/Orbit/actions/runs/50661807993),
  [browser pilot](https://github.com/Rokib1605/Orbit/actions/runs/50661807979).
  Physical phone checks still pending; no Android source changes in this
  takeover review.
- A03/A04 SIMULATED: imported authenticated HTTP RPC and refresh, owner-only
  add/transfer, join floors and strict loopback adapters. Removed remote
  opt-in, rejected DNS rebinding/browser origins, invalid encodings and
  oversized requests, bounded Dart response/timeout and disabled redirects.
  Strengthened exact requester schema and room limits. Five accounts now
  have a 30-send/150-attempt restart regression.
- A06 SIMULATED: ordered edits/deletes, redacted amendments and reply
  references to pre-join history, same-ID retry, rejected tombstone
  mutations and invalid targets. Original migration 002 events and sessions
  are now genuinely inserted before upgrade and tested after restart.
  Connected Android UI, encrypted storage and full search/cache
  reconciliation remain unfinished.
- B05 REVIEW NEEDED (isolated prototype): poll creation retries, group-only
  access, room-locked checks, expiry and roster-revision retirement.
  Migration 006 retires legacy unversioned polls. Continuing polls after
  voter removal, conversion to a meetup and Social Battery remain TODO.
- A08 SIMULATED: reminder planner and validation now bind the job to the
  actual plan, recipient, revision and time window. No durable scheduler,
  rescheduling UI or OS notification claims.
- Tests: original Muse snapshot 16 passed / 1 Dart skipped locally.
  Reviewed source 18 network tests passed / 1 Dart skipped; root type
  check, 55 tests and web build passed. The new tests now select both
  embedded and real PostgreSQL in CI, rather than always using PGlite.
  No local Dart SDK in this session; network CI must analyze, format and
  run the real Dart HTTP contract on both databases.
- A02 still needs backup/restore and deployment runbook, A03 provider
  identity and verified device registration, A04 live catch-up/outbox,
  A05 independent MLS privacy review, A06 real Android adapter/UI.
  A07–A10 and Alpha 2 release gates remain open. No public deployment,
  secrets, real user data or release decisions made.

Next unfinished internal checkpoint: A03 authenticated device list,
rename and revocation, then verified provider/device proof.

### A03 next slice — device lifecycle

Review checkpoint `b563fac0fb696944d104ea8a4c1183b066b0026b` pushed;
[network CI](https://github.com/Rokib1605/Orbit/actions/runs/50788744342)
and [browser pilot](https://github.com/Rokib1605/Orbit/actions/runs/50788744440)
started. Dart formatting/analysis passed in the embedded job.

Implemented internal, authenticated account-scoped device listing, label
editing and idempotent revocation (migration 007). Tokens cannot select
another account's devices. Every access and refresh rechecks the current
device; revocation invalidates every existing family and blocks new
issuance for that device. Regression covers two sessions on one device,
an independent account, foreign mutation, invalid label, repeated
revocation, self-revocation and refresh rejection.

Full local network suite after these changes: 19 passed, 1 Dart scenario
skipped (no local SDK), 0 failed. PostgreSQL server and Dart checks are
required on the pushed source. Previous root 55 tests and build passed.
No provider credentials or real device registration were assumed.
Next: provider verification and device enrollment proof (simulation
cannot satisfy that gate); continue isolated A04 client recovery and
A02 backup/restore preparation while waiting for provider/staging decisions.

### Confirmed takeover CI and A02 recovery drill

Review checkpoint b563fac0: verified both embedded and real PostgreSQL
jobs, 19/19 tests each, no skips, including real Dart HTTP; browser
pilot passed. Device checkpoint
`09a6768540b45e23de3825b88b6141ef359a51b5`: both
[network CI jobs](https://github.com/Rokib1605/Orbit/actions/runs/50788967919)
and [browser pilot](https://github.com/Rokib1605/Orbit/actions/runs/50788967847)
passed. Android source was unchanged; the existing
[M03 preview APK](https://github.com/Rokib1605/Orbit/actions/runs/50661808082/artifacts/17380678296)
remains the verified local preview artifact, not a network APK.

A02: added a server-only PostgreSQL 17 backup/restore drill in the
disposable CI container. It restores a separate database, checks durable
message sequence and retry, session rotation, device metadata and
revocation, and proves restored writes do not alter the source. The
embedded/local environment explicitly skips this drill. Production
backup/restore and real provider gates remain pending. Additional poll
tests reject direct and closed rooms, and group capacity has an explicit
regression. Real server evidence is pending at this checkpoint.

### Tested recovery checkpoint

Code SHA `336f27c991b22b0bdfc7e0259e74c25bad49f045`:
[network CI run 50789377601](https://github.com/Rokib1605/Orbit/actions/runs/50789377601)
passed both jobs. Real PostgreSQL 17: **22/22 passed, zero skipped**,
including the genuine pg_dump/pg_restore exercise and Dart HTTP contract.
Embedded: **21 passed, 1 expected skip** (server-only backup), zero
failures, including Dart HTTP. [Browser pilot 50789377628](https://github.com/Rokib1605/Orbit/actions/runs/50789377628)
passed. Local root check: 55/55 tests, type check and web build.
No tracked files removed relative to cb021ff6; all 138 tracked files
matched the pushed content. No Android source changes. The final note
is documentation only. The provider/device proof, independently reviewed
CP02 privacy gate, real network Android adapter, durable client outbox
and physical two-phone demonstration remain unfinished. Resume A03
provider/device registration and A04 client recovery; no public staging
or real user data until gates/owner authorization.

## 21 December 2026 — network sign-in, recovery and interactions

Branch `codex/alpha1-android-integration`. No changes to main or Muse's
branches. The existing Android builds are still local preview and USB
rehearsal builds. No APK includes these new network operations yet.

| Checkpoint | Verified scope | Evidence |
| --- | --- | --- |
| A03 internal enrollment | OIDC authorization code with PKCE, signed simulated provider, limited single-use challenges, P-256 signing-key possession, account isolation and revoked-key denial. First-device races serialize. | [b3794d4e](https://github.com/Rokib1605/Orbit/actions/runs/50791897451) |
| Muse review | Imported the five source/test files from 023189de. Reproduced and fixed dispatch before due time, incorrect room dispatch, expired presence revival, and stale call acceptance. The pure B01/B03/B04/B06 helpers do not implement signaling, media or device dispatch. | [e01feee2](https://github.com/Rokib1605/Orbit/actions/runs/50792048415) |
| A04 client recovery | A Dart session-specific outbox retains stable IDs through a lost acknowledgement and reopen. Server-derived scope remains stable across refresh. Changed room revision stops retries. Storage is temporary and test-only. | [5a75492a](https://github.com/Rokib1605/Orbit/actions/runs/50792363908) |
| A06 network interactions | Active-member read cursors on sync and ordered heart changes over RPC. Server limits receipts to visible progress, hides reactions to pre-join messages and enforces deletion, block and retry rules. | [507fdc6f](https://github.com/Rokib1605/Orbit/actions/runs/50792687101) |

### Remaining release gates

1. A03 needs verified Android App Links, Android Keystore, managed provider
   configuration, multi-device approval, passkeys and recovery. Current
   enrollment is internal and denies unknown devices on existing accounts.
2. A04 needs an encrypted mobile store, membership-driven cleanup, durable
   cursor plus event commits and reconnect scheduling. The outbox requires a
   single owner and manual purge on confirmed revocation or logout.
3. CP02 still requires independently reviewed MLS, key verification and
   protected storage. No public listener, staging users or real content.
4. A06 needs the dedicated gated Android adapter and UI. Keep preview and
   USB behavior separate. Rerun emulator and two-phone checks on a build
   that actually includes the adapter. No phone action for this checkpoint.

### Verification at 507fdc6f

GitHub Actions passed the [network suite](https://github.com/Rokib1605/Orbit/actions/runs/50792687101)
and [browser pilot](https://github.com/Rokib1605/Orbit/actions/runs/50792686999).
PostgreSQL 17 passed all 32 tests, including backup/restore. Embedded passed
31 with only the server-specific backup test skipped. Both ran Dart format,
analysis and the two-client HTTP contract. Local root checks passed 55
tests, type checking and build. All 149 tracked GitHub files matched the
working copy before this documentation-only update.

### B01/B06 hardening (Muse, branch muse/b01-b06-hardening)

Baseline integration 5ba270fd (Adda rename, after c08c1631).
CP1 scheduled: atomic claim + gate linearization vs cancel/
reschedule, competing-worker safety, original account/device/
membership/revision verification at dispatch, conflicting clientId
retry rejection (content/reply/device/time), migration 010 ledger
assertion fixed. CP2 presence: per-device signals, logout/revoke/
disconnect clears only that device, block hides both directions in
shared groups, removed member purged. CP3 Dart: typed presence/
typing/schedule/reschedule/cancel/list methods + two-client
contract exercise. Server queue experimental; base64 is not
encryption; synthetic data only.

### B07 + B02 continuation (Muse, branch muse/b07-b02-continuation)
B07 chat controls sync prototype (migration 011): pin/archive/
mute/read-receipt prefs + saved messages, account isolation,
optimistic versioning; drafts local-only. B02 voice-note recording/
upload state machine (pure Dart): hold/lock/cancel/preview, max
duration, resumable chunk offsets, discard-on-cancel. Both isolated
prototypes; B02 media/encryption waits A05/A07.

### B03/B04 + Dart continuation (Muse)
Session-bound call signalling (invite/accept/decline/cancel/hangup/
state): friend+block+busy checks, ring timeout, decline beats late
accept, video needs explicit camera consent, logout/revoke ends
device calls. Dart typed chat-controls + call methods, two-client
contract extended. No media/SDP/relay credentials; WebRTC waits
infrastructure + review.

### B05/A07 + regression (Muse)
Availability/quiet-hours (Dhaka, friends-only, expiry) and A07
attachment manifest (metadata only, quota/expiry/auth, migration
012) prototypes; Dart typed methods. Regression group presence+
scheduled+chat-controls+calls+availability/attachments 13/13.

### Flags + load (Muse)
Feature flags ADDA_FLAGS per B01/B03/B05/B06/B07/A07, RPC-gated.
Load/soak script scripts/load-soak.mjs (synthetic, loopback-only,
refuses non-loopback) + docs/LOAD_PLAN.md; smoke p50 5.6-9.7ms,
p95 10.9-18.4ms at 8 clients embedded PGlite (not capacity proof).
Security audit fixes + B08 verification docs added.

### 2026-12-21 · Adda integration review

Reviewed Muse backend d4de5132 → f1f244ad and Android snapshot 84051c31.
Preserved the integration workflows. Reviewed the Android snapshot by file
content because its parent history differs. The older d636b846 snapshot
predates the two call screens.

- B03/B04 now uses the direct room roster to find the other account.
  Foreground Network Lab polling discovers rings for that account. Call
  checks cover timeouts without polling, participant roles, blocks after
  invite and explicit video consent. Signalling is in memory, with no media.
- B06 sends and marks completion in one database transaction. The recovery
  test interrupts commit and replays older unfinished claims. No continuous
  dispatch service runs yet.
- B07 hides saved events after deletion, rejoin or room closure.
- A07 migration 015 restricts attachment metadata to the original roster
  revision. Existing unversioned entries stay unavailable. Reservations
  serialize per account and identical retries work at quota. The A07 flag
  includes push registration. No byte transfer or push delivery is enabled.
- Added Dart voice note and local search tests to both network jobs.
  Root checks passed 55 tests locally. An eight-client, five-second
  loopback smoke finished without errors. This does not establish capacity.

Keep synthetic data only. Remaining gates include real identity and device
proof, CP02 reviewed encryption and secure storage, real media and
notification delivery, staging and acceptance on two physical phones.

The follow-up review also fixed reminder timestamps and crash recovery.
Workers must pass the returned claim object to markSent or markSkipped.
Validate the latest plan and attendee before dispatch. Providers will still
need to deduplicate on jobId. Push registrations are removed on sign-out
and revocation. The voice-note prototype now requires finalized bytes,
including when it reaches the recording limit, and rejects oversized chunk
acknowledgements. No microphone or provider has been enabled.

### A03 — signed second-device approval

First registration and session issuance are atomic. Added bounded, single-use
OIDC + P-256 new-device pairing, signed consent from an existing active
session/key, and signed claim by the candidate key. Claim checks revocation,
logout, expiry and key uniqueness in the binding transaction. Eight enrollment
tests cover the original enrollment rules and new approval edge cases.
See [the internal contract](ADDA_DEVICE_APPROVAL.md); no live provider,
public transport, Android Keystore integration or lost-device recovery yet.
An explicitly enabled, independent loopback enrollment lab verifies HTTP
request boundaries and token compatibility with the existing network RPC.
The CP02 isolated browser probe now includes a fourth late join, no pre-join
plaintext, wrong-recipient welcome rejection, removed-device reload and
out-of-order application delivery across reload. These are fixture checks,
not Android interoperability, MLS integration or a security audit.

### Integrated Muse 1 backend CP03 snapshot

Reviewed `muse/backend-a06-multiroom` at `cc6348554d24b35561ba1caf7b5d1931d80245d4`.
Copied its backend-only five checkpoints (inbox, multi-room catch-up, worker
tick, additive migration 016 and five-account fixture), preserving A03 work
and the existing Android workflows. Review fixes: latest edited-message
preview, original timestamp precision in cursor, malformed cursor rejection,
consistent shared-group block behavior, authenticated empty and long-poll
sync, whole-request session expiry denial, bounded batch/response limits,
required current reminder validation before dispatch, and bounded scheduled
transient-failure retry accounting. See [updated API](ADDA_MULTIROOM_API.md).
No continuous hosting, provider delivery, production E2EE or connected
Android M04 acceptance is claimed.

### Multi-device unread privacy follow-up

Migration 017 separates private account read progress from public receipt
progress. Clearing unread with read receipts disabled now works across
sessions without publishing private cursor values; changing the preference
back alone does not replay that private progress. Migration copies existing
public read cursors into the private view. The existing synthetic encryption
and public-release gates remain unchanged.

Independent integration smoke before this follow-up: 16 loopback synthetic
clients, 15 seconds, 220 calls per measured operation, zero errors or
rate-limit responses (send p95 13.4 ms, sync p95 13.2 ms). Embedded database
measurements are development evidence, not a production capacity claim.

### 22 December 2026 · Adda MA01–MA10 and MB01–MB10

See the [integration review](ADDA_REVIEW_2026_12_22.md) for source revisions,
corrected contracts, test evidence and outstanding release gates. The Muse
reports record the status of each contributor branch before integration.
