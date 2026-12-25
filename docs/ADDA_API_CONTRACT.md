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
the cursor. `call_reconnect` data `{id}` moves connected →
reconnecting → connected for a party. Signalling only: no media,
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
