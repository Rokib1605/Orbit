# Muse 2 next assignment — Adda Android P25–P40 (B100-C, 2026-12-29)

Copy-paste ready for Muse 2 (Android lead). Supersedes the
MA33–MA36 assignment in `MUSE2_ASSIGNMENT.md` for sequencing;
its comfort-UX, honesty and delivery rules still apply verbatim.

---

ADDA — MUSE 2 ASSIGNMENT P25–P40 (Android, contract-first)

Context: backend is at union515 (B98). **Production 48/100,
0/56 promoted, all production flags OFF.** B85–B92 hardened
attachments/notifications/calls server-side against synthetic/
fake providers; B93–B95 added metrics, presence batching and a
load harness (≤50 synthetic clients, no capacity claim);
B96–B98 hardened deployment templates (unverified without a
Docker host). Owner gates (Zitadel/domain/App Links, OpenMLS
audit, FCM/KMS/object-store/TURN, staging/signing/phones,
Docker/DB-TLS, `npm audit`, workflows, merge to `main`) are in
`docs/ADDA_PRODUCTION_BLOCKERS.md` — build to the contracts so
each gate, when cleared, is a configuration change, not a rewrite.

RULES (unchanged, non-negotiable)

- **Android only: `apps/mobile/**` plus your own report.**
  Never edit `services/**`, backend docs, contracts, or
  `.github/workflows/**` (403-blocked anyway). Report contract
  mismatches to Muse 1; do not invent workarounds or new ops.
- **Contract-first:** for each P-item, cite the contract doc/op
  shapes you built against in your report. If a shape is missing,
  stop that item, file the exact gap, move to the next item.
- Build on P17–P24 (9 files taken verbatim at B76, 3 preserved;
  voice/picker/permissions/notifications/PiP/call-audio groundwork).
  Do not regress them; P17–P24 device smoke is still owed — fold
  it into P40, do not claim it done from emulator runs.
- No fake features: unfinished/provider-gated actions are hidden
  or labelled preview/`provider_unconfigured`. No fake encryption,
  no plaintext fallback, no simulated delivery/push/calls
  presented as real. Friendship-first; Fusion/Truth Pulse
  labelled simulated; Bluff Meter is a group-vote game.
- Comfort UX: midnight `#0E151D`, surfaces `#1D2732`, mint
  `#A1F7D2`, lilac `#C4B3FF`, gold `#F9DA82`; Space Grotesk/DM
  Sans + Bengali fallback; Bangla + English together; 360×720
  first; 48-unit targets; 16-unit message text; large text,
  screen-reader labels, focus return, reduced motion, contrast.
  Five destinations (Chats, Live, Moments, Spaces, Profile);
  composer always reachable; no grid of 56 buttons.
- Dedicated `muse/` branch, no force-push, never merge to `main`.
  Commit per P-item (message starts with the P-ID), batched
  pushes, verify remote head moved before claiming a push.
  Report per item: ID, commit SHA, tests actually run with
  counts, headless-vs-device honesty, what is mocked/blocked,
  contract mismatches, screenshots for UI changes, APK link +
  SHA-256 only if CI actually built it.

PRIORITIES P25–P40 (in order; skip-and-report if contract-blocked)

P25 Contract-conformance harness. Golden-shape tests for every
RPC op the app calls (sessions/devices/history/meetups/
notifications/calls/MLS coordination/attachments), driven from
the published contracts; a mismatch fails the test, not the
user. This is the foundation for P26–P36 — do it first.

P26 Auth-ready shell (flag OFF). OIDC+PKCE ceremony UI states
(sign-in, passkey prompt placeholder, MFA, signed-out landing,
revoked-device clean state) wired to contract shapes only;
App Links intent handling ready for the owner domain. Mock-IdP
lab build only; no fixture identity in deployed flavour.

P27 Sessions & devices. `sessions_list`/`logout_all` UI, device
list with created/last-seen/thumbprint, trusted-device and
revoke flows, Keystore proof-of-possession (private keys never
leave device). Respect last-device-revoke refusal copy.

P28 History, outbox, offline. Backward cursor pagination (no
sync-widening), join-floor redaction respected (never render
what sync redacts), accepted ≠ delivered ≠ read exactly as
contract; drafts/outbox retry/failed-send-keeps-text; unread,
search and back-position preserved across process death.

P29 Attachments client. Resumable/chunked upload UI to the
25 MiB canonical cap, digest verification, grant/replay/
revocation states, pause/resume on network change, clear
provider-unconfigured state until object store lands (B85–B88
server semantics; synthetic store is lab-only).

P30 Notifications client. Preferences + muted conversations,
content-free push handling, FCM token register/refresh/
unregister lifecycle against contract, wakeup/coalesce-aware
sync-on-push. Real FCM stays `provider_unconfigured` until the
owner Firebase project exists — build and label, don't simulate.

P31 Meetups. Create/list/RSVP/cancel, location visible only to
authorised members, Asia/Dhaka times with Bangla formatting,
30-min/10-min reminder UX that never promises OS delivery it
cannot guarantee.

P32 MLS client boundary (flag `a05` OFF). Key-package register/
claim/status and group-state UI states against coordination ops;
secure local-store design aligned to `ADDA_KEYSTORE_CONTRACT.md`;
epoch/suspension states rendered fail-closed. No library, no
crypto, no E2EE wording until B81 exit criteria + audit clear.

P33 Call signalling states. Offer/answer/ICE exchange UI
(calling, ringing, busy, answered-elsewhere, timeout, reconnect,
block-mid-call) exactly matching B89–B92 arbitration semantics,
including idempotent retry behaviour. Signalling only.

P34 WebRTC media readiness. Capture the real Android SDP
attribute set and report it to Muse 1 **before** anyone enables
`b37_webrtc_hardening`; ICE/TURN configuration surface ready for
owner TURN host/secret; no media claim until two-phone proof.

P35 Permissions & audio routing. RECORD_AUDIO/CAMERA/
POST_NOTIFICATIONS declaration review, runtime-permission flows
with Bangla rationale, call-audio routing (earpiece/speaker/
Bluetooth), interruption handling. (Carried from P24 debt.)

P36 Picture-in-picture & call UX. PiP entry/exit, ongoing-call
notification, return-to-call affordance, reduced-motion and
large-text call screens. (Carried from P24 debt.)

P37 Accessibility & Bangla polish. Full pass at 360×720: shaping/
wrapping, mixed Bangla/English, TalkBack labels and focus order,
contrast, 200% text, reduced motion, 48-unit targets audit with
a written checklist result per destination.

P38 Entry-level performance. Cold-start, scroll and sync budgets
measured on the lowest-spec emulator profile available and
labelled as emulator numbers; image/memory discipline for
low-RAM devices; no flagship-only assumptions.

P39 CI/APK discipline. `flutter analyze` + `flutter test` +
Kotlin compile proof via CI emulator on every push; APK
readback (filename, variant, SHA-256) reported from the actual
artefact or explicitly "readback unavailable" — never guessed.
Adda-branded debug APK from the integration branch is the goal.

P40 Two-phone acceptance pack. Scripted owner checklist covering
P17–P24 smoke + P26–P36 flows, exact build SHA, expected result
per step, and a results template. You prepare it; only the
owner's physical phones can pass it. Include entry-level device.

SEQUENCING NOTES

- P25 first; P26–P32 are contract wiring and can parallelise
  after it; P33–P36 are the call stack in dependency order;
  P37–P40 close the cycle. If an owner gate clears mid-cycle
  (e.g. Firebase project lands), Muse 1 will re-sequence in
  writing — don't self-promote a gated feature.
- Continue independently without waiting for review; document
  blockers and move on. Muse 1 reviews wiring against contracts,
  integrates, and owns backend/tracker. ChatGPT final review and
  owner approval still gate merge to `main`.

---
