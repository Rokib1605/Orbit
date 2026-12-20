# ORBIT Alpha 1 on Android

Use two fictional friends, a laptop and an Android phone. The laptop runs the local Node and SQLite service. A browser signs in as Rokib, authorizes a companion phone and stays in control of its link. Nila can use a second browser profile to talk to Rokib. Both clients share the same room history.

**Use fictional data only.** This debug build has no end-to-end encryption. Messages in SQLite and the phone's pending queue are plaintext or reversibly encoded. Use a trusted test laptop and phone. Do not expose port 4184 on Wi-Fi or the public internet.

## 1. Start the laptop service

Use a new checkout so the test does not disturb another branch. Install Node 24.24 and npm, then run on Kali or another Linux machine with GitHub repository access

~~~sh
git clone --branch codex/alpha1-android-integration --single-branch https://github.com/Rokib1605/Orbit.git Orbit-Alpha-USB
cd Orbit-Alpha-USB
npm ci
npm run alpha1
~~~

Leave it running. Open http://localhost:4184 in two different browser profiles. In the first select **Rokib** and create a test passkey. In the other select **Nila** and create a second passkey. Under **Friends**, create an invite as Rokib. Paste it into Nila's Friends tab and accept. Choose **Open chats** as Nila. Stay on **Devices** as Rokib.

## 2. Install the matching debug APK

From [Android Alpha USB runs](https://github.com/Rokib1605/Orbit/actions/workflows/alpha-android.yml), choose a successful build job for this branch. Emulator-only retries link back to the original build in their run summary. Download the **ORBIT-Alpha-USB** artifact while signed in. It contains the APK and SHA256SUMS for 14 days. If necessary, install adb and unzip on Kali with `sudo apt install adb unzip`.

Enable USB debugging on a test phone. Connect via a data cable, unlock it and allow the laptop you recognize. In another terminal from the repository root run

~~~sh
adb devices
out=$(mktemp -d)
unzip "$HOME/Downloads/ORBIT-Alpha-USB.zip" -d "$out" &&
  bash scripts/alpha-usb.sh install "$out"
~~~

The helper verifies the APK against the included checksum, installs it with adb and forwards the phone's localhost port 4184 to the laptop. Verify the checksum against the build log as well if the archive was copied from elsewhere. If multiple devices are connected, set ANDROID_SERIAL to the intended adb serial. The helper never uninstalls an app. A new CI build can have a different debug signing key. If Android refuses an update, preserve any drafts first. Removing ORBIT Alpha will erase its app data.

For later connections with the app already installed, use `bash scripts/alpha-usb.sh connect`. Reconnect after each USB unplug or reboot as needed.

## 3. Pair and send

1. In Rokib's browser open **Devices → Android · USB pairing → Generate phone code**. Keep the code private. It works once for two minutes. A new code immediately replaces the previous link for that browser session.
2. Open **ORBIT Alpha**, type the code and choose **Link phone**. Check that the account reads Rokib and the status changes to Live. No provider token or browser cookie belongs on the phone.
3. On Android choose **New chat → Nila → Start chat** and send “শুক্রবার দেখা হবে?” In Nila's browser open the thread and reply. Use Mark as read and check the sender's read count. For a group, add more friends on the web first and choose several names on Android.
4. Try unplugging after opening a chat. Submit one fictional message. Reconnect and run the connect command again. Use Retry sync. The same queued message should arrive once. If the group changed, review and manually recompose the draft instead of silently sending it to new people.
5. Choose **Disconnect phone** in the browser to revoke the link, or use the phone's disconnect button when online. Remove forwarding with `bash scripts/alpha-usb.sh disconnect`. Removing forwarding alone does not revoke access. Turn off USB debugging after the test.

## Boundaries and recovery

- The service binds to loopback. If linking fails, check the laptop server, adb authorization, the forward and the code's age. A friend invite is different from a phone code.
- The companion credential stays in memory and expires after at most one hour or when its browser session ends. Signing out, disconnecting or revoking the parent device cuts off server access. An offline device learns about revocation on reconnect.
- Android stores submitted drafts by pairing session in app preferences. After process death, request a fresh code in the same browser session to recover any saved queue. Explicit disconnect clears the active queue when possible. Inaccessible stale data can remain locally. Clear test app storage and browser data after testing. The server database is .local/alpha1.sqlite.
- The live build covers direct and group chat, replies, reads, retry and member removal updates. Add friends, manage membership and manage meetups in the browser. Native passkey sign-in, encrypted storage, production key management, background push and a hosted transport are separate work.
- The local sample preview is still the default Flutter mode. The live build uses a separate Android application ID, dev.orbit.friends.orbit.alpha. Use separate clean checkouts for the preview and USB build because their generated Android platform settings differ.

## Developer handoff

The browser manages links at /v1/alpha/link. The phone uses /v1/alpha/phone for pairing, profile, unlink and the [delivery operations](ALPHA1.md). The [shared Dart package](../packages/alpha_dart/README.md) owns retries and sync. The Flutter entry point selects apps/mobile/lib/alpha/phone_screen.dart with ORBIT_USB=true. Keep the same dependency and call PhoneInbox from the redesigned screens. Do not copy sample friends into live rooms or overwrite the mobile directory during integration.

To rebuild from apps/mobile with Flutter 3.38.9, Java 17 and the Android SDK, use a clean checkout and run

~~~sh
bash tool/prepare_alpha.sh
flutter analyze
flutter test
flutter build apk --debug --dart-define=ORBIT_USB=true
~~~

## Link protocol for the mobile UI

All calls use POST, JSON and the exact local origin. Link administration runs in the trusted browser. The phone does not receive the browser's credential or set cookies. The two session IDs are distinct. Use the client in packages/alpha_dart/lib/phone.dart to keep transport details out of widgets.

| Caller | Path | Operation | Result |
| --- | --- | --- | --- |
| Browser | /v1/alpha/link | issue with browser session | Single-use code and deadline. Replaces the old phone credential. |
| Browser | /v1/alpha/link | status with browser session | linked flag and expiry when active |
| Browser | /v1/alpha/link | disconnect with browser session | Cancels unclaimed codes and revokes the link |
| Phone | /v1/alpha/phone | pair with normalized code only | Temporary bearer, mobile session, uid, alias and expiry |
| Phone | /v1/alpha/phone | profile with mobile session and bearer | Account and accepted friends |
| Phone | /v1/alpha/phone | list, watch, create, sync, send, read or remove | Same membership and ordering rules as the web delivery API |
| Phone | /v1/alpha/phone | unlink with mobile session and bearer | Ends the link and retires its queue identifier |

Use the room ID returned by create, including when the same direct conversation already exists. Keep one watch open per client. A change calls for a fresh list and a contiguous sync. Only advance the history cursor for events applied to the local view. Show pending sends separately and match them by author and client ID.

| Situation | Expected behavior |
| --- | --- |
| Offline after tapping Send | Persist the queued intent before clearing the field. Retry the same client ID. |
| App killed after server commit | Pair again under the same browser login. Replaying the saved intent returns the original event. |
| Membership revision changed | Hold the draft for review. Never change its revision and send automatically. |
| Removed member or blocked direct chat | Drop that room from history, the visible list and pending sends on resync. |
| Invalid or expired link | Return to pairing. Do not retry forever. A disconnected link cannot restore an older link's queue. |
| Explicit browser disconnect while offline | Server access stops immediately. The handset must reconnect before it learns about the change. |

## Automated checks

- `npm run check` runs the repository checks. The USB helper test substitutes a fake adb and never installs anything.
- `node tests/alpha-dart.mjs` uses the real loopback backend. Its restart check starts two Dart processes, drops a send acknowledgement and changes the group roster between processes. The direct message must appear once. The stale group draft must stay unsent.
- `CHROME_PATH=/usr/bin/google-chrome npm run alpha1:smoke` after building exercises the browser pairing panel, Android API, cross-client replies and browser disconnect.
- The Android workflow checks formatting, analyzes Flutter, runs widget tests and builds the APK. A separate emulator job installs that uploaded artifact on a disposable virtual phone. Check both jobs before reporting an emulator pass. A physical handset still needs a separate rehearsal.
