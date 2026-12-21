# ORBIT Alpha 1 development progress

## 20 December 2026

Current integration branch: `codex/alpha1-android-integration`. Muse submitted M03 at `muse/alpha1-m03`.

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

## 21 December 2026 — M03 integration

Muse's [M03 CI run #8](https://github.com/Rokib1605/Orbit/actions/runs/50656607531)
passed for `f1a131a34ccc8d870319f533dd0e6171dd928857`.
The [Muse artifact](https://github.com/Rokib1605/Orbit/actions/runs/50656607531/artifacts/17379215438)
is a separate preview; its reported APK SHA-256 is
`f0d9d4859d9ddea3aba1b34f5fe6fdc23bbfd738798b95d8688cca9ab79b6fb9`
(not independently verified against downloaded APK bytes here).

The integration takes the M03 mobile content changes relative to
`58a4089d`, preserving the newer connected friend screen and backend,
rather than merging Muse's main-parent snapshot. The USB build continues
to require a browser-issued link code and does not enter mock auth.
Preview-only onboarding, appearance, friend-code and account flows are
not backend authentication. Connected Live shows an unavailable state
without demo room names. Conversation swipe rows use stable room IDs.
Appearance storage failures do not prevent preview startup.

The integration branch now has two separately built Android packages:
`ORBIT-Alpha-M03-Preview` (local demo and mock login) and
`ORBIT-Alpha-USB` (paired development rehearsal). Both workflows run
format, analysis and tests; the USB workflow also exercises its APK on
Android 14. GitHub Actions results for the combined source are pending.
No device test or independent internet messaging is claimed by this
checkpoint. No real credentials or private messages should be used yet.

Next: verify combined CI, test preview onboarding/theme and USB friend
management on hardware, then continue the real network account/device
transport and guarded Android network adapter. Golden images absent
from the text-only commit must still be reviewed against actual renders.

Local combined-source checks: Dart formatting passed; root type check,
55 Node tests and web build passed. Flutter SDK is unavailable locally,
so Flutter analysis, tests and APK build depend on integration CI.

## 21 December 2026 — Muse takeover (ChatGPT paused)

Owner authorized Muse takeover through Alpha 2 on `muse/` branches.
Starting point: integration `cb021ff6` (M03 integrated). Branch:
`muse/alpha1-continuation` (connector-created; content = integration
tree + checkpoints below, cherry-pick at integration).

| Work | State | Evidence |
| --- | --- | --- |
| A01 CI coverage | Implemented | alpha-android, alpha-preview, network-core, pilot workflows now also trigger on muse continuation branches. Artifact-reuse filter stays integration-only, so muse builds are fresh. |
| A03/A04 HTTP transport | Implemented, simulated | `services/network/http.mjs`: loopback-only bind (remote requires explicit operator flag), Bearer access token, `/v1/rpc`, `/v1/session/refresh`, body limit, no body/token logging. Two synthetic clients over loopback: invite→accept (single-use)→direct room→Bangla envelope send→sync→refresh rotation→reuse kills family→logout. No provider/device proof, no public server. |
| A06 edits/deletes | Implemented, simulated | Migration 004 event kind/target; author-only edit/delete as ordered events, delete tombstone marker, edit-after-delete rejected, offline sync converges message+edit+delete. RPC `edit`/`delete`; Dart client methods. Legacy upgrade test now upgrades before first send (current code requires current schema); pre-upgrade sessions survive. |

Network suite: 10 pass locally (embedded PostgreSQL), Dart contract
scenario skipped without `ORBIT_DART_CONTRACT=1` (CI enables it).
Next: push + CI verification, Android network adapter (guarded),
group add/owner transfer, A08 meetup reminders, B05 polls prototype.
Real content remains disabled pending CP02 review + provider/device
proof + two physical phones.
- Also implemented locally (same checkpoint): B05 polls (migration 005,
  vote/change/close-idempotent), A08 reminder planner (30m/10m,
  revision invalidation, Dhaka labels), A04 group add-member with join
  floor + owner transfer, Dart HTTP transport with loopback guard.
  All new network tests pass locally; push/CI pending owner approval
  of the branch-creation card.
- B01 presence/typing (ephemeral, opt-in visibility, expiry), B06
  scheduled-message queue logic (roster-change fails safe), B03/B04
  call signalling state machine (decline/timeout beats late accept,
  idempotent hang-up): pure modules + tests passing. Media/WebRTC,
  push and provider integration remain pending.

## Section 8 handover (21 Dec 2026, Muse takeover pause point)

```text
ORBIT handoff
Mode and current writer = Takeover (ChatGPT paused), Muse
Branch and compare or PR link = muse/alpha1-continuation (compare vs codex/alpha1-android-integration cb021ff6; content diff, ancestry parent main)
Starting SHA / tested code SHA / pushed HEAD = cb021ff6 / ed36f0b1 / ed36f0b1bdf42dd84f985ae0955ae2c32db89b10
Last verified checkpoint and environment = B01/B06/B03-B04 logic, local embedded PostgreSQL + Node tests; no device/CI evidence on this branch yet
Completed since previous report = A03/A04 HTTP transport, A06 edits/deletes, B05 polls, A08 reminder planner, group add/transfer, Dart HTTP transport, B01 presence, B06 scheduled, call state machine
Current checkpoint and exact unfinished action = A01 CI triggers (workflow files blocked 403 for GitHub App), then A05/A07/A09/A10
Files changed and purpose = services/network/{http,polls,presence,scheduled,calls,reminders}.mjs + migrations 004/005 + tests; delivery/relationships/rpc/sessions extensions; packages/network_dart http transport + edit/delete; docs
API or database changes and rollback = migrations 004 (event kind/target), 005 (polls); additive only, rollback = stop using new ops, tables/columns harmless
Commands run and pass / fail / skip counts = network suite 10 pass earlier + polls/group/presence/scheduled/calls/reminders tests pass; Dart analyze clean; Dart contract scenario skipped without ORBIT_DART_CONTRACT=1
Actions links, APK mode, build SHA and SHA-256 = none on this branch yet (workflow trigger fix needed); last APKs are M03 preview f1a131a3 / integration USB
Screenshots or two-device evidence = none new; physical phones untested
Simulated features and missing real-device checks = all network work synthetic/loopback; provider, device proof, CP02, push, WebRTC media, staging pending
Failures, risks and dependencies = workflow push 403; branch ancestry; real content must stay disabled until CP02 + provider/device gates
Unpushed changes or patch location = workflow trigger edits local only (~/workspace/orbit-takeover/repo/.github/workflows)
Next three actions in order = 1) owner/ChatGPT apply workflow triggers + run CI 2) A05 CP02 library review 3) Android network adapter UI + two-client device test
Writer paused and ready for review = yes, at this checkpoint; resume on owner instruction
```
