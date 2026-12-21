# Adda Multi-room API (CP03)

Backward-compatible additions to RPC v1. All ops use the existing
envelope: `POST /v1/rpc` with `Authorization: Bearer <access>` and
body `{"version":1,"op":"<op>","data":{...}}`. Responses:
`{"version":1,"result":...}` or `{"version":1,"error":{"code":"..."}}`.
Envelopes are opaque; base64 is not encryption. Synthetic/loopback
only until CP02 gates pass.

## inbox — conversation summaries

Request:
```json
{"version":1,"op":"inbox","data":{"limit":20,"cursor":null}}
```
`limit` 1–50 (default 20). `cursor` is the opaque `nextCursor`
from the previous page (omit/null for first page).

Response:
```json
{"version":1,"result":{
  "rooms":[{
    "room":"<uuid>","kind":"direct","owner":"<uuid>","rev":1,
    "seq":4,"floor":0,"members":["<uuid>","<uuid>"],"unread":2,
    "pinned":false,"archived":false,"muteUntil":null,
    "lastMessage":{"id":"<uuid>","seq":4,"sender":"<uuid>",
      "envelope":"<base64url>","at":"2026-12-21T18:00:00.000Z"}
  }],
  "nextCursor":"<opaque or null>"
}}
```
Ordering: last visible message time desc, room id desc; rooms with
no visible message last. Unread counts other members' non-deleted
messages after max(join floor, read receipt). Blocked direct rooms
are excluded; blocked senders' messages are hidden from last-message
metadata. Deleted messages never appear as last message.

## sync_all — incremental multi-room sync + long-poll

Request:
```json
{"version":1,"op":"sync_all","data":{
  "cursors":{"<roomUuid>":12,"<roomUuid>":0},
  "limit":50,"waitMs":20000}}
```
`cursors` up to 100 rooms; `limit` 1–100 per room; `waitMs`
0–25000 bounded long-poll (returns early when any room has events).

Response:
```json
{"version":1,"result":{
  "rooms":{
    "<roomUuid>":{"rev":1,"floor":0,"events":[...],"next":13,
      "receipts":[{"accountId":"<uuid>","through":13}],"more":false},
    "<roomUuid>":{"error":"unavailable"}
  },
  "waitedMs":1234}}
```
Per-room errors do not fail the whole call. Event/receipt shapes are
identical to the existing `sync` op, including join-floor hiding and
read-receipt privacy preference enforcement.

## Existing ops preserved

All pre-CP03 ops unchanged: friends, invite, accept, block, unblock,
rooms, create, send, edit, delete, sync, read, remove, add_member,
transfer_owner, polls, presence/typing, scheduled, chat prefs,
saved, calls, availability, attachments, push tokens, devices,
logout, heart. Rate limits apply per session (send 60/min,
typing 30/min, room_state 60/min, call_invite 5/min, schedule
20/min, invite 10/min) with `rate_limited` (429).

## Fixture

`node scripts/five-account-fixture.mjs` seeds five synthetic
accounts (Rahim, Karim, Fatima, Nusrat, Arif), two direct chats and
two groups with Bangla/English/emoji envelopes, and prints Rahim's
inbox summary. Embedded database, deleted on exit.
