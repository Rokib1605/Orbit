# Adda architecture — high architecture, comfortable UX

Date: 2026-12-25. Owners: Muse 1 architecture/backend/security/
integration, Muse 2 Android. Companion docs: `ADDA_COOPERATION_PLAN.md`,
`ADDA_API_CONTRACT.md`, `ADDA_MLS_CONTRACT.md`, `ROADMAP.md` (56
features, CP01–CP20 + G/X gates), `ADDA_DEVELOPMENT_PLAN.md`.

## Product shape

Friendship-first private messenger for close friends in Bangladesh.
Android first, English + Bangla, entry-level phones, restricted data.
Five destinations (Chats, Live, Moments, Spaces, Profile), direct and
group chats equal, meetups/polls/scheduled messages as first-class
social coordination, playful layer (Surprise Room, Split & Settle,
Promise Pact, Bluff Meter as group-vote game) without dating/couple
defaults, public scores, biometrics or honesty inference.

## Client layers (Muse 2, `apps/mobile`, Flutter + Riverpod)

1. **Presentation**: midnight/panels/mint/lilac/gold design system,
   Space Grotesk + DM Sans + Bengali fallback, 360×720 baseline,
   large-text/reduced-motion/screen-reader support, contextual Magic
   actions instead of a 56-button grid.
2. **Local state**: offline-first store, drafts + outbox with stable
   client message IDs, unread/search/back-position preservation,
   failed sends retain text, cursor-based incremental sync.
3. **Crypto boundary**: MLS client (OpenMLS primary candidate) behind
   flag `a05`; device private keys in Android Keystore, never sent to
   backend; encrypted local store gate CP02. No custom cryptography,
   no plaintext fallback, no silent downgrade.
4. **Transport**: contract ops over authenticated RPC/long-poll today;
   WebSocket is a future transport, not a correctness dependency.
   Push is a wake-up hint with content-free payloads, never proof of
   delivery.

## Backend services (Muse 1, `services/network`)

Modular Node services, one deployable process at 500-user scale,
boundaries kept clean so services can split later without rewrite:

- **Identity/session**: OIDC + PKCE abstraction, server-side token
  verification (iss/aud/exp/nonce), refresh rotation + reuse
  detection, `sessions_list`, `logout_all`, per-device revocation
  enforced across HTTP, long-poll and workers. Self-hosted IdP
  direction: Zitadel or Logto (owner choice pending; fixture only
  until credentials/App Links exist).
- **Devices**: stable server records, proof-of-possession, approval,
  activity/thumbprint, lost-device revocation that also suspends MLS
  group membership pending rekey.
- **MLS coordination (not crypto)**: key-package registry/lifecycle,
  commit-blob storage + `mls_commit_fetch` for offline members,
  welcome queue, epoch race handling, ciphersuite pin `0x0001`,
  credential-thumbprint binding. Backend never holds decryption keys
  or plaintext; metadata visibility documented in MLS contract.
- **Messaging/sync**: per-conversation ordered events, idempotent
  submission, durable cursors, backward `history` pagination with
  join-floor redaction parity, explicit sent/accepted/delivered/read/
  failed/deleted semantics (accepted ≠ delivered).
- **Attachments**: manifest + digest-bound completion, one-time
  download grants bound to account+attachment, quotas, resumable
  chunked transfer; media encrypted client-side before upload in
  encrypted conversations; object-store provider pending (owner).
- **Notifications**: provider-independent dispatcher, dedup, mute/
  quiet-hours (Asia/Dhaka), retry; push tokens need a sealed vault
  (currently hashed — provider dispatch blocked until vault + FCM/
  APNs credentials).
- **Scheduled/meetups/polls**: durable DB-backed scheduling, UTC
  persistence + named time zones, re-authorisation at dispatch,
  idempotent execution; meetup location privacy by membership.
- **Calls**: WebRTC signalling only today (offer/answer/ICE, busy/
  timeout/reconnect, party-only authorisation, in-memory state).
  Media/NAT/TURN untested; TURN host is an owner decision. Signalling
  success is never reported as working calls.
- **Workers/presence/availability**: sweeps, reminders planner,
  bounded metrics cardinality, privacy-preserving logs (no content).

## Data layer

PostgreSQL is the production target: referential integrity, unique
constraints for idempotency, indexes for inbox/history, bounded pools,
additive migrations (021–025 latest) under advisory lock, retention
cleanup that never deletes live rows. Embedded PGlite tests prove
logic, **not** PostgreSQL compatibility or capacity; real-PostgreSQL
CI/local runs and backup/restore drills are explicit gates. Measured
embedded load (25 clients p95 56 ms; 50 clients p95 526 ms, PGlite
serialisation bottleneck) makes no 500-simultaneous-user claim.

## Sync and ordering invariants

Stable event IDs, per-conversation sequence (not timestamps) for
ordering, client retry after server acceptance is duplicate-safe,
reconnect resumes from durable cursor, removed members get no stale
access, history and sync apply identical redaction. Two-device
convergence after reordered events/retries is the CP03 evidence bar.

## Security gates (real-user features stay off until passed)

CP02 audited MLS + pairing + encrypted local store; real IdP tested
end-to-end; device revocation proven on physical devices; attachment
grant replay tests; dependency audit clean or risks accepted by
owner; independent review before public release (currently missing —
see cooperation plan risk note). Secrets never committed; RPC exact-
field allowlists; rate limits; content out of logs and push payloads.

## Deployment and scaling path

Fail-closed staging entrypoint, loopback behind Caddy TLS template,
explicit `ADDA_MIGRATE=1`, `/readyz`, structured logs, restart policy,
backup/restore/rollback documented in `ADDA_STAGING.md`. Docker/
compose are templates until verified on a host. Initial target ~500
registered users on modest VPS (owner-approved purchase/host pending);
scale by measuring first — connection pool, snapshot bandwidth,
worker queue depth — then split services/Redis/WebSocket only when
evidence demands it. No public deployment without owner approval.

## Observability

Health/readiness endpoints, bounded-cardinality RPC metrics, worker
health, error rates without message content, load matrix (25/50/100/
250/500 concurrent, synthetic only) rerun on real PostgreSQL before
any capacity statement.
