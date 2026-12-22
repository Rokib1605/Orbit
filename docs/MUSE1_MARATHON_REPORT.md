# Muse 1 — Adda Backend Marathon Report

Branch: `muse/adda-backend-marathon`, created from reviewed integration
`codex/alpha1-android-integration` at `6b6f6b32d19a27cebc072249ef5d8aa9aebbf980`.
Backend only (`services/network/**`, backend scripts, own docs). Muse 2 owns
`apps/mobile`. No merge to main, no public deployment, synthetic data and
loopback testing only. Real messaging/media stay disabled until CP02 gates pass.

## Checkpoint 0 — Corrected reapply of sweeps/metrics/concurrent test

ChatGPT reviewed `0eca6740` on `muse/backend-a06-multiroom`; its fixes were
already integrated at `6b6f6b32`. This checkpoint reapplies the two later
improvements on top of that baseline, with review corrections, without
overwriting ChatGPT's multi-room, unread-privacy (migration 017),
authentication or worker-reliability fixes.

Changes:

- `services/network/rpc.mjs` — bounded-cardinality RPC metrics.
  `handler.metrics()` returns per-operation/outcome counters for known
  operations only; unknown operation names (including non-strings and
  attacker-chosen long names) collapse into one fixed
  `unknown:<code>` counter, so the map cannot grow without limit.
- `services/network/presence.mjs` — `presenceService.sweep()` removes
  expired per-device online and typing entries and prunes empty maps.
- `services/network/availability.mjs` — `sweep()` removes expired entries.
- `services/network/calls.mjs` — existing internal sweep now exported and
  returns the removed count; ended calls are deleted after ring deadline
  + 300 s retention.
- `services/network/workers.mjs` — `workers({..., sweeps})`; `runOnce()`
  runs sweeps each tick and reports `swept`.
- `services/network/sessions.mjs` — wires presence/calls/availability
  sweeps into the worker tick.
- `services/network/test/sweeps-metrics.test.mjs` — regression tests:
  unknown-op grouping, expired presence cleanup, typing cleanup,
  availability cleanup, ended-call cleanup, worker-tick swept count.
- `services/network/test/concurrent.test.mjs` — description corrected:
  40 messages from 4 accounts sent in parallel; sequence numbers gapless
  1..40, sync returns 40 events.

Tests (embedded PGlite, this machine, 2026-12-22): complete available
network regression suite run per file: **62 pass, 0 fail, 2 skipped**
(backup/restore needs real PostgreSQL; one delivery test is gated).
Enrollment tests initially failed locally only because `jose` /
`openid-client` were absent from this partial checkout; after installing
them locally (not committed) all 9 enrollment/enrollment-lab tests pass.
No real-PostgreSQL, device, or CI verification is claimed from this run.

API changes for Muse 2: none. Metrics are server-internal; worker
`runOnce()` result gains a `swept` count (additive).

Migration/rollback: no migration. Revert this commit to roll back.

Remaining priorities: MB01 encryption foundations, MB02 authentication,
MB06 staging readiness first (per owner priority), then MB03–MB05,
MB07–MB10 as independent work allows.

## MB01 — A05 encryption coordination (partial, gated)

Implemented: migration `018-mls-coordination.sql`, `services/network/mls.mjs`
(key-package register/claim-once/expiry, group epoch 0, commit epoch/roster/
replay/concurrent-conflict validation, removal + revocation rekey queue with
group suspension, fail-closed `assertSendAllowed`), RPC ops behind flag `a05`
**default off**, device-revocation hook in `sessions.mjs`, contract doc
`docs/ADDA_MLS_COORDINATION.md` including the secure local-storage contract
for Muse 2. Tests `test/mls.test.mjs` + `test/flags.test.mjs`: 6 pass, 0 fail
(embedded PGlite). No cryptography implemented or claimed; opaque synthetic
blobs only. Blocked/open: reviewed MLS library selection/integration,
welcome delivery, credential binding, test vectors, external review.
Real messaging remains disabled. Rollback: revert commit; migration 018 is
additive (drop `orbit_mls_*` tables to fully roll back a disposable DB).

## MB06 — A09 staging readiness (templates + validation, not deployed)

Implemented: `services/network/config.mjs` (fail-closed env validation,
privacy-preserving `logLine`, `readiness()`), `docs/ADDA_STAGING.md`
(config, disposable compose staging, health/readiness, limits,
backup/restore rehearsal, rollback, monitoring),
`docs/staging/docker-compose.yml` + `Caddyfile.template`,
`scripts/staging-smoke.mjs`. Tests `test/config.test.mjs`: 3 pass.
Not verified: Docker unavailable on this machine (compose is a template),
no hosting purchased, nothing deployed, 500-user capacity not measured.

## MB02 — A03 authentication (contract + concurrency tests, provider blocked)

Existing signed device approval/OIDC enrollment already covers duplicate
enrollment and concurrent approval (enrollment tests). Added:
`docs/ADDA_AUTH_ARCHITECTURE.md` (verified provider config contract,
passkey + recovery architecture, Android Keystore contract) and
`test/session-concurrency.test.mjs` (parallel refresh rotation/reuse,
revoked-device rotation) — 2 pass. Blocked: real provider selection and
credentials, App Links domain, physical-device proof. No real-provider
verification simulated.

## MB04 — A07 media/notifications foundation (synthetic, gated)

`services/network/transfer.mjs`: provider-independent resumable chunked
upload (missing-chunk status, idempotent chunk retry, SHA-256 completion
check, size cap), range download, cancel, orphan sweep; content-free
notification queue with dedup and revocation. Tests
`test/transfer.test.mjs`: 2 pass. Real object storage/push provider and
encrypted attachment handling wait for CP02 + provider selection.

## MB03/MB05 — reliability + workers

MB03: existing multi-room sync/inbox/blocked/unread-privacy coverage kept;
added RPC rate-limit regression (typing_set 30/min, metrics counted).
Real-PostgreSQL concurrency still CI-only (skipped locally).
MB05: `deferForQuietHours` (Asia/Dhaka), worker `health()` queue depths;
existing atomic scheduled dispatch/reminder claim tests unchanged and
passing. Tests in `test/marathon-mb.test.mjs` (+ polls/reminders/workers
regression): 11 pass in that run.

## MB07/MB08 — poll-to-meetup, TURN foundation

MB07: migration `019-meetups.sql`, `polls.convert` (closed poll, winning
option, creator/owner, idempotent) + RPC `poll_convert`.
MB08: `services/network/turn.mjs` short-lived TURN REST credentials +
verification behind a provider interface. No media/SDP/ICE; actual calls
unverified without end-to-end media and physical devices. Voice-note
transfer lifecycle reuses MB04 chunked transfer with kind=voice manifest.

## MB10 — Phase 3 preparation (flags only, gated)

Phase 3 features registered default-off with no ops
(`p3_double_lock/parallel_chat/ghost/vault/memory/fair_meet`);
`docs/ADDA_PHASE3_FOUNDATIONS.md` records prerequisites and honest
limits. Nothing implemented as product behavior.

## MB09 — Alpha 2 backend verification

Five-account fixture re-run OK (Bangla/English/emoji, inbox unread).
Full network suite re-run per file at marathon end; results appended
below. Backup/restore and real-PostgreSQL concurrency remain skipped
locally (need real PostgreSQL/CI). Authorization/privacy boundaries
covered by existing + new tests; no regressions accepted silently.

Final suite (2026-12-22, embedded PGlite, per-file): **76 pass, 0 fail,
2 skipped of 78** (backup/restore needs real PostgreSQL; one gated
delivery test). One initial failure was the migration-version assertion
in delivery.test.mjs, updated from 17 to 19 for migrations 018/019 and
re-run green (8 pass, 1 skipped). Commits: checkpoint0 bb6a9cac,
MB01 8fe5006f, MB06 f403fb03, MB02 621f8861, MB04 f18c57b5,
MB03/MB05 dd531b06, MB07/MB08 bebfeae6, MB09/MB10 f2012190.
CI links: none claimed; ChatGPT to verify in CI. API changes for
Muse 2: additive RPCs mls_* (a05 default off), poll_convert; worker
runOnce gains `swept`; health() internal. Migrations 018/019 additive;
rollback by reverting commits (drop orbit_mls_*/orbit_meetups on
disposable DBs). Remaining: MLS library selection/integration, real
IdP, staging host + real-PostgreSQL verification, push/object-store/
TURN providers, physical-device and two-phone acceptance.

## Continuation after marathon report

- MLS welcome delivery queue (migration 020, `mls_welcome_queue/claim`,
  a05 default off): member queues opaque welcome, target device claims
  exactly once before 7-day expiry. Tests: mls.test.mjs 4 pass.
- Load smoke (synthetic, loopback, embedded PGlite, 32 clients, 30 s):
  534 requests per op, zero errors, zero rate-limited; send p50 410 ms,
  p95 731 ms, p99 1178 ms; RSS 475→569 MB. Embedded single-process DB
  dominates latency; this is NOT capacity evidence for 500 users.
  Real-PostgreSQL staging measurement still required.
- Security-audit leftovers: refresh-endpoint throttle (30/min/address,
  loopback lab) and muteUntil bounded to ≤366 days. http+chat-controls
  tests 3 pass.
