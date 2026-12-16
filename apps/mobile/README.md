# ORBIT · CP01 Android conversation preview

Flutter + Riverpod + Material 3 phone UI against a replaceable in-memory
fixture repository. Synthetic data only: no backend, no production auth,
no device permissions, no encryption claims. The persona switcher is a
fixture preview, not sign-in.

## SDK versions used

- Flutter 3.38.5 (stable), Dart 3.10.4
- JDK 17 (Temurin 17.0.21)
- Android SDK platform 36, build-tools 36.0.0
- `flutter_riverpod` pinned by `pubspec.lock`
- minSdk 26 (adaptive vector launcher icon, no binary icon assets)

## Startup

```sh
cd apps/mobile
sh tool/restore_gradle_wrapper.sh   # once after cloning (see below)
flutter pub get
flutter run            # device or emulator
```

## Verify

```sh
dart format lib test
flutter analyze
flutter test
flutter build apk --debug
```

Widget tests cover 360×720, large text, long Bangla, empty search, a
blocked send with retained text, two personas, draft leave/return, and
back navigation with the keyboard open. `test/screenshot_test.dart`
renders inbox / direct / group / Magic goldens at 360×720
(`flutter test --update-goldens test/screenshot_test.dart`).

## Fixture contract

`assets/pilot.json` is a byte-identical copy of
`packages/contracts/pilot.json`; `test/fixture_test.dart` fails if they
drift. Message `minutes` map to timestamps relative to one injected
clock (`clockProvider`). An empty room name is a direct chat with the
other member. Identity state (`personaProvider`) and navigation state
(`shellIndexProvider`, `openRoomProvider`) are separate; switching
persona clears navigation.

## Known limitations

- Local preview only. Nothing is persisted across restarts and nothing
  leaves the phone. Drafts, saves, mutes, RSVPs, requests, blocks and
  session revocation are in-memory.
- Live is an honest empty state; Magic previews are labelled and inert.
  No F37–F56 experiments.
- Space Grotesk / DM Sans family names are declared with Noto fallbacks
  (including Bengali). Font files are not bundled in this branch because
  its delivery channel accepts text files only; the same reason the
  Gradle wrapper jar travels as `tool/gradle-wrapper.jar.b64` with a
  restore script. Screenshot goldens are binary and likewise generated
  locally, not committed.
- Message content is never written to debug logs.
