# Adda network RPC security audit

Scope: `services/network/*.mjs` (rpc, http, sessions, delivery,
relationships, polls, presence, scheduled, chat-controls, calls,
availability, attachments) at the local hardening tree, 2026-12-21.
Static review only; no repo files modified, nothing pushed.
Context: loopback/synthetic prototype, real content disabled pending
CP02 encryption + provider/device proof. Severities assume eventual
public deployment; several items are "fix before exposure", not
live vulnerabilities today.

## Strengths (keep)

- Every RPC op resolves the access token inside the DB transaction
  (`resolve`), rechecking device revocation per request; no op
  accepts an acting-account field.
- Tokens: 256-bit random, SHA-256 hashed at rest, 10-min access,
  24-h family, refresh rotation with reuse killing the family.
- Delivery: room row locks, revision checks, join floor on sync
  (pre-join content/target IDs hidden), author-only edit/delete,
  idempotent clientId with conflict detection.
- HTTP adapter: loopback-only bind, Host/Origin rejection (DNS
  rebinding), 64 KiB body cap, strict content-type, no-store/nosniff,
  error bodies carry only a code (no stacks/queries/content).
- Invite codes: 256-bit, hashed, 10-min expiry, single-use,
  block/cancel invalidation, 12 outstanding cap.
- Scheduled dispatch: atomic claim/gate, original account/device/
  membership/revision verified, opaque envelope only.

## Top findings (prioritized)

### P1 — No rate limiting anywhere
Only caps are invite count (12), HTTP body (64 KiB) and sync page
(100). `send`, `sync`, `typing_set`, `room_state`, `call_invite`,
`accept` (invite-code guessing is infeasible at 256-bit, but
endpoint hammering is free), `poll_vote`, `schedule`,
`attachment_reserve` and `/v1/session/refresh` have no per-account,
per-device or per-IP throttle, and no concurrency cap. A single
authenticated client can flood a room (each send takes the room
`FOR UPDATE` lock, serializing everyone — lock-contention DoS),
spin `room_state` (see P5), or churn DB transactions.
Fix: token buckets per account+device per op class (send, typing,
sync, call, refresh) in rpc/http layer; 429 code already exists
(`invite_limit` pattern). Add per-room send cap.

### P1 — Read-receipt privacy preference not enforced
`chat_pref_set` stores `readReceipts`, but `delivery.sync` always
returns all active members' receipts and `read` always records.
A user who disables read receipts still broadcasts read progress.
Fix: in `sync`, omit receipts of members whose pref is false; in
`read`, skip recording (or record privately) when disabled.

### P1 — Saved messages bypass join floor (existence oracle + leak)
`chat-controls.save` checks only that the event exists in the room,
not `seq > joined_after` and not deleted status. A member who
joined later can probe/save pre-join event IDs and `saved_list`
then returns room/eventId/savedAt for content sync deliberately
hides. Same class: `attachment_list` returns all ready attachments
in the room with no join-floor filter.
Fix: apply `seq > joined_after` and not-deleted checks in `save`;
floor-filter `saved_list` and `attachment_list` (needs seq/floor
on attachments).

### P2 — In-memory state: unbounded growth, stale after logout
- `calls` map never evicts ended calls; `presence` typing room maps
  and online account maps are never pruned when empty; availability
  entries expire only when a friend reads them. Long-running process
  leaks memory proportional to total historical activity.
- Availability is NOT cleared on logout/revocation (presence and
  calls are, via `disconnect`), and `availability_friends` does not
  check blocks: status (up to 24 h TTL) keeps showing to friends —
  including someone blocked after setting it.
Fix: periodic sweep + delete empty maps; wire availability into
logout/revoke disconnect; filter blocked pairs in friends view.

### P2 — Call invite busy-check race
`callService.invite` checks the in-memory `busy()` inside a DB
transaction, but the map write happens after awaits; two concurrent
invites (same caller, or two callers to one callee) can both pass
and create parallel ringing calls. Also any party can invoke
decline/cancel/hangup in any state (semantics only), and there is
no per-caller invite rate limit (ring-spam to a friend).
Fix: synchronous check-and-set before any await (or a lock), role
checks per end-reason, invite cooldown after decline/timeout.

### P2 — Attachment quota race + unverified completion
`reserve` sums usage then inserts with no lock: concurrent reserves
can exceed the 200 MiB quota. `complete` marks ready without any
proof bytes were uploaded (manifest-only prototype, but the status
must not be trusted by future download code). Count of tiny
reservations is unbounded; expiry uses `clock_timestamp()` while
reserve uses injected clock (test/prod skew).
Fix: advisory lock or serializable quota check; bind completion to
storage callback; cap pending count; one clock source.

### P3 — Unbounded inputs and result sets
- `schedule`: no cap on pending jobs per account, no `sendAt`
  horizon (year-9999 jobs), `schedule_list` unbounded.
- `chat_pref_list`, `saved_list`, `rooms`, `friends`: unbounded.
- `chat_pref_set.muteUntil`: any future date; `expectedVersion`
  unbounded int. `availability_set`: quietStart without quietEnd
  silently accepted (quiet hours then never apply).
- `sessions.issue`: issuer/subject strings unbounded (internal
  adapter only, still bound them).
Fix: caps + pagination + horizon (e.g. 1 year) + paired-field check.

### P3 — Extra-field tolerance in newer ops
rpc schema is `null` (any object) for most ops; delivery/polls/
relationships/presence enforce exact keys, but scheduled,
chat-controls, calls, availability and attachments ignore unknown
fields. Low risk today (no acting-account field is read), but it
invites client/server drift and future mass-assignment bugs.
Fix: exact-key validation in every handler, matching delivery.

### P3 — Block only works on friends
`relationships.block` requires an existing friendship, so a user
cannot pre-block a stranger/non-friend. Combined with invite-only
friending this is partly mitigated, but group co-members who are
not friends cannot be blocked either.
Fix: allow blocking any account ID (keep friend-removal and
direct-room retirement when applicable).

### P3 — Presence room_state amplification
`roomState` runs one `deviceActive` query per typing device and per
online device (N+1 inside a transaction). With P1 (no throttle) a
member can force hundreds of queries per call in a 32-member room.
Fix: single join query for active devices; cache within request.

### P4 — Information oracles / minor leaks
- Distinct codes (`id_conflict`, `roster_changed`, `cursor_ahead`,
  `room_conflict`, `invite_unavailable`) let members probe state;
  acceptable for members, keep non-member responses uniformly
  `unavailable` (mostly already true; `polls.withPoll` checks poll
  existence before room membership — same code, ok).
- `scope` returns account/device/session IDs to the holder only;
  fine, but document as sensitive.
- Poll question/options and scheduled envelopes are server-visible
  (envelope is base64, not encryption) — known gate, keep labelled.
- `devices` returns revoked device labels/timestamps (own account
  only). Fine.

## Per-op auth / validation summary

Auth column: all ops require a valid access token resolved in-txn
with device-revocation recheck, unless noted. "Exact" = unknown
fields rejected.

| Op | AuthZ beyond login | Validation | Notes |
|---|---|---|---|
| friends | own profile | exact [] | unbounded friend list |
| invite | — | exact [] | cap 12, 10-min expiry |
| accept | not issuer, not blocked/cancelled | exact [code], 43-char | no throttle (P1) |
| block/unblock | friend required (P3) | exact [id], uuid | retires direct room |
| rooms | active member | exact [] | unbounded |
| create | all members friends of creator, no blocked pairs | exact 2 keys, ≤31 members, dup check | members need not be mutual friends |
| send/edit/delete/heart | active member, rev match, author-only edit/delete | exact keys, uuid, envelope ≤16 KiB canonical b64url | no rate limit (P1) |
| sync | active member, join floor | exact, limit ≤100 | receipts ignore pref (P1) |
| read | active member, rev match | exact, through bounds | see P1 |
| remove | owner or self, group only | exact, uuid | closes room <3 |
| add_member | owner, friend, no blocked pairs, <32 | exact 3 keys | join floor set |
| transfer_owner | owner, active member | exact 3 keys | — |
| poll_create/vote/close/get | group member, rev match; close=creator/owner | exact keys, text caps, ≤8 options | plaintext question; vote churn unthrottled |
| scope | own | exact [] | returns IDs (P4) |
| devices/device_rename/device_revoke | own account only | exact keys, label 1–64 no controls | revoke clears presence/calls, not availability (P2) |
| presence_set | own device | exact 1 key bool | in-memory leak (P2) |
| typing_set/clear | active member; direct-room block check | exact 1 key uuid | no throttle |
| room_state | active member, block-filtered | exact 1 key | N+1 queries (P3) |
| schedule | active member | uuid/envelope/reply; extra fields ok (P3) | no job cap/horizon (P3) |
| schedule_reschedule/cancel | own job only | uuid id; extra fields ok | claim/gate sound |
| schedule_list | own jobs | exact [] | unbounded |
| chat_pref_set/list | active member / own | types checked; extra fields ok | muteUntil unbounded; pref unenforced (P1) |
| saved_set/list | active member | uuid/bool; extra fields ok | join-floor bypass (P1) |
| call_invite | friend, not blocked, not busy | uuid callee, bool video; extra fields ok | busy race + ring spam (P2/P1) |
| call_accept | callee only, ringing, video consent | uuid id | — |
| call_decline/cancel/hangup/state | party only | uuid id | any party/any state |
| availability_set/clear/friends | friends-only view | status enum, TTL 5m–24h | not cleared on logout, block-blind (P2) |
| attachment_reserve/complete/list/remove | member / owner | blobRef charset, ≤25 MiB, kind enum | quota race, unverified complete (P2) |
| logout | own session | exact [] | clears presence/calls only |
| POST /v1/session/refresh | refresh token, rotation+reuse kill | exact 1 key string | no throttle (P1) |

## Recommended fix order

1. Rate limiting (rpc/http token buckets) + refresh throttle.
2. Enforce readReceipts in sync/read.
3. Join-floor checks in saved_set/list and attachment_list.
4. Availability disconnect + block filter; sweep in-memory maps.
5. Call invite atomic busy check + cooldown; attachment quota lock.
6. Caps/pagination/horizons; exact-key validation everywhere.
7. Allow blocking non-friends; batch presence device queries.
