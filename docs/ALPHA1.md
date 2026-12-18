# ORBIT Alpha 1 · First delivery checkpoint

This is an opt-in, local test of membership and message delivery. Use fictional data only. The existing Android and web chat previews still use their own sample stores. This checkpoint has no chat UI or native network adapter.

## Verify the backend

Use Node 24.24 from the repository root. The following checks need no package install.

~~~sh
npm run alpha1:test
node --test tests/alpha1.test.mjs tests/identity.test.mjs tests/pilot.test.mjs tests/bluff-meter.test.mjs
~~~

The delivery tests create temporary accounts through the identity store. They cover five members, replies, lost responses, restart, cursor recovery, blocks, session expiry, device revocation, membership changes, HTTP retries and an outsider. The HTTP tests pre-enroll synthetic credentials. They do not run the interactive sign-in flow. Use the full [device lab checks](CP02.md) for provider and browser validation.

For the optional account UI and API, use a dedicated test browser profile.

~~~sh
npm ci
npm run alpha1
~~~

Open http://localhost:4184 and follow the account and friend steps in CP02. This command uses the synthetic identity provider, its own cookie prefix and .local/alpha1.sqlite. It binds to loopback. Keep this test service private. The normal device lab and external provider mode do not expose delivery. The account UI has no send button. The tests demonstrate the HTTP calls.

## Contract for the next adapter

POST /v1/alpha/delivery with application/json, the same origin, and the HttpOnly access cookie. Include the session field returned by /state with every request. Stale tabs and pending devices cannot read or send. Identity comes from the trusted session. Never send a caller-selected sender ID. Use lowercase UUID v4 room IDs generated once per creation attempt.

| op | Additional request fields | Response |
| --- | --- | --- |
| create | room, members (1–31 distinct friend IDs excluding self) | room, kind, owner, members, rev, seq. Use the returned room ID since a direct thread may already exist. |
| list | None | rooms with current membership, people (uid, alias, through), seen, unread, latest seq and a top-level stamp |
| watch | stamp from list or watch | changed with the current stamp and, only when changed, the new rooms list |
| read | room, rev, through (1 to latest displayed sequence) | room and monotonic through for this account |
| send | room, rev, clientId, payload, optional reply | event with id, room, seq, sender, clientId, rev, payload, reply, at (UTC epoch milliseconds) |
| sync | room, optional after (default 0), limit (1–100, default 50) | events in order, next, more, rev |
| remove | room, rev, member | room, rev, closed. Owner may remove another member. Non-owners can leave. A group closes below three members. |

- Generate one random clientId per intentional send, either lowercase UUID v4 or 32 lowercase hexadecimal digits from 16 secure random bytes. Save it before sending. Retries reuse the same ID, payload, reply, room and membership revision. Identical text sent deliberately twice uses two IDs. Reusing a key with changed content fails with id_conflict.
- Use unpadded base64url for 1–8192 bytes of synthetic data. Encoding provides no confidentiality. Never pass a photo, real conversation or a file path here. The future media contract will carry a reference to separately protected media.
- For replies use the server event ID from the same room. Apply returned events by room and sequence. Commit the local cursor with the applied page, then request after=next while more is true. The room list's seq is a hint only. Never advance the cursor from a send acknowledgement or the room list.
- On 401 refresh via the identity lab or stop. On 403 stop access and clear the affected view. On session_changed recheck the account before acting. On roster_changed pause the outbox and refresh membership. Never reissue old data automatically under a new roster. On id_conflict show a failure and keep the draft. Back off on 429.
- A direct block retires that thread in the same transaction. Reconnecting as friends starts a fresh direct thread. Existing shared groups continue. Removing a group member denies later reads and writes, including retries. It cannot retract data already saved on another device.

## Live delivery and receipts

Start with list, then issue one watch at a time with the last stamp. A change during reconnect returns immediately. Otherwise the server holds the request up to 20 seconds. Each wake rechecks access, including on timeout. New messages, changed read positions, membership changes and closed rooms update the snapshot. Only visible rooms contribute to the stamp. Use sync for message bodies. Discard a removed room before processing new events. Four outstanding watches per session and 40 per process are allowed. Back off on slow_down. No database transaction is held while waiting. This is a single-server lab. Changes from a different process are noticed on timeout.

Read positions are account-wide. Send read only for a message sequence the user actually reached. Older positions are ignored, own messages do not increase unread counts and the sender is excluded when displaying readers. Removing a member deletes their receipt. No OS push or background delivery is implied.

## Parallel Android work

Both tasks branch from codex/android-preview at 5b4c9ab8f0710bdda537b7444454f65133555ddf. Neither branch depends on this delivery service yet. Flutter 3.38.9 is the preview workflow target.

- Muse owns reliability in apps/mobile/lib/store.dart, the send path in lib/thread.dart and related tests. Use the clientId rule above. Keep a stable ID for retries across restarts. Handle corrupt rooms and read positions without discarding valid history. QA evidence lives on muse/android-qa at 5c668d241fcf721c7e144e9b694d1b19abd79c4a under qa/android. Update the duplicate test to model a retry with one key and two deliberate sends with distinct keys.
- Antigravity owns apps/mobile/lib/features/media/ and test/features/media/ under apps/mobile. Deliver a reusable local photo preview with a picker interface, in-memory test images, caption, remove, cancel, retry and an injected callback. Only the integration owner will wire the composer. Keep files and bytes off the delivery API. No native picker permissions, uploads, package changes or shared UI edits in this first task.

## Limits and rollback

This SQLite prototype uses foreground long polling. Native identity, consent for group invitations, end-to-end encryption, coordinated device removal and rekeying, encrypted on-device storage, durable offline client queues, delivery acknowledgements from other devices, retention controls and production deployment remain open. Room revision is a concurrency check. It offers no cryptographic protection.

Starting the opt-in lab adds four alpha tables, an index and a friendship deletion trigger in the separate lab database. To disable it, stop the process and use the normal device lab. To revert the code, revert this isolated checkpoint. Keep the test database separate from provider and production data.
