# Adda backend API contract (authoritative, Muse 1 → Muse 2)

Single authoritative contract for backend APIs. Additive changes
only unless a breaking change is recorded here with migration
notes. All ops use the existing envelope: `POST /v1/rpc` with
`Authorization: Bearer <access>` and body
`{"version":1,"op":"<op>","data":{...}}`. Responses:
`{"version":1,"result":...}` or `{"version":1,"error":{"code":"..."}}`.
Error codes: `invalid_request` 400, `bad_reply` 400, `sign_in` 401,
`unavailable` 403, `invite_unavailable`/`roster_changed`/
`cursor_ahead`/`id_conflict`/`room_conflict`/`room_full` 409,
`invite_limit`/`rate_limited` 429, `unsupported_version`/
`unsupported_operation` 400, `internal_error` 500. The acting
account/device is always derived from the access token; no op
accepts an acting-account field. Envelopes are opaque base64url;
base64 is not encryption. Synthetic/loopback only until CP02
gates pass; feature-gated ops return `unavailable` when off.

Existing op surface (unchanged): friends, invite, accept, block,
unblock, rooms, inbox, sync_all, create, send, edit, delete,
heart, sync, read, remove, add_member, transfer_owner,
poll_create/vote/close/get/convert, scope, devices, device_rename,
device_revoke, presence_set, typing_set/clear, room_state,
schedule/reschedule/cancel/list, chat_pref_set/list,
saved_set/list, call_incoming/invite/accept/decline/cancel/
hangup/state, availability_set/clear/friends,
attachment_reserve/complete/list/remove, push_register/unregister,
mls_* (flag `a05`, default off), logout. See
`ADDA_MULTIROOM_API.md` for inbox/sync_all schemas and
`ADDA_DEVICE_APPROVAL.md` for enrollment. Rate limits per session:
send 60/min, typing_set 30/min, room_state 60/min, call_invite
5/min, schedule 20/min, invite 10/min, inbox 60/min, sync_all
20/min (`rate_limited` 429).

## New in MB11/MB12 (2026-12-22)

### sessions_list
Auth: access token. Request data: `{}` (exact).
Response result: array of own active sessions:
`[{"id":"<uuid>","deviceId":"<uuid>","createdAt":"<iso>",
"accessUntil":"<iso>","expiresAt":"<iso>","current":true}]`.
No token material. Idempotent read. No pagination (bounded by
24-hour family lifetime).

### logout_all
Auth: access token. Request data: `{}` (exact).
Ends every session on every device of the token's account,
deletes push-token registrations, disconnects presence/calls.
Response result: `{"ended":<device count>}`. The calling token is
also ended. Idempotent in effect (a second call needs a new login).

### devices (extended, additive)
Each entry now also carries `createdAt`, `lastSeenAt` (nullable,
timestamp only) and `keyThumbprint` (nullable, for fingerprint
comparison UI). Existing fields unchanged.

## MLS ops (MB13)

Full contract: `ADDA_MLS_CONTRACT.md` (published before the MB13
implementation commit). Ops: mls_key_package_register/claim/status,
mls_group_create, mls_commit, mls_commit_fetch, mls_state,
mls_welcome_queue/claim. Flag `a05`, default off, lab only.

## Delivery semantics (MB14, normative)

- `send` accepted (200) means the server durably ordered the event
  in the room sequence. It is **not** recipient delivery.
- Delivered/read state comes only from sync receipts and read
  cursors. Read receipts respect the read-receipts preference;
  private unread clearing never publishes progress.
- Client submission is idempotent on `(sender, clientId)`;
  identical retry returns `duplicate:true`, conflicting reuse
  returns `id_conflict`.
- Ordering is the per-room integer `seq`, never timestamps.
- Deleted messages are tombstone events; edits are new events
  targeting the original. Pre-join history is hidden by join floor.

## Feature gates

`a05` MLS ops default off and are rejected outside lab mode.
Phase-3 flags default off with no ops. Real messaging, media,
push delivery and calls stay disabled until CP02 identity/MLS/
storage gates and owner provider choices pass.

## Planned ops published before implementation (MB14–MB19)

These schemas are published for Muse 2 before the backend commits
that implement them. Until each milestone commit lands and is
listed in `MUSE1_NEXT_REPORT.md`, the op returns
`unsupported_operation`. All remain synthetic/loopback only.

### MB14 history
Data `{room, before? (seq, exclusive), limit? (1–100, default 50)}`.
Active members only, join floor enforced, hidden pre-join targets
redacted exactly as in `sync`. Result `{rev, floor, events
(newest first), nextBefore (seq cursor or null), more}`.

### MB16 attachment grants
`attachment_grant` data `{id}`: room member + ready + roster
revision match required; result `{grant (one-time, 5 min),
expiresAt}`. Grant is stored hashed, bound to attachment +
account + device. `attachment_grant_redeem` data `{grant}`:
consumes it exactly once and returns `{id, room, sizeBytes, kind}`
metadata only — byte transfer stays with the object-store adapter,
which must check this authorization before serving bytes. Knowing
an attachment id alone never grants access.

### MB18 meetups
`meetup_create` data `{room, startsAt (ISO, future, ≤1 year),
title? (≤120 chars), location? (≤200 chars, members only)}` —
group rooms only. `meetup_list` data `{room}` returns meetups
with RSVP counts and caller's RSVP. `meetup_rsvp` data
`{id, going (bool)}`. `meetup_cancel` data `{id}` — creator or
room owner only. Cancelled meetups reject RSVPs. Location is
never returned to non-members.

### MB19 call signalling
`call_signal` data `{id, kind: "offer"|"answer"|"ice", payload
(base64url, ≤16 KiB)}` — call parties only, accepted/connecting/
connected/reconnecting calls only; offer from caller, answer from
callee, ICE from either. Signals are queued per call with
sequence numbers and expire with the call. `call_signal_poll`
data `{id, after?}` returns signals addressed to the caller after
the cursor. `call_reconnect` data `{id, reconnecting?}` moves connected →
reconnecting → connected for a party; the optional boolean is a
desired state, so a lost-response retry is idempotent (absent
field keeps the legacy toggle). Multi-device arbitration
(B91-C): first callee accept wins; the callee's other devices
stop ringing and `call_state` from them reads
`ended`/`answered_elsewhere` while the call is live (the real
ended view afterwards), with no action/signal rights. An exact
`call_invite` retry from the same caller device returns the
live call instead of busy. Call state is in-memory only: a
server restart loses live calls (state unavailable, parties
freed, re-call). Signalling only: no media,
NAT or TURN claim follows from these ops.

## REV-02 changes (2026-12-25, Muse 1 project head)

Contract-visible changes Muse 2 must build on; no op renamed/removed:

- **Plaintext gate:** polls/meetups (`b05`) and call signalling (`b03`)
  carry server-readable fields. Production: forced off (config rejects
  opt-in). Staging: prototype opt-in now requires
  `ADDA_SYNTHETIC_DATA=1` acknowledgement or the process refuses to
  start. Android must keep these labelled preview/synthetic until an
  encrypted design replaces them; never present as E2EE.
- **Refresh throttle:** `POST /v1/session/refresh` is limited
  30/min per refresh token (hashed server-side) plus 600/min per
  source address aggregate. Behind the proxy all clients share an
  address, so clients must handle `429 rate_limited` with backoff
  and must not retry-loop refresh.
- **Call signals:** per-sender quota 100 signals per call (200 total);
  `call_signal_poll` `next` is the last returned seq (page size 50) —
  poll with `after=next` until fewer than 50 return. Ended calls are
  retained 5 minutes for idempotent hang-up/state, then swept.
- **Attachment grants:** max 20 live unredeemed grants per device
  (`rate_limited` beyond). `attachment_grant_redeem` now also returns
  `blobRef` (opaque ciphertext reference for the future object-store
  adapter). Still no byte endpoint, no plaintext key.
- **Scheduled dispatch:** server worker now dispatches due jobs
  without a user token adapter, revalidating device-not-revoked,
  membership, revision and blocks at dispatch. Client contract
  unchanged; a job whose device was revoked fails `unavailable`.

### device_rename (verified against backend code 2026-12-25, MA33)

Request data, exact fields only (extra/missing fields rejected):
`{"id":"<device uuid>","label":"<string>"}`.
Auth: bearer access token; account derived from token only, no
account field accepted. The device must belong to the token's
account and not be revoked; another account's device, a revoked
device and an unknown id are indistinguishable: `unavailable`
(HTTP 403), no existence leak. Expired/revoked session: `sign_in`
(401). Label rules: well-formed Unicode, no control characters,
1–64 code points after trimming; violations are `invalid_request`
(400), as is a non-uuid `id`.
Response result, exact shape: `{"id":"<device uuid>","label":"<stored label>"}`.
The returned label is the stored, trimmed label — clients must
validate strictly as exactly these two fields and display the
returned label, not the untrimmed input.
Idempotency: repeating the same rename returns the same
`{id,label}` with no side effects; renaming to a new label simply
overwrites. Safe to retry after a network failure. No feature flag
gate; available wherever `devices` is.

## MA34/MA35 exact shapes (verified against code 2026-12-25)

Published so Muse 2 builds on contract, not chat answers. All
errors are `{version:1,error:{code}}`; `sign_in`=401,
`unavailable`=403, `invalid_request`=400, `cursor_ahead`/`id_conflict`=409,
`rate_limited`=429. Account/device always from bearer token.

### Meetups (flag `b05`, prototype, synthetic/lab only)
`b05` is on by default only in lab; staging default off (opt-in
requires `ADDA_SYNTHETIC_DATA=1`, REV-02), production forced off.
Meetup title/location are server-readable plaintext — label
preview/synthetic in UI, never E2EE.
Meetup object, exact fields:
`{id, room, title, location, startsAt, createdBy, cancelledAt,
going, myRsvp}` — `title`/`location` string|null (trimmed),
`startsAt`/`cancelledAt` ISO timestamps (`cancelledAt` null unless
cancelled), `going` integer count of going RSVPs, `myRsvp`
true|false|null (null = caller has not RSVP'd).
- `meetup_create` data exact `{room, startsAt, title?, location?}`:
  group rooms only, active members only; `startsAt` ISO 8601 with
  offset, future, ≤366 days; title ≤120, location ≤200 chars.
  Result: meetup object with `going:0, myRsvp:null, cancelledAt:null`.
  Non-member/direct room/closed room: `unavailable`. Malformed
  fields/time: `invalid_request`.
- `meetup_list` data exact `{room}`. Result: array of meetup
  objects, upcoming and non-cancelled only, `startsAt` ascending,
  max 100, with real `going`/`myRsvp`. Non-member: `unavailable`
  (location never returned to non-members).
- `meetup_rsvp` data exact `{id, going}` (boolean). Result is
  ONLY `{id, going}` — not a meetup object; refetch list for
  counts. Cancelled, past, unknown id, or non-member:
  `unavailable`. Malformed id/going: `invalid_request`.
  Re-RSVP overwrites; idempotent for same value.
- `meetup_cancel` data exact `{id}`, creator or room owner only
  (others: `unavailable`). Result: meetup object with
  `cancelledAt` set, BUT `going`/`myRsvp` are NOT joined in this
  response (always `going:0, myRsvp:null`) — do not display counts
  from cancel response; cancelled meetups also disappear from
  `meetup_list`, so update local state from the cancel result's
  id/cancelledAt only. Cancel is idempotent (repeat returns same
  cancelledAt).

### History (MA35; no feature flag, always available to members)
`history` data exact `{room, before?, limit?}`: `before` is a seq
cursor (exclusive), `limit` 1–100 default 50. Result exact:
`{rev, floor, events, nextBefore, more}` — events newest first;
`nextBefore` is the seq to pass as `before` for the next older
page, or null when `more` is false; `floor` is caller's join
floor (events at/below it are never returned).
Events are IDENTICAL in shape and redaction to `sync` events.
Full event exact fields: `{id, room, seq, sender, deviceId,
clientId, rev, envelope, reply, kind, target, at}` (`reply`/
`target` uuid|null, `at` ISO timestamp, envelope opaque).
Hidden/redacted form, exact fields only:
`{room, seq, rev, kind:"hidden"}` — used when an edit/delete
targets a pre-join event; no id/sender/envelope/target leaks.
If only the replied-to event is pre-join, event is full but
`reply` is null. Clients must render `hidden` as a placeholder
keeping seq continuity, never as a message.
Errors: `before` greater than last_seq+1: `cursor_ahead`
(`before` = last_seq+1 is valid and means newest page; omit
`before` for newest). `before`<1 or bad limit: `invalid_request`.
Non-member/closed room: `unavailable`. Revoked device/session:
`sign_in`. For reference `sync` data `{room, after?, limit?}`
result `{rev, floor, events, next, receipts, more}`, oldest
first, `after`>last_seq is `cursor_ahead`.

### Notification preferences: NO dedicated op exists
There is deliberately no `notification_prefs` op yet; do not
invent one client-side. The boundary is three existing ops:
- Per-chat mute: `chat_pref_set` (flag `b07`) data
  `{room, pinned?, archived?, muteUntil?, readReceipts?,
  expectedVersion?}`, at least one pref field required;
  `muteUntil` ISO future ≤366 days or null to unmute. Result exact
  `{room, pinned, archived, muteUntil, readReceipts, version}`.
  Stale `expectedVersion`: `id_conflict` (refetch and retry).
  Non-member: `unavailable`. `chat_pref_list` data `{}` returns
  array of the same objects for active rooms only.
- Quiet hours / availability: `availability_set` (flag `b05`)
  data `{status:"available"|"busy"|"quiet"|"away",
  ttlMinutes:5..1440, quietStart?, quietEnd?}` — quietStart/End
  are minutes-of-day 0–1439 in Asia/Dhaka, must be sent together
  or both omitted. Result `{status, expiresAt}`.
  `availability_clear` data `{}` result `{}`.
  `availability_friends` data `{}` result
  `[{id, status, expiresAt}]`, friends only, blocked excluded,
  quiet hours mask status to `"quiet"`, expired entries vanish.
  Availability is in-memory prototype state, not durable prefs.
- Push registration: `push_register` (flag `a07`) data exact
  `{provider:"fcm"|"apns"|"webpush", token}` (token 16–512
  chars), result `{provider, registered:true}`; token is stored
  hashed only and NO provider dispatch exists yet — registration
  does not mean notifications will arrive. `push_unregister`
  data `{provider}`, result `{provider, registered:false}`.
  Push payloads, when a provider lands, are wake-up only, never
  message content.
Flags `b05`/`b07`/`a07`: lab default on (synthetic), staging
default off (synthetic-ack opt-in), production forced off.
Android must hide or label these preview when flags are off and
must not promise notification delivery from registration alone.

## REV-03 changes (2026-12-25, Muse 1 project head)

No request/response shapes changed. Behaviour clients must handle:
- **Call stale-state expiry:** `accepted`/`connecting`/
  `reconnecting` calls end (`state:"ended"`, `endReason:"timeout"`)
  after 120 s in that state; `connected` calls end after 4 h.
  Ringing timeout unchanged (45 s). Android: treat timeout-ended
  like hangup, clear busy UI, offer re-call; send offer promptly
  after accept.
- **Offer/answer cap:** max 4 `offer` and 4 `answer` signals per
  call (renegotiation unsupported); beyond returns `rate_limited`.
  ICE quota unchanged (100/sender, 200/call).
- Attachment grant cap (20 live/device) is now race-safe; error
  unchanged (`rate_limited`). No byte endpoint yet: redeem still
  returns manifest + `blobRef` only, no plaintext key.
- Push: synthetic transport only in lab; `push_register` still
  does not mean delivery. Wake-up-only payload rule unchanged.

## REV-03 independent-review changes (2026-12-25, Muse 1)

- **X1 core gate:** content ops (`send/edit/delete/heart/sync/
  sync_all/history/inbox/read/create/add_member/remove/
  transfer_owner/rooms`) run only in lab, or staging with
  `ADDA_SYNTHETIC_DATA=1`; production hard-off (`unavailable`)
  until MLS+IdP gates pass. Android must label core messaging
  preview/synthetic outside lab and never promise E2EE yet.
  Account ops (`friends/invite/accept/block/unblock/scope/devices/
  device_rename/device_revoke/logout/logout_all/sessions_list`)
  are not content-gated. Unknown ops/features fail closed.
- **A3 last device:** `device_revoke` of the last active device
  returns `last_device` (409). Android: explain a second device or
  recovery is required; do not retry-loop.
- **B2 trio leave:** group dropping to 2 members stays open;
  `remove` returns `closed:false`, history/sync keep working.
  Close only below 2 members.
- **B-F1 replay:** retrying a send with the same `clientId` after
  a roster change returns `{duplicate:true}` with the original
  event (either rev). Clients must reuse `clientId` on retry.
- **C3 attachment digest:** `attachment_reserve` now REQUIRES
  `sha256` (base64url, immutable); `attachment_complete` must match
  it exactly (`id_conflict` otherwise).
- Rate limits now cover read/remove/poll/meetup/schedule/chat-pref
  and account ops; unauthenticated garbage shares one bucket and
  cannot lock out fresh identities (B3). Refresh garbage cannot
  exhaust legitimate refresh capacity below the global ceiling (A1).
- Registration is closed by default outside lab
  (`ADDA_REGISTRATION=closed|open|allowlist`, owner-chosen);
  non-allowlisted new identities get generic `sign_in`.

## MA34–MA36 contract answers (2026-12-26, Muse 1, verified vs code)

- **Meetup view exact shape** (create/list/cancel): `{id, room,
  title, location, startsAt, createdBy, cancelledAt, going,
  myRsvp}` where `going` is a NUMBER (count of going RSVPs),
  `myRsvp` is `true|false|null`, `cancelledAt` is ISO timestamp or
  null (there is no `cancelled` bool, no `goingCount`, no
  `creator`). Cancel response is this view with `going:0,
  myRsvp:null` (counts not joined). `meetup_rsvp` data exactly
  `{id, going:bool}`, result exactly `{id, going}`.
  MA37 client fix required: parser must read `createdBy`,
  `cancelledAt != null`, `going` as count; never parse `going`
  as bool (throws when `myRsvp` is null).
- **Welcome claim shape:** `mls_welcome_claim` result is a BARE
  ARRAY `[{id, room, epoch, welcome}]`, not `{welcomes:[...]}`.
  Dedupe by welcome `id` (contract), not only (room,epoch,blob).
- **Push:** `push_register` data `{provider:"fcm"|"apns"|"webpush",
  token}` (16–512 chars) → `{provider, registered:true}`;
  `push_unregister` data `{provider}` → `{provider,
  registered:false}`. Token stored hashed; NO dispatch exists;
  payloads wake-up only when a provider lands. Flag `a07`.
- **Flag mapping client↔backend:** backendMeetups=`b05`,
  attachments/push=`a07`, chat prefs=`b07`, presence=`b01`,
  calls=`b03`, schedule=`b06`, MLS=`a05` (lab only), history/core
  content=`core` (X1: lab on, staging synthetic-ack only,
  production hard-off). Backend `ADDA_FLAGS` strict
  `name:on|off`; unknown/malformed is a startup error. Client
  resolver stricter (default off) is acceptable; production must
  force off regardless.
- **Attachment quota codes:** reserve over 200 MiB account quota →
  `unavailable`; >50 pending → `rate_limited`; grant cap →
  `rate_limited`. There is no `*quota*` code. Redeem `sha256` is
  now ALWAYS present (C3 reserve requires digest). No byte-fetch
  endpoint yet; `blobRef` alone grants nothing.
- **MLS-suspended send/edit:** error `unavailable`, retryable
  after rekey commit clears suspension; bounded auto-retry +
  manual retry with composer/outbox preserved is correct. Applies
  only to rooms with an MLS group; non-MLS rooms are lab/synthetic
  core-gated per X1.
- **device_revoke last device:** `last_device` (409) when revoking
  the last active device; handle with explanation, no retry loop.
- **Keystore PoP answers:** no production `device_key_register`/
  challenge/verify ops yet — binding happens only in the
  device-approval/enrollment ceremony. `keyThumbprint` is the
  RFC 7638 JWK thumbprint (SHA-256, base64url) of the P-256 key,
  NOT SHA-256 of SPKI — client must not compute/compare the SPKI
  hash. Existing challenge formats are domain-separated
  (`ORBIT-device-v1.…`, `ADDA-device-claim-v1.…`,
  `ADDA-device-approve/deny-v1.…`), single-use, 5-min expiry.
  Step-up proof for revoke/logout_all/MLS-register and key
  rotation/attestation need a future contract + review; attestation
  is out of scope for v1 and `isHardwareBacked` is self-asserted,
  never proof. Do not invent PoP ops client-side.

## Bounds, timeouts, dedupe, retention (verified vs code 2026-12-26)

Published for Muse 2 MA44+ parser bounds. Every value below is
enforced server-side today; out-of-bound input is
`invalid_request` (400) unless a more specific code is named.
Clients must still bound their own parsers and never trust a
server value outside these ranges.

- **inbox:** `limit` 1–50, default 20; cursor opaque. Rate
  60/min/session.
- **sync_all:** per-room `limit` 1–100 (default 50), at most 20
  rooms per call, `rooms × limit ≤ 200`; `waitMs` 0–25000
  (long-poll, server re-checks every 2 s, max 2 concurrent polls
  per account, excess `rate_limited`). Client HTTP timeout for
  sync_all must exceed `waitMs` plus margin. Rate 20/min.
- **sync:** `limit` 1–100, default 50; `after` seq cursor.
- **history:** `limit` 1–100, default 50; `before` exclusive seq
  cursor. **Event kind allowlist (complete):** `message`, `edit`,
  `delete`, `heart`, `unheart`, plus the redaction stub
  `{room,seq,rev,kind:"hidden"}` (pre-join target, compacted
  payload, or blocked-sender heart). The database CHECK constraint
  admits no other stored kind; clients must render `hidden` as a
  stub and defensively skip any unknown kind rather than crash.
- **Dedupe:** send/edit/delete/heart `clientId` is unique per
  sender forever (DB unique constraint, no expiry window). Exact
  replay returns `duplicate:true` with the original event, even
  after a roster change; same clientId with different
  room/envelope/reply/kind/target is `id_conflict`; a replay
  claiming a future roster revision is `roster_changed`.
  Scheduled jobs: `clientId` unique per account, same
  duplicate/`id_conflict` rule (settled jobs have envelope nulled;
  duplicate detection still applies). MLS welcomes dedupe by
  welcome `id`.
- **Timeouts/expiry:** access token 10 min; session family 24 h;
  invite code 10 min; call ringing 45 s; device-approval/enrollment
  challenges 5 min single-use. No server op blocks longer than
  sync_all's 25 s `waitMs` bound.
- **Push-token hash retention:** only the SHA-256 (base64url) hash
  of the token is stored, never the token. Provider enum
  `fcm|apns|webpush`, token 16–512 chars. One hash belongs to one
  device: re-registering the same token elsewhere moves it.
  Hashes are deleted on `push_unregister`, logout, and device
  revoke, and by retention cleanup after 90 days without
  re-registration (`updated_at`). No dispatch/provider exists yet;
  payloads will be wake-up only.
- **Receipts/presence privacy (REV-04):** in a shared group, a
  blocked pair's read receipts and heart/unheart events are not
  served to the other party (hearts arrive as `hidden` stubs).
- **REV-04 additive shapes:** `meetup_create` accepts optional
  `clientId` (idempotent create; meetups retire on roster
  revision change); poll results add `myVote`, retained polls may
  return `question:null, options:[]`; MLS `state()` returns the
  full roster only to a current roster device (others get empty
  members, zero pending rekeys) and DM epoch-0 reset may return
  `reset:true`; calls bind to the accepting device and signal
  queues are deleted at call end; `attachment_list` accepts
  `afterId` cursor; TURN usernames are opaque, TTL ≤600 s;
  reminder job IDs are hashed; live session families capped at 5
  per device (issuing a sixth ends the oldest). Polls/meetups/
  scheduled remain plaintext-labelled surfaces, never E2EE.
- **Retention minimization (REV-05, now implemented in cleanup):**
  message/edit envelopes are compacted to `null` 30 days after
  their delete tombstone and served as `hidden` stubs (seq/kind
  preserved, no cursor holes); closed polls past 180 days return
  `question:null, options:[]` and reject vote/convert as
  `unavailable`; past/cancelled meetups past 180 days have
  title/location nulled (list already serves upcoming only;
  idempotent-create replay after minimization is `id_conflict`).
  Expired session families, used refresh hashes (30 d), settled
  reminder jobs (30 d), completed MLS rekey rows (90 d) and
  expired attachment metadata (90 d, grant-free) are deleted by
  the same bounded cleanup. Clients must already tolerate
  `hidden` stubs and null poll question per REV-04 shapes.

## Poll ops exact shapes (MA51, verified vs code 2026-12-26)

All five poll ops are flag `b05` (lab default on for synthetic;
staging default off, explicit `b05:on` opt-in requires
`ADDA_SYNTHETIC_DATA=1`; production forced off — flag-off returns
`unavailable` 403 before auth/rate checks). Polls are
server-readable plaintext, preview/synthetic only, never E2EE.
Group rooms only. Every poll is bound to the room roster revision
at creation: any roster change retires it (`unavailable` for
get/vote/close/convert thereafter). Acting account/device come
from the access token only; no op accepts an actor field (exact
field sets — extra/missing fields are `invalid_request` 400).

### Poll result object (create/vote/close/get all return exactly this)

```json
{"id":"<uuid>","room":"<uuid>","rev":1,
 "question":"<string|null>","options":["<string>"],
 "counts":[0,0],"myVote":null,"closed":false,"closesAt":null}
```

- `id`, `room`: UUIDs. `rev`: integer roster revision the poll is
  bound to (equals current room revision whenever returned).
- `question`: string, or `null` only after retention minimization
  (below). `options`: 2–8 strings normally; `[]` only after
  minimization. `counts`: integer array, same length as `options`
  (so `[]` after minimization — vote totals are NOT preserved in
  the served shape).
- `myVote`: **integer option index or `null`** — the calling
  account's current vote (per account, not per device; same on
  all the account's devices), `null` if the account has never
  voted. Changing a vote updates it. It stays set after close.
  After minimization `myVote` may still be a non-null index while
  `options`/`counts` are `[]` — clients must not index
  `options[myVote]` without a bounds check.
- `closed`: bool, true if explicitly closed OR `closesAt` has
  passed. `closesAt`: ISO-8601 timestamp string or `null`
  (note asymmetry: `poll_create` takes `closesAt` as epoch-ms
  integer; responses serve ISO string).

### poll_get

Data exactly `{"poll":"<uuid v4>"}` (strict v4 UUID format;
anything else `invalid_request`). Idempotent read, no side
effects, safe to retry/poll. Rate limit 60/min per
account+device (`rate_limited` 429).

Errors: `invalid_request` 400 (bad shape/UUID), `sign_in` 401
(bad/expired token), `unavailable` 403 — deliberately
indistinguishable for: flag off, unknown poll, non-member or
removed member, closed room, roster revision changed since
creation. There is no not-found code; do not probe-distinguish.

### poll_create / poll_vote / poll_close / poll_convert guards

- `poll_create` data exactly `{poll, room, rev, question,
  options, closesAt?}`: client-generated v4 UUID `poll` makes
  retries idempotent (identical replay returns the same poll;
  same UUID with any differing field/creator/room/rev is
  `id_conflict` 409). `rev` must equal current room revision
  (`roster_changed` 409). `question` ≤300 chars, 2–8 `options`
  each ≤80 chars, unique case-insensitively after trim/NFC;
  control and bidi/format (Unicode Cf, e.g. U+202E) characters
  are rejected (`invalid_request`) in question and options.
  `closesAt` optional epoch-ms integer, future, ≤90 days out.
  Max 100 live (unclosed, unexpired) polls per room
  (`rate_limited`). Direct rooms: `unavailable`.
- `poll_vote` data exactly `{poll, option}`: `option` integer in
  `[0, options.length)` (out of range `invalid_request`).
  One vote per account; voting again changes it (upsert,
  idempotent for same option). Closed/expired poll, minimized
  poll, non-member, retired revision: `unavailable`. Rate 60/min.
- `poll_close` data exactly `{poll}`: creator or room owner only
  (others `unavailable`); idempotent — re-close returns the same
  result with `closed:true`. Rate 20/min.
- `poll_convert` data exactly `{poll, option, startsAt}`:
  creator/owner only, poll must be closed, `option` must be a
  winning option with count > 0 (ties: any tied winner),
  `startsAt` epoch-ms integer, future, ≤90 days. Minimized poll:
  `unavailable`. Idempotent per poll: replay with same
  option/startsAt returns `{id, room, poll, option, startsAt
  (ISO), duplicate:true}`; differing replay is `id_conflict`.
  Rate 20/min.

### Retention minimization (REV-05)

Cleanup nulls `question`/`options` 180 days after
`COALESCE(closed_at, closes_at)`. A minimized poll still answers
`poll_get` (if roster revision still matches) with
`question:null, options:[], counts:[], closed:true`, `myVote`
unchanged (possibly non-null), `closesAt` unchanged. Vote and
convert on it return `unavailable`. Clients render a
"results expired" stub; never crash on null question/empty
options.
