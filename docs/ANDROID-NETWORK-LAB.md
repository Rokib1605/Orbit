# Adda Android network lab

This debug-only target exercises the v1 direct-message client. Its Android
package is `dev.orbit.friends.orbit.networklab`. The preview and paired
USB app keep their existing entry points, IDs and storage.

## How the test works

1. GitHub builds `lib/network_lab.dart` with Flutter 3.38.9 and Java 17.
   It checks the ZIP and publishes a debug APK and SHA256SUMS for 14 days.
   The emulator job downloads that same artifact and verifies the checksum.
2. A disposable Android 14 emulator connects via adb reverse on device port
   4197 to a numeric loopback listener on the CI runner. The service uses
   the network migrations in an isolated temporary PGlite database.
   Both ends bind port 4197 because adb preserves the HTTP Host header.
   A test-only change can reuse an unexpired APK from an ancestor push
   on this branch when the mobile inputs and build steps are identical.
3. The test creates two fictional users, one device each, and a direct
   room through an invitation. It provisions only a short-lived synthetic
   access token using Android run-as and the private files directory. The app consumes
   and removes the file at startup. There is no public pairing endpoint,
   APK credential, token on the command line, refresh or live login.
4. Nila sends a sample from the runner. The app reads the stream and
   submits a read receipt. The emulator sends a preset Bangla/English
   reply. The other session verifies the server-side text and receipt,
   marks it read, and reacts. The phone refreshes, shows Seen, edits and
   deletes its own reply. The service checks the ordered target IDs.
5. The peer invites the phone to a synthetic call. Foreground polling
   discovers the signal, and the peer verifies the phone declined it.
   There is no audio or video transport.
6. The foreground poll detects revocation of the synthetic device. The
   conversation disappears. Teardown clears the debug package's data,
   removes the port mapping, and closes the service and temporary database.

## Limits

A standalone APK shows **Test session required**. The test harness supplies
the disposable session. This is not an install-and-chat build. No phone
test or genuine account is required. Never use real messages or credentials.

The room uses manual refresh, explicit Mark read and preset messages only.
No background sync, local drafts, MLS, identity provider, multi-room inbox
or physical phone pairing. The lab accepts exactly one direct room. The
client retries an uncertain write with its original ID during that app
session. A process restart discards its pending action and messages.
Do not confuse this with the separate PacketStore restart test. Errors that
invalidate authorization clear the room when detected. There is no background revocation service.

## Running checks

Run the network workflow on the integration branch to exercise the Dart
controller against embedded and server PostgreSQL. Run Android Network Lab
for the actual APK. The standard Android Preview and USB workflows cover
the other two targets independently. Never expose the fixture to Wi-Fi.
