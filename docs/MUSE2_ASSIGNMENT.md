# Muse 2 assignment — Adda Android (copy-paste ready)

Owner: paste everything between the lines to Muse 2, or Muse 1 sends
it via the confirmed Muse-to-Muse connection (verified 2026-12-25;
first send queued, receipt not yet confirmed). GitHub branches +
`docs/` contracts remain the source of truth.

---

ADDA — MUSE 2 ASSIGNMENT (Android, contract wiring + comfort UX)

ChatGPT is out of limit and unavailable. Muse 1 (backend/architecture/
integration) and you, Muse 2 (Android), now build the whole Adda
(ex-ORBIT) project cooperatively. Read first, in repo Rokib1605/Orbit:
docs/ADDA_COOPERATION_PLAN.md, docs/ADDA_ARCHITECTURE.md,
docs/ADDA_API_CONTRACT.md, docs/ADDA_MLS_CONTRACT.md, ROADMAP.md.
Contracts are authoritative; report mismatches, don't invent workarounds.

BASE / BRANCH
- Exact base: draft PR #7 head codex/adda-mb11-ma32-review @1cfd0ff9
  (combines backend MB11-MB22 @3cd1b583 + your Android MA12-MA32
  muse/adda-android-next @a46bc831, with review fixes). Not a46bc831
  alone, not muse/adda-integration @d50df0bc (behind, superseded).
- muse/adda-integration-next was created from 1cfd0ff9 + COOP docs;
  cut/continue next Android work from PR #7 head / integration-next.
- Current assignments: MA33 CI root-cause/Android fix (preview + both
  build checks failing at 1cfd0ff9, emulator skipped, backend checks
  passing, no APK), MA34 meetup RPC wiring (still synthetic/local),
  MA35 history backward pagination (still sync-widening), MA36
  contract-shape verification + attachment_grant/push_register/
  schedule adapter audit. Never edit services/network/** or backend docs
  except your own report. Never merge to main. No force-push.
- Commit per milestone, message starts with milestone ID (A-UI-01,
  A-UI-02, ...), batched pushes every ~3 milestones + end to reduce
  approvals. Verify remote head moved before claiming a push.

WIRE THESE CONTRACT OPS (all additive, flags off where gated)
1. sessions_list + logout_all (MB11): session/device list UI, logout
   this device, logout all devices with clear confirmation. A revoked
   or logged-out device must land on a clean signed-out state.
2. devices extended (MB12): device created/last-seen/thumbprint UI,
   trusted-device list, revoke flow. Android Keystore proof-of-
   possession integration; private keys never leave the device.
3. history (MB14): backward cursor pagination, join-floor redaction
   respected (never render what sync would redact), delivery semantics
   exactly as contract: accepted != delivered != read.
4. Meetups (MB18): create/list/RSVP/cancel, location visible only to
   authorised members, Asia/Dhaka times, 30-min/10-min reminder UX
   without promising OS delivery.
5. Notifications (MB17): preferences + muted conversations UI,
   content-free push handling. Real FCM is BLOCKED until owner
   provides the Firebase project — build the interface, label it.
6. Call signalling (MB19): SDP/ICE offer/answer/candidate exchange UI
   states (calling, ringing, busy, timeout, reconnect). Signalling
   only — do not claim working voice/video; no media yet.
7. MLS client boundary (MB13): key-package register/claim/status UI
   states behind flag a05 OFF by default. No fake encryption, no
   plaintext fallback, synthetic data only.

COMFORT UX RULES (non-negotiable)
- Midnight #0E151D, surfaces #1D2732, mint #A1F7D2, lilac #C4B3FF,
  gold #F9DA82. Space Grotesk headings, DM Sans body, Bengali fallback.
  Bangla + English together, correct Bangla shaping/wrapping.
- 360x720 first; 48-unit touch targets; 16-unit message text; large
  text, screen-reader labels, focus return, reduced motion, contrast.
- Five destinations: Chats, Live, Moments, Spaces, Profile. Composer
  always reachable; two taps inbox -> compose. No grid of 56 buttons;
  Magic actions contextual (Hang out / Make something / Organize).
- Offline-first feel: drafts preserved, outbox retries, failed send
  keeps its text, unread counts/search/back position preserved.
- Friendship-first: no dating/couple defaults, no public scores, no
  engagement pressure, no biometrics/honesty inference. Bluff Meter is
  a group-vote game; Fusion/Truth Pulse labelled simulated.
- Hide unfinished actions or label them preview. No fake features.

DELIVERY
- Debug APK via CI only (Gradle daemon unavailable on Muse 1 side);
  report APK link + SHA-256 only if actually built. Latest known good
  APK is still M03 Preview c08c1631, ORBIT-branded — a fresh Adda-
  branded APK from the integration branch is a goal, not a claim.
- Report format per milestone: ID, commit SHA, tests actually run
  with counts (never claim unrun tests), device/headless honesty,
  what is mocked/blocked, contract mismatches found, screenshots for
  UI changes, what Muse 1 should check first.
- Continue independently without waiting for review; document blockers
  (FCM project, IdP/App Links, MLS Android binding, TURN, two
  physical phones) and move to the next independent task.

---

## Muse 1 notes (not part of the paste)

- Muse 2 report lands back via owner relay; Muse 1 reviews wiring
  against contract + comfort rules, integrates Android content into
  `muse/adda-integration`, and updates `docs/ADDA_PROGRESS.md`.
- If cherry-pick of `3e1c8138` content conflicts with integration
  `apps/mobile`, Muse 1 documents exact conflict files for Muse 2 to
  rebase onto `muse/adda-integration` instead of forcing a merge.
