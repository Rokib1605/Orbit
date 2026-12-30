# Adda — full-product acceptance register (2026-12-26)

Source of truth: [original ROADMAP](../ROADMAP.md), [development plan](ADDA_DEVELOPMENT_PLAN.md), original product contracts. This register preserves, rather than replaces, them. Alpha 1+2 are foundation milestones, **not** the complete 56-feature product. No percentage for the entire product is justified until the feature-by-feature evidence review is completed. Do not drop features to make a deadline or call a synthetic fixture a production feature.

## Evidence policy and assignments

- P = partial implementation/evidence; B = known release blocker; U = independent full-feature acceptance not yet established (not a claim that source code is absent). A = accepted only with reviewed implementation, real dependencies, automated and applicable physical-device evidence, privacy/negative tests and approved release flag. No A is assigned by this initial register.
- Muse 1 coordinates backend, secure integration and provider/MLS work; Muse 2 owns Android, physical acceptance tooling, accessibility and UI. ChatGPT independently reviews and integrates. Both work against the latest verified candidate; separate scoped branches and PRs, no force-push/main merge/deployment from this register. Muse 1 can communicate this register directly to Muse 2. Preserve every original feature ID. Audit latest branches before starting another implementation; don't repeat existing work, and never overwrite unreviewed concurrent changes.
- First remove shared critical blockers: real issuer/account enrollment and recovery, reviewed MLS and encrypted device-local store; object storage and content-free push, WebRTC/TURN/media; real PostgreSQL/restore, production image, deployment and owner-approved credentials; physical phones. Advanced features may be developed concurrently against versioned contracts, but must remain disabled outside approved testing until their real dependencies pass. No plaintext fallback, synthetic provider, fabricated AI result or simulated device replaces acceptance.
- Every closing PR must record code SHA, test commands, CI run, negative privacy cases, evidence across devices, observed failure/recovery, migration/rollback and release flag. Update the register with links; statuses cannot advance based solely on number of commits or tests.

## Core acceptance

| ID | Original capability | Initial status | Evidence to close |
|---|---|---|---|
| C01 | Identity, devices, requests, blocks | B | Provisioned real OIDC, signed physical device enrollment, second device, recovery, revocation, refresh reuse and blocked-user isolation. |
| C02 | Messaging, edits, replies, receipts, reactions, offline | P | Two physical devices converge with retries, reordered deliveries, multiple rooms, revoked membership and no duplicate send; CP02 first. |
| C03 | Encrypted media | B | Actual encrypted resumable upload/download, interruptions, authorized grants, digest, size limits, removal/expiry and provider evidence. |
| C04 | Calls | B | Physical WebRTC audio/video, media permissions and muted join, decline, reconnect, NAT/TURN failure, no surprise recording. |
| C05 | Delivery workers | P | Durable scheduled/reminder/push dispatch, retry, dedup, failure, quiet/mute, restart and OS settings. Actual content-free provider delivery. |
| C06 | Local search | U | Search permitted local encrypted data, updates and deletion, Bangla/English, offline and revoked data exclusion. |
| C07 | Privacy controls and navigation | P | Consent, requests, block, removal, five destinations, accessible settings and real identity/device boundaries. |

## Feature register — all F01–F56

| Feature | Name | Original gate | Status | Representative acceptance (in addition to roadmap) |
|---|---|---|---|---|
| F01 | Live Thoughts | CP07–08 | U | Mutual opt-in, expiry, interruption and withdrawal. |
| F02 | Invisible Call | CP09–11 | U | Actual call media, both-party consent and privacy; muted join and leave. |
| F03 | Double Lock | CP07–08 | U | Explicit mutual lock, revocation, expiry, no unauthorized content. |
| F04 | Live Voice Messages | CP09–11 | U | Consent, interrupted recording/transfer, delivery and recovery. |
| F05 | Friendship Memory Engine | CP14–15 | U | Consent, verifiable source links, correction and deletion propagation. |
| F06 | Ghost Messages | CP12–13 | U | Correct conditions and expiry, no disclosure via notifications/cache. |
| F07 | Parallel Chat | CP07–08 | U | Independent thread state, concurrent messages, resume, revoke. |
| F08 | Teleport | CP09–11 | U | Actual connection, consent, weak-network recovery and leave. |
| F09 | Social Battery | CP06 | U | Quiet settings respected, consent and overrides. |
| F10 | Friendship Universe | CP12–13 | U | Consent, visibility controls, updates and deletion. |
| F11 | Message Time Travel | CP14–15 | U | Authorized historic source, deletion propagation, correct time ordering. |
| F12 | Blind Typing | CP07–08 | U | Explicit opt-in, expiry, resume and revocation. |
| F13 | Message Layers | CP07–08 | U | Correct layer permissions, invalid branch and resume. |
| F14 | Live Reactions | CP12–13 | U | Real updates, preview consent, withdrawal and reconnect. |
| F15 | Friendship Wrapped | CP14–15 | U | Allowed data only, traceable sources, opt-out and deletion. |
| F16 | Digital Touch | CP09–11 | U | Both-party consent, cancellation, denied permission and no unexpected effect. |
| F17 | Parallel Watching | CP09–11 | U | Synchronized permitted content, join/leave, seeking and weak network. |
| F18 | Secret Mutual Wishes | CP12–13 | U | Only mutual matches disclosed, withdrawal and no side-channel leak. |
| F19 | Interactive Messages | CP07–08 | U | Valid branches, participant authorization, idempotent actions. |
| F20 | Mood-Based Chat | CP12–13 | U | User consent and appearance overrides, accessibility. |
| F21 | Instant Group Decisions | CP06 | P | Actual vote to plan conversion; race, membership, idempotency, quiet settings. |
| F22 | Message Teleportation | CP16–17 | U | Verified paired laptop, draft handover, disconnect and revoke. |
| F23 | Personalized AI Memory Search | CP14–15 | U | Opt-in real search, reliable source links, no fabricated results, deletion and language checks. |
| F24 | Friendship Vault | CP16–17 | B | Audited two-key recovery and encrypted storage, restore/revocation. |
| F25 | Live Translation | CP14–15 | U | Actual translation, consent, Bangla/English quality, failure, original retained. |
| F26 | Meetup Alerts | CP05 | P | Asia/Dhaka, 30-minute notification and 10-minute alarm, cancel/reschedule/late join/reboot/denied permissions. OS delivery best effort. |
| F27 | Same Minute | G02 | U | Four concurrent clips, consent, real transfer and withdrawal. |
| F28 | Adda Switch | G02 | U | Private threshold, access isolation and partial participation. |
| F29 | Sound Tables | G02 | U | Isolated audio, consent, join/leave and concurrent sessions. |
| F30 | Since You Left | G01 | U | Confirmed changes only, authorization, updates and deletion. |
| F31 | Fair Meet | G01 | U | Compare worst journeys, manual inputs, location privacy and denial. |
| F32 | Claim & Cover | G01 | U | Explicit takeover acceptance, no race or duplicate ownership. |
| F33 | Inside Joke Dictionary | G03 | U | Consent, attribution, withdrawal and privacy. |
| F34 | Pass the Mic | G03 | U | Partial participation, consent, withdrawal and session-only results. |
| F35 | Who Said It? | G03 | U | Consent, withdrawal, partial participation, session-only results. |
| F36 | Home Circle | G01 | U | Voluntary check-ins only, no tracking, withdrawal and failure. |
| F37 | Multiverse | X03 | U | Synchronized camera changes, permission and recovery. |
| F38 | Mystery Mode | X01 | U | Budget conflicts, consent, disclosure and cancellation. |
| F39 | Favour Loop | X01 | U | Circular approvals, withdrawal and state consistency. |
| F40 | Time Shield | X03 | U | Timestamp-safe spoilers, visibility/reveal and clock variance. |
| F41 | Fusion | X04 | U | Screen calibration, drift measurement, unsupported-device behavior. |
| F42 | Nearby Mesh | X04 | U | Offline relay privacy, authorization, battery, retry and unsupported modes. |
| F43 | Surprise Room | X01 | U | Hidden membership, authorized reveal, consent and cancellation. |
| F44 | Date Keeper | X01 | U | Birthday visibility, time zone, consent and deletion. |
| F45 | Split & Settle | X01 | U | Integer currency balancing, rounding, conflicts; no money movement. |
| F46 | Daily Echo | X02 | U | Unlock only submitted answers, privacy and late participation. |
| F47 | Focus Orbit | X02 | U | Quiet timers, cancellation, denied alarms and clock changes. |
| F48 | Perfect Group Shot | X04 | U | Opt-in on-device merging, photo privacy, failure and unsupported devices. |
| F49 | Moment Pool | X02 | U | Consent, upload window, actual media and withdrawal. |
| F50 | Promise Pact | X01 | U | Commitments, consent, changes, cancellation and conflict. |
| F51 | Sky Clock | X02 | U | Manual sunset override, time zone and denied location. |
| F52 | Need Help Now | X05 | U | Opt-in contacts, accidental activation, cancel, actual delivery failure/no response; never promise guaranteed help or replace emergency services. |
| F53 | Fair Draw | X01 | U | Verifiable draw, eligible roster, duplicate/retry and reveal. |
| F54 | Borrow Board | X01 | U | Returns, conflicting reservations/ownership, permissions. |
| F55 | Pulse | X02 | U | Daily limits, consent, withdrawal and no private push. |
| F56 | Bluff Meter | X03 | U | Game vote counts/reveal, consent and session-only results, no lie inference/biometrics. |

## Cross-cutting gates (not optional)

CP01–CP20, G01–G03 and X01–X05 retain their original dependency order and exact scenario requirements (see roadmap). CP18–20 repeated before any release: physical-device matrix; no critical/high security defects; real backup/restore, rollback, resource/error monitoring, dependency/supply-chain review, signed build and owner signoff. At least five friends participate in pilot; at least four independently start a chat, find a group plan and mute. Any private content visible to a removed member or duplicate send blocks release. English + Bangla, Android first, five destinations Chats/Live/Moments/Spaces/Profile; contextual Magic actions, visible composer, minimum 48-unit targets/16-unit text, 360×720, screen reader/large text/reduced motion tests. Paired web is required at CP16–17. Unsupported or unfinished features remain gated, never silently represented as production functionality.

Capacity: initial target 500 users. Specify concurrency, workload, duration, CPU/RAM/DB limits, provider conditions and measured failures/latencies; require realistic mixed load, reconnect storm and longer soak with no unacceptable errors, recovery/restore and security limits intact. Neither embedded smoke nor one pure messaging run is proof of production capacity.

Owner must authorize provider/hosting/domain/signing and real deployment; no purchase or deployment made here. Keep credentials out of Git, reports and test data. Production readiness is blocked pending these gates, irrespective of the Alpha implementation score.
