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
comparison UI). The activity timestamp is an approximate last
session issuance/refresh, not a real-time online indicator.
Revoked devices are excluded from active session lists. Existing
device fields unchanged.

Device operations: `device_rename` data `{id,label}`;
`device_revoke` data `{id}` (both exact). Revoke requires the
authenticated device management path; no acting-account field.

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

### MB16 attachment manifest and grants
`attachment_reserve` data `{room,blobRef,sizeBytes,kind,sha256?}`
with a 25 MiB cap, SHA-256 base64url (43 characters) when supplied.
`attachment_complete` data `{id,sha256}` requires matching digest;
identical retries after completion return the ready manifest.
Both digests are client assertions in the synthetic manifest
prototype, not independently verified storage bytes. Real uploads
and downloads remain blocked pending a reviewed object-store adapter.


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
the cursor (at most 50; advance through the last returned signal
only). Signalling, polling and reconnection require the bound call
device rather than any arbitrary device on a party's account. `call_reconnect` data `{id}` moves connected →
reconnecting → connected for a party. Signalling only: no media,
NAT or TURN claim follows from these ops.
