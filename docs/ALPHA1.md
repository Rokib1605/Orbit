# ORBIT Alpha 1 · Five-account rehearsal

Alpha 1 is a loopback-only browser chat with fictional test identities and a persistent local SQLite database. Use fictional messages only. The [Android USB companion](ANDROID-ALPHA.md) shares these accounts and conversations through the [Dart client](../packages/alpha_dart/README.md). The offline previews keep separate stores.

## Try the five-person flow

1. Run `npm ci` and `npm run alpha1` in the repository root. Open http://localhost:4184 in separate browser profiles for Rokib, Nila, Farhan, Maya and Ayan. Two profiles are enough for direct messaging. Ordinary tabs in one profile share cookies. Use a dedicated test machine or disposable profiles.
2. Choose a different account in each profile, create a test passkey and open Friends. Generate a separate invitation for each friend. Paste each code into the intended recipient's Friends panel, then accept it. The first eligible account using the invitation receives the friend link.
3. Open chats and choose New chat. Select one friend to start a direct thread or several for a group. Send a fictional Bangla message, reply from another profile and select Mark as read. Check the read count on the sender. Use People to review members, leave or remove a member.
4. Disconnect an open chat using browser offline mode. Send a sample, then restore connectivity. A reload after reconnect should show exactly one copy. The page itself requires the local server to load. Switching rooms keeps unsent composer text in memory. Only submitted drafts are queued across reloads.
5. In a group, choose Plan a meetup. Enter a sample name and future time in Dhaka. Have another member choose Going. The proposer can now confirm. Reopen the activity to check responses or mute reminders on this browser. The proposer can cancel. Cancel and propose again to change the time.
6. Remove a participant and verify their group disappears. Block a friend under Devices → Friends and check that the direct thread disappears in both profiles. Existing shared groups remain visible. Use fictional data throughout.

## What is saved

The browser keeps a maximum of 100 queued items per session in localStorage. Reload uses the same client IDs. A removed room is purged on resync. Explicit logout clears the current session's queued data when storage is available. Expired sessions in closed tabs can leave old local records behind. Clear site data after testing. The open chat history and applied cursor live in memory and replay from zero after a reload. The server uses .local/alpha1.sqlite. Nothing here provides end-to-end encryption.

Meetups use versioned group activity payloads in the ordered room stream. Only one proposal is active at a time. RSVPs are visible to members and replace each person's previous answer. The proposer starts as Going. Confirmation requires two Going responses. A new membership revision retires the prior plan. Invalid or superseded activities have no effect on the current plan. The reminder strip runs only in an open group, for a confirmed attendee who has not muted reminders. It uses the device clock and changes at 30 and 10 minutes. It cannot wake a sleeping phone or send an OS notification.

## Verify the backend

Use Node 24.24 from the repository root. The following checks need no package install.

~~~sh
npm run alpha1:test
node --test tests/alpha*.test.mjs tests/identity.test.mjs tests/pilot.test.mjs tests/bluff-meter.test.mjs
~~~

The delivery tests create temporary accounts through the identity store. They cover five members, replies, lost responses, restart, cursor recovery, blocks, session expiry, device revocation, membership changes, HTTP retries and an outsider. The retry test sends 30 intentional messages across five accounts. Each message is submitted five times concurrently. It checks all 150 responses, then opens a fresh store connection and compares the 30 events for each participant. This is a regression test for duplicate handling, not a throughput estimate. The HTTP tests pre-enroll synthetic credentials. They do not run the interactive sign-in flow. Use the full [device lab checks](CP02.md) for provider and browser validation.

For browser automation with Chrome, run the following from the root. Set CHROME_PATH to the executable on your system.

~~~sh
npm ci
npm run check
CHROME_PATH=/usr/bin/google-chrome npm run alpha1:smoke
~~~

The browser check uses five isolated contexts, virtual passkeys, friend invitations, direct and group conversations, a 360px viewport, offline replay, RSVP changes, cancellation, member removal and blocking. The test server has its own temporary store. The normal device lab and external provider mode do not expose the chat UI or delivery endpoint.

## Finding a message in the browser

Use All, Groups, Direct or Unread to narrow the inbox. Choose **Find** in an open chat and enter a word in Bangla or English. The most recent match is highlighted in context. The arrows move between results. Enter moves to the previous result and Shift+Enter to the next. Escape closes search.

Choose **Save** on a delivered message and open **Find → Saved** to revisit it. You can search within those results. Only event IDs are kept in the tab’s memory. Reloading clears bookmarks. They do not transfer between tabs, people or the Android app. Removing access clears that chat’s search, bookmarks and history on sync.

## Contract for the next adapter

POST /v1/alpha/delivery with application/json, the same origin, and the HttpOnly access cookie. Include the session field returned by /state with every request. Stale tabs and pending devices cannot read or send. Identity comes from the trusted session. Never send a caller-selected sender ID. Use lowercase UUID v4 room IDs generated once per creation attempt.

| op | Additional request fields | Response |
| --- | --- | --- |
| create | room, members (1–31 distinct friend IDs excluding self) | room, kind, owner, members, rev, seq. Use the returned room ID since a direct thread may already exist. |
| list | None | rooms with current membership, people (uid, alias, through), hearts (message, uid), seen, unread, latest seq and a top-level stamp |
| watch | stamp from list or watch | changed with the current stamp and, only when changed, the new rooms list |
| heart | room, rev, message (server event ID in the same room), active (boolean) | message, active |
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

Start with list, then issue one watch at a time with the last stamp. A change during reconnect returns immediately. Otherwise the server holds the request up to 20 seconds. Each wake rechecks access, including on timeout. New messages, reactions, changed read positions, membership changes and closed rooms update the snapshot. Only visible rooms contribute to the stamp. Use sync for message bodies. Discard a removed room before processing new events. Four outstanding watches per session and 40 per process are allowed. Back off on slow_down. No database transaction is held while waiting. This is a single-server lab. Changes from a different process are noticed on timeout.

Read positions are account-wide. Send read only for a message sequence the user actually reached. Older positions are ignored, own messages do not increase unread counts and the sender is excluded when displaying readers. Removing a member deletes their receipt. No OS push or background delivery is implied.

## Reactions

The heart operation sets the signed-in member’s reaction to the requested state. Repeating the same request is safe. The server rejects extra fields, cross-room IDs and stale membership revisions. It stores reactions separately from the message stream. Rebuild the reaction map from the latest room snapshot on every list refresh, even if seq is unchanged. Ignore entries until the associated message is loaded. Removing a member also removes that person’s reactions. Snapshot size grows with the number of active hearts. This design targets small test groups.

## Parallel Android work

The [combined M02 build](ANDROID-ALPHA.md) pairs the Flutter client with the browser lab. Its release checks use Flutter 3.38.9. The original reports describe the standalone previews.

- Muse owns the [M02 conversation UI](M02-MUSE.md) on its own branch. The integration branch incorporates M02 widgets from c6ed9223, updates the Flutter accessibility test to use the node owner and connects the gestures to live state. It also owns the phone transport, queue, group controls and meetup protocol.
- Antigravity owns apps/mobile/lib/features/media/ and test/features/media/ under apps/mobile. Deliver a reusable local photo preview with a picker interface, in-memory test images, caption, remove, cancel, retry and an injected callback. Only the integration owner will wire the composer. Keep files and bytes off the delivery API. No native picker permissions, uploads, package changes or shared UI edits in this first task.

## Limits and rollback

This SQLite prototype uses foreground long polling. Native identity, consent for group invitations, end-to-end encryption, coordinated device removal and rekeying, encrypted on-device storage, encrypted native offline queues, delivery acknowledgements from other devices, retention controls and production deployment remain open. Room revision is a concurrency check. It offers no cryptographic protection.

Starting the opt-in lab adds five alpha tables, an index and a friendship deletion trigger in the separate lab database. To disable it, stop the process and use the normal device lab. Keep the test database separate from provider and production data.

## Checks for the M02 integration

| Scenario | Automated coverage |
| --- | --- |
| A phone and its browser retry the same heart | Twelve HTTP attempts share a single reaction. A second user sees the change through watch. |
| Two users lose access differently | Removing one user drops their hearts and denies another write. Unlinking the other phone denies further phone actions. |
| Five users react at once | Seventy HTTP operations over five messages converge on 15 active hearts after two users clear theirs. The restart check verifies paging, unread counts and receipts. |
| Browser tab searches a group on removal | Search state and the hidden timeline are cleared. The remaining direct chat still works. |
| Android owner or member changes a group | A 360 × 720 widget test cancels the dialog before confirming. The five-client test checks the updated server roster. |
| USB installer | A simulated device checks archive integrity, extra entries, conflicting device choices and incorrect forwarding. |

To run the reaction and equipment checks alone, use the repository root and Node 24.

~~~sh
node --test --test-name-pattern='heart|reaction|USB|ZIP' tests/alpha1.test.mjs tests/alpha-usb.test.mjs
~~~
