# ORBIT Alpha 1 development progress

## 20 December 2026

Current integration branch: `codex/alpha1-android-integration`. Muse is working separately on M03 at `muse/alpha1-m03`.

| Work | State | Evidence |
| --- | --- | --- |
| Linked Android M01/M02 | Verified historical USB rehearsal | Android 14 emulator and browser pilot at 58a4089d |
| A03 local friends slice | Implemented on connected Android | Create and accept invites, block/unblock. Backend and five-client Dart checks pass. Browser pilot passed at fcf3d8cf. Android format and analysis passed at fcf3d8cf. New friend widget test failed before APK build. Test now waits for the enabled action to render after text entry and checks the actual request. Rerun Android CI. |
| A02 network delivery core | Implemented isolated foundation | Three embedded and three real PostgreSQL server scenarios passed at 42e6f1e. Migration 002 adds session-bound delivery and migration 003 adds relationships and room creation. All five embedded scenarios pass. Check server CI for the newest commit. No live service or credentials. |
| A03 network sessions slice | Implemented internal lifecycle | Hashed opaque tokens, rotating refresh, absolute expiry, reuse invalidation, logout and device enforcement. External provider and physical device proof absent. |
| A03 / A04 network friends and room slice | Implemented internal methods | Hashed invites, acceptance, block/unblock, unique direct-room creation, group permissions and scoped room listing. No public transport. |
| A04 independent internet messaging | Pending | Needs authenticated network service, connected client, security gates and two physical devices. |
| A05 CP02 reviewed encryption | Pending | Isolated browser experiment only. |
| A06 connected edits and deletes | Pending | Existing replies, reactions, reads and retry remain in USB rehearsal. |

### Rerun

- Root: `npm ci && npm run check` (55 Node tests and build passed after the friends slice).
- Dart 3.10.7: `dart analyze packages/alpha_dart && node tests/alpha-dart.mjs` (all four cross-client scenarios passed).
- Network: `npm ci --prefix services/network --ignore-scripts && npm test --prefix services/network` (five embedded database scenarios passed).

Check the branch's Actions runs to obtain current Flutter, APK and PostgreSQL server evidence. Local browser executable was missing, so browser smoke evidence came from the successful GitHub pilot.

### Next actions

1. Check Flutter widget, APK and emulator results for the friends checkpoint. Correct any failures without editing Muse's branch.
2. Check PostgreSQL server session concurrency tests on the newest network commit.
3. Implement managed provider/device proof, authenticated HTTP transport for the internal session and friend/room APIs, and a separate Android network adapter after privacy gating. Keep the local rehearsal compatible with M03.

No public deployment or real user data. The network core accepts deliberately synthetic packets and must remain internal. No claim of end-to-end encryption.
