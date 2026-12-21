# Adda Backend CP03 + A09 Report

Branch `muse/backend-a06-multiroom`, baseline integration `ff8e9d42`.
Backend only: `services/network/**`, backend `scripts/`, new docs.
Synthetic data, loopback/embedded testing only. No deployment, no
custom cryptography, CP02 gates preserved.

## Checkpoints

- CP1 `8fa94040` multi-room inbox: `inbox` op with last-message
  metadata, unread counts, pin/archive/mute projection, cursor
  pagination, blocking/join-floor/deleted visibility rules.
- CP2 `5a7b03ac` `sync_all`: incremental multi-room sync, per-room
  errors, bounded long-poll (max 25 s), multi-device consistency.
- CP3 `0f9a4c73` worker lifecycle `workers.runOnce()`: scheduled
  dispatch (existing atomic implementation), reminder claim/
  validate/notify/settle, retry exhaustion sweep (5 attempts).
  Credentials supplied per job by callback, never persisted.
- CP4 `ffc27dd1` migration 016 multi-room indexes.
- CP5 five-account fixture + `docs/ADDA_MULTIROOM_API.md` + report.

## Tests (actual, embedded PostgreSQL/PGlite)

- inbox 1/1 (direct+groups, unread, read clearing, cursor walk,
  deleted fallback, duplicate retry)
- sync_all 1/1 (reconnect recovery, two devices agree, long-poll
  wake on new event, per-room error isolation)
- workers+scheduled+reminders 8/8 (dispatch once, cancel race,
  revocation, rollback, reminder dedup/lease)
- Load smoke 16 clients/15 s: send/sync/typing/room_state
  n≈220/op, room_state p50 11.9 ms p95 18.9 ms p99 33.8 ms,
  zero errors, zero rate-limited, RSS 556→619 MB. Embedded PGlite
  numbers are not production capacity proof.
- Five-account fixture runs and prints 4-room inbox with unread 1
  each (Bangla/English/emoji envelopes).

## Remaining limitations

- Real PostgreSQL concurrency and CI verification still owed.
- Long-poll is bounded polling (500 ms), not push; presence/calls/
  availability remain per-process in-memory.
- Scheduled dispatch needs a production credential adapter; raw
  tokens are never persisted by design.
- Encryption (CP02), real auth provider, WebRTC/TURN, push
  provider, staging and two-phone acceptance remain gated.

## Integration instructions

Cherry-pick/merge this branch onto integration; migrations are
additive (016). New ops `inbox` and `sync_all` are backward
compatible; existing ops unchanged. Android can adopt inbox +
sync_all incrementally; `rooms` + per-room `sync` keep working.
