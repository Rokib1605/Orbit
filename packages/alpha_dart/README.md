# ORBIT Alpha 1 Dart client

The delivery client uses the Dart SDK. The optional phone transport adds dart:io for local HTTP, pairing and reconnect. The [Android USB build](../../docs/ANDROID-ALPHA.md) uses this transport. The offline preview uses its sample store.

## Run the cross-language check

From the repository root with Node 24 and Dart 3.10.7 available, run

~~~sh
dart analyze packages/alpha_dart
node tests/alpha-dart.mjs
~~~

The Node harness creates a temporary SQLite lab and five synthetic sessions. A child Dart process receives short-lived fixture credentials over stdin and uses the loopback HTTP interface. The test drops a successful send response, restores a disk snapshot, retries in parallel, checks two intentional identical sends, reads pages, replies, marks read, removes a member and rejects stale sends. Both temporary directories are deleted on normal exit. These credentials and this test transport must stay out of the app.

The second run pairs five phone clients using one-time codes, creates a group, queues an offline Bangla message, reconnects, exchanges a reply and a receipt, then checks removal and unlink. The restart rehearsal uses separate Dart processes, a fresh pairing code and a saved queue. Only the matching session can recover its drafts.

## Integration checklist

1. Construct one DeliveryClient for the trusted session returned by the identity service. Supply an Rpc that authenticates, sends JSON, handles renewal and translates failures to DeliveryFailure with the server's code. Do not send a user ID as proof of identity. Supply a Save that atomically replaces the session's private snapshot. The client stores version, session identifier and drafts, never cookies. Queue bytes are unencrypted in the test. Use a protected store before using any real content.
2. Load a snapshot only for the same session. Treat a corrupt or wrong-session snapshot as a recovery condition. Do not silently overwrite it. Discard data for an ended session. On lost membership, stop viewing and call forgetRoom. On logout or revocation, cancel transport tasks, clear the cache and call close.
3. Use list to discover rooms and watch with the returned stamp to learn of changes. Keep only one watch outstanding, set an HTTP timeout greater than 20 seconds, and back off on slow_down. A watch response with changed false contains no rooms. On a changed roster, refresh the view and ask for review before generating any new sends.
4. Await enqueue before clearing the composer. Pass an optional server event ID as reply. Call flush for each active room using its current revision. A lost response leaves the same client ID queued. Retrying preserves the ID. A second intentional send generates a new ID. Show stale drafts with discard and explicit recompose controls. Never replay them against new membership automatically.
5. Call catchUp once at a time per room. Persist each contiguous page with its next cursor in one transaction. Merge by room and sequence. The server's room seq and send acknowledgements are hints only. Send read with the last sequence seen by the user. A failed page must not advance the durable cursor.
6. Decode plain text via decodeMessage. Use projectMeetup from lib/meetup.dart for activity captions and cards. PhoneInbox.activity enqueues a structured event against the current membership revision. The server event supplies the author and timestamp. Compare with apps/web/src/alpha/plan.mjs using the shared rehearsal.

See [the delivery contract](../../docs/ALPHA1.md) for error handling, payload constraints and rollback.
