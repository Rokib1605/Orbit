# MA63 — Flag surface audit

Scope: `apps/mobile` local only, no push. Audited
`lib/core/feature_flags.dart` (`BackendFlag`/`FlagMirror`/
`CoreGate`/`parseFlagSpec`), `PrototypeFlagResolver` +
`prototypeEnabled` + `EnvironmentConfig` in
`lib/core/network.dart`, every per-feature flag class, all
lib usages, and UI labels. Exhaustive tests:
`test/ma63_flags_test.dart` (26 tests, incl. the full
8 flags × 3 environments × requested × ack = 96-cell
`FlagMirror` matrix).

Headline: **nothing is requested-on anywhere in `lib/`**
(the only `true` construction is the test-only
`MlsFeatureGate.lab` const). Every controller/screen
defaults to its flag class's default constructor (all off),
`forEnvironment` factories, `PrototypeFlagResolver`,
`FlagMirror.labelFor` and `parseFlagSpec` have **no lib
caller** (tests only), and `EnvironmentConfig.fromDefines`
is read only for the Network Lab badge. So the shipped
surface is all-off/preview; the risks below are in the
flag *semantics* an integrator would inherit.

## Matrix

`req` = explicitly requested-on. Ack = synthetic-data
acknowledgement mirror (`ADDA_SYNTHETIC_DATA=1`).

| Flag | Surface (file) | Default | Lab req | Staging req, no ack | Staging req + ack | Prod req (+ack) |
|---|---|---|---|---|---|---|
| `b01` Presence | `FlagMirror` only (`core/feature_flags.dart`) | off | on | on | on | **forced off** |
| `b03` Call signalling | `FlagMirror` only | off | on | on | on | **forced off** |
| `b05` Meetups | `FlagMirror` + `MeetupBackendFlags` (`m04/meetup_backend.dart`) | off | on | off (ack req) ✅MA66 | on | **forced off** |
| `b05` Polls | `PollBackendFlags` (`m04/poll_backend.dart`) | off | on | off (ack req) | on | **forced off** |
| `b06` Scheduled | `FlagMirror` only | off | on | on | on | **forced off** |
| `b07` Chat prefs | `FlagMirror` only | off | on | on | on | **forced off** |
| `a07` Push | `FlagMirror` + `PushBackendFlags` (`m04/push_backend.dart`) | off | on | on | on | **forced off** |
| `a07` Attachments | `FlagMirror` only; `BackendAttachmentRepository` (`m04/media.dart`) has no flag check ⚠N2 | off (mirror) | on (mirror) | on | on | **forced off** (mirror only) |
| `a05` MLS | `FlagMirror` + `MlsFeatureGate` (`core/mls.dart`) | off | on | **off (lab only)** ✅G1 | **off (lab only)** | **forced off** |
| `core` messaging | `FlagMirror` + `CoreGate` (`core/feature_flags.dart`), used by `MultiRoomController` (`m04/connected.dart`) | off | on | off (ack req) | on | **forced off** |
| `core`/`history` paging | `HistoryBackendFlags` (`m04/history_backend.dart`) | off | on | off (ack req) ✅G3 | on | **forced off** |
| verified provider | `AccountFlags.effectiveVerifiedProvider` (`m04/account.dart`) | off | on | on | on | **forced off** ✅G2 |
| passkeys | `AccountFlags.effectivePasskeys` | off | on | on | on | **forced off** ✅G2 |
| recovery | `AccountFlags.effectiveRecovery` | off | on | on | on | **forced off** ✅G2 |
| device-approval lab | `AccountFlags.effectiveDeviceApprovalLab` | off | on | on | on | **forced off** |
| `ORBIT_USB` (`usbLab`) | compile-time define + `usbAlphaEnabled` guard (`core/feature_flags.dart`, wired in `main.dart`) | off | on (lab only) | **forced off** ✅MA66 | **forced off** | **forced off** ✅MA66 |

Environment source itself is fail-closed:
`EnvironmentConfig.parse` defaults to lab/loopback,
staging/production require an explicit non-loopback
https endpoint, production additionally requires
`ADDA_PRODUCTION_APPROVED=true`, unknown `ADDA_ENV`
throws. `ADDA_ENV`/`ADDA_API_URL`/
`ADDA_PRODUCTION_APPROVED` are the only env defines.

## Usages and UI labels

- `core`: `MultiRoomController.flagMirror`
  (default `FlagMirror.defaults`) drives `coreGated` /
  `coreGateLabel` banner in `connected_conversation.dart`
  ("preview … not available … drafts stay on this device.
  Account settings still work" / on: "preview
  (synthetic/lab only). Not end-to-end encrypted yet") and
  `coreGateBlocksContent` unavailable-preservation.
  `CoreGate`: 14 content ops gated iff core off, 12
  account ops never gated, unknown ops (incl. flag-owned
  `meetup_*`/`poll_*`/`push_*`/`attachment_*`/`call_*`/
  `schedule_*`/`chat_pref_*`/`presence_*`/`mls_*`) fail
  closed as gated ⚠N6.
- Meetups: controller `enabled`/`statusLabel`
  (`syntheticMeetupBackendLabel` "Local synthetic meetups
  — backend meetup sync is off in this build",
  `meetupBackendUnavailableLabel` "nothing was sent or
  saved on the server"); panel in Spaces.
- Polls: repository throws `pollBackendOffLabel` before
  any transport call; `pollBackendPreviewLabel` says
  preview/synthetic + not E2EE. No UI wired yet.
- Push: `PushRegistrationController.backendEnabled`
  refuses with `pushBackendOffLabel` ("off in this build
  — no notifications will be delivered"), synthetic
  tokens refused; registered label states no dispatch.
- History: `backendHistoryEnabled` gates
  `loadOlderMessages`; `localHistoryLabel` ("backend
  history paging is off in this build") vs
  `backendHistoryLabel` ("lab/synthetic server");
  hidden-stub label is neutral "Message unavailable".
- MLS: `assertEnabled` throws "MLS is disabled (flag
  a05 off)…"; synthetic engine additionally needs
  `effectiveLabSynthetic`.
- Account: verified/passkey/recovery/device-approval
  labels + Continue/enroll buttons now read the
  `effective*` getters ✅G2 (widget-tested in production).
- Mirror-only flags' features carry their own honest
  copy instead of `labelFor`: presence opt-in switch
  default hidden (`network_ui.dart`), call labels
  "Signalling only — no audio/video media…"
  (`call_screen.dart`, `m04/calls.dart`), scheduled
  local-preview never sends (`m04/scheduled.dart`),
  synthetic transfer labels (`m04/attachments.dart`).
  `FlagMirror.labelFor` itself is unused in lib ⚠N2.
- `parseFlagSpec`: strict, fail-closed (unknown/
  malformed/case/trailing comma throw, >256 chars
  throws, error never echoes input, duplicate
  last-wins, empty = all-off). No lib caller.

## Gaps fixed in MA63 (flag files only)

- **G1 MLS staging leak** (`lib/core/mls.dart`):
  `MlsFeatureGate.effectiveEnabled` used the generic
  resolver (production-only forcing), so staging
  requested-on enabled MLS, contradicting "a05 lab only"
  in its own header and `FlagMirror`. Now lab-only;
  `effectiveLabSynthetic` inherits it.
- **G2 Account raw bools** (`lib/m04/account.dart`):
  `verifiedProvider`/`passkeys`/`recovery` had no
  environment gating and the UI read the raw constructor
  bools, so production + `true` showed/enabled them;
  `forEnvironment` also dropped them. Added
  `effectiveVerifiedProvider`/`effectivePasskeys`/
  `effectiveRecovery`, factory params, and switched the
  same-file UI labels/buttons to the effective getters.
- **G3 History staging ack** (`lib/m04/history_backend.dart`):
  `history` is a `core` content op, but
  `HistoryBackendFlags` had no synthetic-ack field, so
  staging requested-on bypassed the core ack gate. Added
  `syntheticAck` (default false) mirroring
  `FlagMirror.core`/`PollBackendFlags`.
- **G4 Resolver widening** (`lib/core/network.dart`):
  `PrototypeFlagResolver.resolveIn(env, …)` ignored the
  resolver's own config, so a production resolver could
  resolve as lab. It now only narrows. Also corrected
  the stale MA36 doc claiming `b05`/`b07`/`a07` do not
  exist in this tree.

`lib/core/feature_flags.dart` needed no code change:
matrix, labels, `CoreGate` and parser already match
the contract summary in its header.

## Noted, not fixed (overlaps / needs Muse 1 decision)

- **N1 `b05` staging inconsistency:** ✅ RESOLVED MA66
  (Muse 1 decision: one `b05` rule). Meetups now require
  the staging synthetic ack exactly like polls, in
  `MeetupBackendFlags`, `FlagMirror.effective(b05)`, the
  meetup repository gate and the controller; server
  `unavailable` is indistinguishable/final for both.
- **N2 Mirror-only flags** (`b01`/`b03`/`b06`/`b07`,
  attachments half of `a07`): no client flag check at
  their op call sites (`network_ui.dart`,
  `m04/connected.dart` `chat_pref_list`,
  `m04/call_signalling.dart`, `m04/media.dart`); the
  server `unavailable` is the only gate and `labelFor`
  is never shown. Wiring `FlagMirror` into those files
  is outside flag files.
- **N3 Default environment is lab** in every flag class
  and `FlagMirror`: `Flags(requested: true)` without an
  environment is lab-on even in a production build if an
  integrator forgets `forEnvironment`. No lib caller does
  this today; flipping the default would break the
  lab-preview test surface wholesale. Integrator rule:
  always construct via `forEnvironment`.
- **N4 `FlagMirror.requested` is an exposed mutable
  set** despite the "immutable" doc; a caller mutating
  its set after construction changes the mirror. Fixing
  needs a non-const copying constructor (breaks const
  usages). Same for the set returned by `parseFlagSpec`.
- **N5 `ORBIT_USB`** ✅ RESOLVED MA66 (High guard):
  `usbAlphaEnabled` in `core/feature_flags.dart`, wired
  in `main.dart` — alpha UI only in explicit lab/debug
  with no production approval; production, staging,
  unknown env, or `ADDA_PRODUCTION_APPROVED=true` in any
  env fails closed to the normal UI.
- **N6 `CoreGate.isGated`** returns true for all
  flag-owned ops (unknown = fail closed) even when
  their own flag is on; correct as a core gate, but
  callers must not use it as the meetup/poll/push gate.
- **N7 Passkey "Try" / recovery "Check" buttons** stay
  enabled when their flag is off; both fail honestly
  (unavailable gateway / format-only check, "no account
  was restored") and `m04_ma03_account_test` expects the
  Try flow, so disabling them is an overlap decision.
- **N8 Label under-claim:** `labelFor` on a staging
  effective flag says "preview (synthetic/lab only)".
  Safe direction (never over-claims), left as is.

## Verification

- `flutter test test/ma63_flags_test.dart` — 26 passed.
- Regression: `ma36_audit`, `ma38_ma39`, `ma16_mls`,
  `a_ui_02_history`, `ma37_push_mls`, `ma51_poll` —
  67 passed; `m04_ma03_account` — 24 passed, 3 skipped.
- `flutter analyze` on changed files + new test —
  no issues. Full suite not run (coordinator).
- No report/manifest edited; no push.

## MA66 resolution (Muse 1 decisions, local, flags off)

- **N1 / one `b05` rule:** `MeetupBackendFlags.syntheticAck`
  (default false, `forEnvironment` param) with the exact
  `PollBackendFlags` formula; `FlagMirror.effective(b05)`
  staging ack-gated like `core`. `BackendMeetupRepository`
  now gated like `BackendPollRepository` (flags default
  off, throws `syntheticMeetupBackendLabel` before any
  transport; integrators pass the same flags to repo +
  controller, mismatch fails closed). Controller: staging
  no-ack = disabled/synthetic label/no RPC; a server
  `unavailable` = `MeetupBackendState.unavailable` +
  `meetupBackendUnavailableLabel`, stale list cleared,
  create/rsvp/cancel surface the same label with no local
  change — indistinguishable cause, same as polls.
- **Mirror never authority:** documented in
  `feature_flags.dart`; `FlagMirror.effectiveById` makes
  unknown flag ids off in every environment (known ids =
  `effective`); mirror-on + server `unavailable` still
  unavailable for meetup and poll (tested).
- **N5 / `ORBIT_USB` High guard:** `usbAlphaEnabled`
  (pure, testable) + `main.dart` wiring from
  `ORBIT_USB`/`ADDA_ENV`/`ADDA_PRODUCTION_APPROVED`
  defines. Lab/debug + not production-approved only;
  everything else normal UI. Stricter than the decision
  minimum (staging also blocked: alpha UI is a lab tool).
- Tests: `test/ma66_b05_usb_test.dart` 14 passed;
  targeted `ma66`+`ma63`+`a_ui_01_meetups`+`ma51_poll`
  75 passed; regression `ma41`/`ma51_rev04`/`ma53`/
  `ma62`/`ma38_ma39`/`ma36` 105 passed (existing meetup
  repository constructions now pass lab opt-in flags).
  `flutter analyze` on 11 changed files: no issues.
  Full suite not run (coordinator). No report/manifest
  edited; no push. Remaining gaps: N2/N3/N4/N6/N7/N8
  unchanged; no lib caller wires meetup/poll flags on.
