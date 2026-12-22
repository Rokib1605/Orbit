# Muse 1 — Adda Backend Next Report (MB11–MB22)

Branch: `muse/adda-backend-next`, created 2026-12-22 from reviewed
integration `codex/alpha1-android-integration` at
`7298565e36c3f843b1a90cac8abfb1a067eab4b4` (verified live before
branch creation; branch head read back at the same SHA). Backend,
security, database and infrastructure only. Muse 2 owns
`apps/mobile`; no Android files are touched. No merge to main or to
the integration branch, no force-push, no public deployment, no
purchases. Real-user functionality stays disabled until the security
gates in `ADDA_REVIEW_2026_12_22.md` pass. Statuses use only:
NOT STARTED / IN PROGRESS / IMPLEMENTED / LOCALLY VERIFIED /
INTEGRATION VERIFIED / BLOCKED / INDEPENDENT REVIEW REQUIRED.

## Baseline audit (2026-12-22, before any change)

Verified remote state: integration head `7298565e` (matches brief),
marathon branch `muse/adda-backend-marathon` head `329532bb`,
`muse/adda-backend-next` did not exist, `main` at `30c7815f`.
No `AGENTS.md` exists in the repository (code search, 0 results);
`MUSE.md` is the old CP01 Android assignment and does not govern
backend work. Documents read: `ORBIT_PROGRESS.md`,
`ADDA_REVIEW_2026_12_22.md`, `ADDA_AUTH_ARCHITECTURE.md`,
`ADDA_MLS_COORDINATION.md`, `ADDA_STAGING.md`,
`ADDA_MULTIROOM_API.md`, `ADDA_DEVICE_APPROVAL.md`,
`ADDA_DEVELOPMENT_PLAN.md`, `ADDA_NEXT_MUSE1_HANDOFF.md`,
`MUSE1_MARATHON_REPORT.md`, `SECURITY_AUDIT.md`, `ROADMAP.md`,
`README.md`, `services/network/README.md`.

Already completed (MB01–MB10, integrated and reviewed): OIDC
authorization-code + PKCE enrollment with P-256 device proof and
signed second-device approval (fixture provider only); hashed
opaque sessions, 10-minute access, 24-hour refresh family with
rotation + reuse kill; device list/rename/revoke with atomic MLS
rekey queueing; ordered idempotent delivery, edits/deletes/reactions,
join-floor sync, private read progress, inbox + sync_all; MLS
coordination boundary (key-package claim-once, epoch commits,
welcome queue, fail-closed send gate, flag `a05` default off, no
cryptography); attachment manifest + synthetic chunked transfer;
push-token registry; scheduled messages with atomic dispatch;
polls + poll-to-meetup; in-memory call signalling; TURN credential
minting; workers/sweeps/metrics; fail-closed staging config,
readiness, backup/restore drill (real PostgreSQL in CI).

Incomplete / synthetic / experimental at baseline: no real identity
provider; no reviewed MLS library or client crypto; commit blobs
are hashed but not stored for delivery to other members; push
tokens are stored hashed, so no provider could ever dispatch to
them; attachment completion does not verify uploaded bytes;
call signalling has no SDP/ICE exchange and is in-memory only;
meetups exist only as poll conversion (no RSVP/cancel/list);
no logout-all or session listing; no device activity metadata;
scheduled jobs have no horizon or pending cap; HTTP listener is
loopback-only with no staging entrypoint; load evidence is an
8–32 client embedded-PGlite smoke, not capacity proof.

Baseline tests (this machine, embedded PGlite, Node 24):
`node --test test/*.test.mjs` in `services/network` —
**85 tests, 83 pass, 0 fail, 2 skipped** (backup/restore needs real
PostgreSQL; one gated delivery/Dart scenario), 314 s. This matches
the integration review's local evidence; real-PostgreSQL evidence
remains CI-only (85/85 at `eb7b02c7` per the review).

## MB11 — Authentication and identity

Status: LOCALLY VERIFIED (adapter + local tests); external-provider
test BLOCKED (no provider selection/credentials — owner decision).

Starting commit: `7298565e`. Resulting commit:
`889f11999031e1fb46a01ba0af0df50980aebd6b` (pushed and head verified;
this first commit predates the milestone-prefix rule — every later
milestone commit starts with its milestone ID).

Summary: existing OIDC/PKCE/device-proof enrollment kept. Added
`logout_all` and `sessions_list` RPC ops; device list now carries
`createdAt`, `lastSeenAt` (throttled timestamp-only activity, no
IP/location) and `keyThumbprint` for fingerprint comparison
(migration 021). Provider `finish()` re-asserts iss/aud/sub/exp
binding claims after openid-client verification; email is profile
data only (verified when present, not required — OTP/passkey
providers may omit it; identity stays `(iss, sub)`). Deployed
config now requires a fixed https `OIDC_REDIRECT_URI`. Enrollment
pending ceremonies are capped per device key (3) as well as
globally (256). Identity-provider evaluation is recorded in
`ADDA_AUTH_ARCHITECTURE.md`.

Tests: new `test/auth-device-next.test.mjs` (logout-all isolation,
session list, activity metadata, redirect config) +
`config.test.mjs` + `devices.test.mjs` — 8 pass, 0 fail (embedded
PGlite). Expired/invalid-signature/wrong-issuer/audience, replay,
impersonation, refresh-reuse and rate-limit cases were already
covered by enrollment/session-concurrency/http tests at baseline
and remain green in the baseline run.

Remaining: real provider integration test, App Links domain,
passkey implementation, recovery ceremony — all BLOCKED on owner
provider selection/credentials and Muse 2 Android work.
Security: no weakening; account identity never derives from email
or client-supplied IDs. Deployment: `OIDC_REDIRECT_URI` is now a
required deployed-mode variable.

## MB12 — Device identity and multi-device security

Status: LOCALLY VERIFIED (backend); physical-device proof BLOCKED.

Same commit as MB11. Trusted-device listing now shows creation,
last-seen and key thumbprint; logout from individual devices
(existing revoke) and all devices (new) are both enforced in the
same transaction boundary as session resolution, so HTTP RPC,
refresh and worker dispatch all recheck revocation. Unregistered,
revoked, invalid-proof, cross-account, revocation-during-session,
concurrent-enrollment and MLS-removal scenarios were covered at
baseline (enrollment/devices/mls tests) and stay green.
Remaining: Android Keystore proof and second-device UX (Muse 2),
lost-device recovery ceremony review. Private keys never leave
devices; recovery must not restore history keys (documented).

Reviewer check first (MB11/MB12): logout-all isolation test,
provider claim re-assertion, and that `OIDC_REDIRECT_URI` is set in
any deployed-mode environment. Mocked/blocked: fixture OIDC
provider only; real provider, App Links, passkeys, recovery and
physical-device Keystore proof are blocked as above.

## MB13 — End-to-end encryption and MLS

Status: LOCALLY VERIFIED (delivery-service boundary); library
integration BLOCKED. Contract published first:
`docs/ADDA_MLS_CONTRACT.md` at `85b35f05c17b0e8a9a420639777343b65a6a9835`,
before the implementation commit. Implementation: migration 022
(commit blob storage, ciphersuite pin `0x0001`, last-resort flag,
credential thumbprint), `mls_commit_fetch` for offline epoch
catch-up, `mls_key_package_status` + stock/replenish signal,
last-resort claim semantics (reusable, flagged, non-last-resort
preferred), credential-thumbprint binding to the enrolled device
key. Flag `a05` stays default off and rejected outside lab.
Tests run: `mls-next.test.mjs` + `mls.test.mjs` + `flags.test.mjs`
— 12 pass, 0 fail (embedded PGlite, synthetic blobs).
Mocked/blocked: no MLS library integrated, blobs synthetic, no
test vectors/interop, Android binding supply chain and two-phone
tests blocked on Muse 2. Reviewer check first: epoch-race and
last-resort semantics, credential binding, `a05` off outside lab.

## MB14 — Messaging and multi-room synchronization

Status: LOCALLY VERIFIED. Contract published first at `4b679dee`.
Existing ordered/idempotent delivery, edits/deletes/reactions,
receipts, typing/presence, inbox and sync_all kept. Added backward
`history` pagination (seq cursor, join-floor redaction identical to
sync, rate-limited 60/min) and normative delivery semantics in
`ADDA_API_CONTRACT.md` (accepted != delivered, idempotency,
seq ordering, tombstones). Failure cases (retry after acceptance,
simultaneous sends, reconnect, cursor ahead, duplicate, removal,
restart) were covered at baseline; new history/idempotency test
run: 1 pass, 0 fail (embedded PGlite). Mocked/blocked: envelopes
synthetic, no MLS send path; WebSocket transport does not exist
(long-poll sync_all is the transport) — a deployed push/WS
transport is future work, not claimed. Reviewer check first:
join-floor redaction parity between history and sync.

## MB15 — Database reliability

Status: LOCALLY VERIFIED (embedded); real-PostgreSQL verification
remains CI-only and is not claimed from local runs. Migration 023
retention indexes, bounded pool configuration, and
`cleanup.mjs` retention sweeps wired into the worker tick
(expired invites/key packages/welcomes, 30-day ended sessions,
90-day stale push tokens, expired attachments; never events or
membership). Migration/backup/restore/rollback documented in
`ADDA_STAGING.md`. Tests run: `cleanup-next.test.mjs` +
`workers.test.mjs` — 2 pass, 0 fail. Mocked/blocked: no local
real-PostgreSQL instance; backup/restore drill skipped locally
as at baseline. Reviewer check first: cleanup batch bounds and
that no live row class is deletable.

## MB16 — Attachment infrastructure

Status: LOCALLY VERIFIED (authorization layer); object-storage
provider BLOCKED. Contract published at `4b679dee`. Migration 024:
digest column, expanded kinds (video/audio/document), one-time
download grants stored hashed and bound to attachment+account+
device (5-minute expiry). Completion now requires the SHA-256
digest and must match the reserved digest — metadata alone never
marks an attachment ready. Pending-reservation cap (50/account)
added beside the existing quota. Existing synthetic chunked
transfer (resumable, checksum, range, cancel, sweep) unchanged.
Tests run: attachments-next + availability-attachments + transfer
— 6 pass, 0 fail. Mocked/blocked: no object-storage provider, no
byte-serving endpoint; clients must encrypt before upload once
CP02 passes and the store must never receive plaintext keys.
Reviewer check first: grant binding/replay and digest mismatch.

## MB17 — Notifications

Status: LOCALLY VERIFIED (dispatcher); real provider delivery
BLOCKED. `notifications.mjs`: content-free wake-up payloads
(kind + dedup key only), dedup, muted-conversation suppression,
expired-token accounting, bounded exponential retry. Important
finding recorded in code: push tokens are stored hashed, which no
provider can dispatch to — real delivery requires a sealed token
vault (encrypted at rest, decrypted only in the provider adapter)
plus owner FCM/APNs credentials. Tests run with a synthetic
provider (labelled): notifications-next + push-tokens — 2 pass,
0 fail. Reviewer check first: payload content-freedom and the
token-vault prerequisite before any provider work.

## MB18 — Scheduled messages and meetups

Status: LOCALLY VERIFIED. Contract published at `4b679dee`.
Meetups: migration 025 (standalone meetups, title/location,
RSVP table), create/list/rsvp/cancel ops under flag `b05`,
group-only, location member-only, creator/owner cancel, cancelled
meetups reject RSVPs, 1-year horizon. Scheduled messages: 1-year
horizon, 100 pending cap per account (idempotent retry exempt),
bounded list; existing atomic dispatch, restart recovery,
authorization revalidation at dispatch and bounded retries kept.
Encrypted scheduled payloads remain opaque envelopes; the backend
never sees plaintext. Tests run: meetups-next + scheduled + polls
— 8 pass, 0 fail. Mocked/blocked: no reminder/OS-alarm delivery
claim; timezone input is client-side ISO with UTC persistence.
Reviewer check first: location privacy for non-members.

## MB19 — Voice and video call infrastructure

Status: LOCALLY VERIFIED (signalling); media BLOCKED. Contract
published at `4b679dee`. `call_signal`/`call_signal_poll`/
`call_reconnect` ops under flag `b03`: opaque SDP/ICE payloads
(≤16 KiB, queue ≤200/call, rate-limited), parties only, offer from
caller / answer from callee, accepted→connecting→connected and
connected↔reconnecting transitions, busy/timeout/decline/cancel/
hangup and revocation disconnect from baseline. TURN credential
minting existed (MB08). Tests run: calls-next + call-service +
calls — 4 pass, 0 fail. Mocked/blocked: signalling is in-memory
(single process), no SDP/ICE media, NAT traversal or TURN relay
tested; TURN provider (Cloudflare TURN starter vs self-hosted
coturn) is an owner choice. Reviewer check first: party-only
signal authorization.

## MB20 — Performance and scale

Status: LOCALLY VERIFIED (embedded fixture); capacity BLOCKED on
real-PostgreSQL staging. Measured synthetic loopback runs
(2026-12-22): 25 clients/20 s send p50 14.1 ms p95 56.4 p99 82.4,
0 errors; 50 clients/20 s send p50 418.9 p95 525.9 p99 572.1,
0 errors, RSS 490→591 MB. The jump is embedded-PGlite
serialization, recorded in `docs/LOAD_PLAN.md` with the required
real-PostgreSQL rerun matrix (25/50/100/250/500). No claim that
inexpensive hosting supports 500 simultaneous users. Reviewer
check first: that no capacity claim is made from embedded numbers.

## MB21 — Deployment and infrastructure

Status: IMPLEMENTED (templates); staging host BLOCKED (no host,
no purchase, nothing deployed). Fail-closed `server.mjs`
entrypoint (loopback behind TLS proxy, readiness gate, worker
tick, graceful shutdown), `/readyz`, reproducible Dockerfile
(non-root, healthcheck), compose app profile, env/backup/rollback
docs in `ADDA_STAGING.md`. Verified locally: syntax checks pass
and lab mode refuses to start (exit 2). Docker unavailable here,
so image/compose are not a verified run. Reviewer check first:
config fail-closed behaviour and loopback-only bind.

## MB22 — Security audit

Status: LOCALLY VERIFIED. Defensive review of owned backend code
against `SECURITY_AUDIT.md` findings and the new MB11–MB21 surface.
Confirmed issues fixed with regression tests
(`security-next.test.mjs`): block required friendship (group
co-members/strangers could not be blocked) — now any existing
account, idempotent; unknown-field tolerance on prototype RPC ops
— exact-field allowlists in `rpc.mjs`; availability quietStart
without quietEnd silently accepted — pair required; saved-list
unbounded — LIMIT 200. Earlier audit items verified already fixed
in integration: rate limiting, read-receipt privacy, saved
join-floor, availability block filtering + logout clearing, call
busy race, attachment quota serialization. Secret scan of owned
backend/docs: no committed secrets found. `npm audit` could not
run (registry policy denied the audit endpoint) — dependency
vulnerability status is therefore unverified here, not clean.
Tests run: security-next + availability-attachments + group —
5 pass, 0 fail. Remaining risks: in-memory call/presence state
(single process), hashed push tokens (vault required), fixture
OIDC only, MLS library unintegrated, no WebSocket transport,
metadata visibility documented in the MLS contract. Reviewer
check first: block semantics change and RPC field allowlists
against the Dart client.

## Milestone table (updated per checkpoint)

| ID | Status | Notes |
|---|---|---|
| MB11 auth | LOCALLY VERIFIED / external BLOCKED | provider credentials needed |
| MB12 devices | LOCALLY VERIFIED / device proof BLOCKED | Muse 2 Keystore |
| MB13 MLS | LOCALLY VERIFIED / library BLOCKED | contract 85b35f05, impl commit below |
| MB14 sync | LOCALLY VERIFIED | history + semantics | |
| MB15 database | LOCALLY VERIFIED / real PG CI-only | cleanup + indexes | |
| MB16 attachments | LOCALLY VERIFIED / storage BLOCKED | grants + digest | |
| MB17 notifications | LOCALLY VERIFIED / provider BLOCKED | dispatcher + vault note | |
| MB18 scheduled/meetups | LOCALLY VERIFIED | meetups + caps | |
| MB19 calls | LOCALLY VERIFIED / media BLOCKED | signalling only | |
| MB20 performance | LOCALLY VERIFIED (embedded) / capacity BLOCKED | 25/50 measured | |
| MB21 deployment | IMPLEMENTED / host BLOCKED | entrypoint + image template | |
| MB22 security audit | LOCALLY VERIFIED | fixes below, audit endpoint blocked | |

Progress: backend 86/100 at marathon end; this assignment's
progress is reported per checkpoint in the handover, backend vs
overall Alpha 1+2 separately. No PRODUCTION READY claim is made.

## Final handover (MB11–MB22)

Branch: `muse/adda-backend-next` (only branch touched; no merge
to main or integration). Commits: MB11/MB12 `889f1199` (predates
prefix rule), MB13 contract `85b35f05`, MB13 impl `fed39221`,
MB14 contract `4b679dee`, MB14 `8c803d6d`, MB15 `51e34f2a`,
MB16 `fe71778e`, MB17 `9d3f9f21`, MB18 `c5a8894b`,
MB19+MB20+MB21 batched `f1b3a2b6` (one commit for three
milestones, per batched-push instruction), MB22 final commit
below. API contract: `docs/ADDA_API_CONTRACT.md`; MLS contract:
`docs/ADDA_MLS_CONTRACT.md`. Migrations 021–025 additive, applied
in order by `migrate()`; rollback by reverting commits and, on
disposable databases only, dropping new tables/columns. Staging:
see `docs/ADDA_STAGING.md` (fail-closed entrypoint, image
template, loopback only, nothing deployed).

Complete test summary: baseline 85 tests, 83 pass, 0 fail,
2 skipped. Final full network suite (embedded PGlite, this
machine): **96 tests, 94 pass, 0 fail, 2 skipped** (backup/restore
needs real PostgreSQL; one gated Dart/delivery scenario), 351 s.
Per-milestone targeted runs are recorded in each section above;
no test is claimed that was not run. Real-PostgreSQL, device,
provider and CI verification are not claimed from local runs.

Progress: **backend 90/100** (from 86), **overall Alpha 1+2
78/100** (from 75). Remaining gates are external: real IdP
selection/credentials + App Links, MLS library/Android binding
supply chain + two-phone tests, Muse 2 Android wiring of new ops,
object-store/push/TURN providers + push-token vault, staging host
+ real-PostgreSQL load runs, independent review. Known bugs: none
confirmed open in owned backend tests; in-memory call/presence
state does not survive restart or scale past one process.
Recommended next integration: ChatGPT review of this branch,
then Muse 2 contract adoption (logout_all, sessions_list,
history, meetups, call_signal), then provider/MLS spikes.
Recommended next assignment: provisioned two-device sign-in and
removal test with synthetic content, per the integration review.
