# ORBIT Alpha 1 development progress

## 20 December 2026

Current integration branch: `codex/alpha1-android-integration`. Muse is working separately on M03 at `muse/alpha1-m03`.

| Work | State | Evidence |
| --- | --- | --- |
| Linked Android M01/M02 | Verified historical USB rehearsal | Android 14 emulator and browser pilot at 58a4089d |
| A03 local friends slice | Implemented on connected Android | Create and accept invites, block/unblock. Backend and five-client Dart checks pass. Browser pilot passed at fcf3d8cf. Initial new widget test failed at fcf3d8cf. Fixed and verified Flutter format, analysis and widget tests at 42e6f1e. [Android APK/emulator run](https://github.com/Rokib1605/Orbit/actions/runs/50657601929) built the debug APK successfully. 36 widget tests passed, 3 missing screenshot references skipped. The Android 14 emulator passed pairing, live response, swipe reply, Bangla group message, RSVP and revocation on the built APK. The new friends screen has widget and Dart/HTTP coverage. Physical phones remain untested. [APK artifact](https://github.com/Rokib1605/Orbit/actions/runs/50657601929/artifacts/17378497872). |
| A02 network delivery core | Implemented isolated foundation | Five embedded and five real PostgreSQL server scenarios passed at 29aa237c ([CI run](https://github.com/Rokib1605/Orbit/actions/runs/50657901807)). Six migration/session/relationship scenarios passed in real PostgreSQL CI at 3cb2d801 ([run](https://github.com/Rokib1605/Orbit/actions/runs/50658044349)). Eight scenarios pass in both embedded and PostgreSQL 17 server CI at 70053b28, including versioned dispatch and two Dart clients ([network run](https://github.com/Rokib1605/Orbit/actions/runs/50658356347)). No live service or credentials. |
| A03 network sessions slice | Implemented internal lifecycle | Hashed opaque tokens, rotating refresh, absolute expiry, reuse invalidation, logout and device enforcement. External provider and physical device proof absent. |
| A03 / A04 network friends and room slice | Implemented internal methods | Hashed invites, acceptance, block/unblock, unique direct-room creation, group permissions and scoped room listing. No public transport. |
| A04 versioned network contract slice | Tested isolated transport | Independent Dart v1 client, two synthetic sessions, loopback transport and real database operations. No APK network mode or remote service. |
| A04 independent internet messaging | Pending | Needs authenticated network service, connected client, security gates and two physical devices. |
| A05 CP02 reviewed encryption | Pending | Isolated browser experiment only. |
| A06 connected edits and deletes | Pending | Existing replies, reactions, reads and retry remain in USB rehearsal. |

### Rerun

- Root: `npm ci && npm run check` (55 Node tests and build passed after the friends slice).
- Dart 3.10.7: `dart analyze packages/alpha_dart && node tests/alpha-dart.mjs` (all four cross-client scenarios passed).
- Network: `npm ci --prefix services/network --ignore-scripts && ORBIT_DART_CONTRACT=1 npm test --prefix services/network` (eight scenarios passed locally with Dart).

The [latest browser pilot](https://github.com/Rokib1605/Orbit/actions/runs/50658356360) passed. The linked Android Actions run passed both build and emulator. The APK artifact includes SHA256SUMS and expires on 3 January 2027. The APK was built from 42e6f1e, and later network-only commits do not alter the Android package. Local browser executable was missing, so browser smoke evidence came from the successful GitHub pilot.

### Next actions

1. Review and integrate M03 when Muse submits it, then rerun the Android emulator and related tests. Correct failures without editing Muse's branch.
2. Build on the verified network v1 Dart and database contract. Retest both CI database environments after each contract change.
3. Implement managed provider/device proof, authenticated HTTP transport for the internal session and friend/room APIs, and a separate Android network adapter after privacy gating. Keep the local rehearsal compatible with M03.

No public deployment or real user data. The network core accepts deliberately synthetic packets and must remain internal. No claim of end-to-end encryption.
