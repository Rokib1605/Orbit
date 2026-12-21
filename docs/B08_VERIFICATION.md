# B08 — Adda Alpha-2 Candidate Verification Checklist

Status: **candidate NOT ready**. This checklist defines what must pass
before B01–B07 can be promoted. Several gates are still open (see
Missing Evidence); nothing here authorizes real user data, a public
listener, or staging users.

Baseline references (2026-12-21): integration
`codex/alpha1-android-integration` 5ba270fd (Adda rename);
`muse/b01-b06-hardening` d4de5132; `muse/b07-b02-continuation`
8516318e. Source of truth: `docs/ORBIT_PROGRESS.md`.

## 1. Feature-flag matrix (B01–B07)

Every feature ships behind its own flag, default **off**. Verify each
row twice: flag off (feature invisible, RPC rejected, no data written)
and flag on (acceptance evidence below). Flags must be killable
server-side without an app update.

| ID | Feature | Flag off check | Flag on acceptance | Automated evidence today |
|----|---------|----------------|--------------------|--------------------------|
| B01 | Typing + presence | No typing/online shown; `presence_set`/`typing_set`/`room_state` rejected | Two devices show typing, expiry ≤6s typing / ≤45s presence; hidden users never online; block hides both directions in shared groups; logout/revoke clears only that device | `presence.test.mjs` 4/4, `presence-scheduled.test.mjs` |
| B02 | Voice notes | No mic permission requested; recorder UI absent | Hold/lock/cancel/preview; cancel leaves no file; resumable upload; permission denial clean | `voice_note.dart` state-machine PASS only — **no real recording/upload yet** |
| B03 | 1:1 audio calls | Call buttons absent; `call_invite` rejected | Ring/accept/decline/cancel/busy/timeout/hangup; decline beats late accept; block/revoke ends call | `call-service.test.mjs`, `calls.test.mjs` — **signalling only, no WebRTC media** |
| B04 | 1:1 video | Camera never requested | Camera off by default; explicit consent; audio-only fallback; camera/mic released on hang-up | Consent check in `call-service.test.mjs` only — **no media** |
| B05 | Polls, availability, quiet hours | No poll/availability UI | Poll create/vote/close, direct+closed rooms rejected; availability friends-only with expiry; quiet hours correct in Asia/Dhaka incl. midnight wrap | `polls.test.mjs`, `availability-attachments.test.mjs`, `reminders.test.mjs` |
| B06 | Scheduled messages | No schedule UI; `schedule` rejected | Schedule/reschedule/cancel; cancelled or rescheduled job never sends; two workers deliver once; stale roster fails, never silently sends; restart recovers | `scheduled.test.mjs` 5/5 (embedded PG) |
| B07 | Chat controls | Prefs local-only defaults | Pin/archive/mute/read-receipt sync per account; saved messages; version conflict on multi-device edit; drafts stay local | `chat-controls.test.mjs` |

Cross-flag checks:
- [ ] All flags off = Alpha-1 behaviour, full regression green.
- [ ] Each flag on alone, then all on together.
- [ ] Flag flipped off mid-session: in-flight typing/scheduled/call
      state resolves safely (no stuck "typing", no orphan send).

## 2. Privacy review items

- [ ] CP02: independently reviewed MLS encryption, key verification,
      protected local storage — **OPEN GATE**. Base64 is not
      encryption; no real content until this passes.
- [ ] Real authentication: managed identity provider, Android App
      Links, Keystore device proof, passkeys, recovery — **OPEN
      GATE**. Current enrollment is internal/simulated.
- [ ] Scheduled queue stores opaque envelope only, never plaintext;
      confirm no envelope/token/message text in logs.
- [ ] Presence: opt-in visibility, no persistent typing history,
      blocked/removed members see nothing, hidden ≠ online.
- [ ] Availability: friends-only, auto-expiry, no public scores or
      response-pressure mechanics.
- [ ] Calls: signalling logs free of SDP/ICE/relay credentials and
      network addresses; no recording; camera consent explicit.
- [ ] Attachments: metadata only today; blob refs opaque; quota and
      expiry enforced; content encryption waits A05/A07 review.
- [ ] Drafts never leave the device.
- [ ] Account isolation re-verified for prefs, saved messages,
      scheduled jobs, attachments (other account sees nothing).
- [ ] Device revocation kills sessions, presence, calls, and pending
      scheduled dispatch for that device.
- [ ] Data deletion: account/room deletion purges prefs, saved,
      scheduled, attachment manifests; backup retention defined.

## 3. Battery / performance review items

- [ ] Presence heartbeat interval measured on a low-end Android
      device; no wake-lock held for typing.
- [ ] Typing events debounced; room-state polling replaced by push
      or bounded interval (push itself is an open gate).
- [ ] Scheduled-message worker does not keep the phone awake;
      offline deadline behaviour documented (offline phone may delay
      a device-queue send).
- [ ] Call signalling reconnect/backoff bounded; no busy-loop on
      network switch.
- [ ] Attachment upload resumable without restarting from zero;
      metered-connection policy respected.
- [ ] Cold start, inbox scroll, and Bangla rendering checked on
      entry-level hardware; APK size recorded per build.

## 4. Two-physical-phone acceptance (owner-run)

Prerequisites: gated Android adapter build that actually includes the
network features (current APKs are preview/USB/Network-Lab only),
staging environment approved by owner, synthetic accounts only until
CP02 + real-auth gates pass.

1. [ ] Install candidate APK on two physical phones, different
       networks (e.g. Wi-Fi + mobile data). Record build SHA-256.
2. [ ] Sign in / enroll both devices; revoke one from the other and
       confirm immediate sign-out.
3. [ ] Invite → accept → direct room converges; send Bangla + English
       messages both ways; reply, edit, delete, heart.
4. [ ] Typing indicator appears/disappears; hidden-presence user
       never shows online; block hides presence in a shared group.
5. [ ] Group: create, add member, pin/archive/mute syncs to second
       device, saved message appears only for the saver.
6. [ ] Poll: create, vote, change vote, close; meetup reminder at
       T-30/T-10 Dhaka time.
7. [ ] Schedule a message, cancel it (must not arrive); schedule
       another, go offline past deadline, reconnect (arrives once).
8. [ ] Voice note: record, cancel (no file left), record + send,
       playback/seek/speed on the other phone. *(Blocked: B02 media.)*
9. [ ] Audio call: ring/accept/talk/hang-up both ends; decline,
       busy, timeout, block cases. *(Blocked: WebRTC/TURN.)*
10. [ ] Video call with camera consent + audio-only fallback.
        *(Blocked: WebRTC.)*
11. [ ] Kill app / reboot mid-send; lost-ack retry delivers once.
12. [ ] Five accounts in one group agree on message order, poll
        result, and presence state.
13. [ ] Record pass/fail per step with screenshots; file defects
        before any flag is enabled for real users.

## 5. Rollback procedure

1. Flip the feature flag off server-side first; confirm RPCs reject
   and UI hides the feature on next sync.
2. If a migration is implicated (010 scheduled, 011 chat controls,
   012 attachments, 013 reminders): stop writers, snapshot DB
   (pg_dump), then either forward-fix or restore the pre-migration
   backup — migrations are additive, so flag-off + leaving tables in
   place is the preferred rollback; do not drop tables with user data
   without owner approval.
3. Revert the branch merge on integration (never force-push, never
   rewrite main); previous verified checkpoint is the rollback target
   (e.g. network suite green at 336f27c9 / 507fdc6f evidence).
4. Re-run: network suite (embedded + real PostgreSQL 17), Dart
   format/analyze + two-client contract, root check (55 tests +
   build), browser pilot.
5. Ship a new APK only via CI; record SHA-256; keep the prior APK
   artifact link for reinstall.
6. Announce rollback in `docs/ORBIT_PROGRESS.md` with cause, scope,
   and data impact.

## 6. Missing evidence / open gates

- [ ] **CP02 encryption**: reviewed MLS, key verification, protected
      storage. Blocks real content everywhere.
- [ ] **Real auth**: managed provider, App Links, Keystore proof,
      passkeys, multi-device approval, recovery.
- [ ] **WebRTC**: STUN/TURN, short-lived relay credentials, media
      path, relay-only trial. B03/B04 are signalling only.
- [ ] **Push notifications**: provider, token lifecycle, quiet-hours
      enforcement at dispatch.
- [ ] **Staging**: no public listener or staging users authorized yet;
      loopback/synthetic only.
- [ ] **Attachments/voice media**: upload/download path, encrypted
      blob storage, playback. Manifest + state machine only today.
- [ ] **Real PostgreSQL concurrency** for B01/B06 hardening races
      (local runs are embedded PGlite; CI real-PG run still owed for
      the muse branches).
- [ ] **CI on muse branches**: workflow triggers/permissions; branch
      commits above are locally verified, not CI-verified.
- [ ] **Android adapter + UI** for B01–B07 in a phone-installable
      build; M02 gesture and M03 device checks still owed.
- [ ] **Two-phone acceptance** (section 4) not yet run.
- [ ] Battery measurements on entry-level hardware.
- [x] Integration review of Muse snapshots d4de5132, f1f244ad and 84051c31.
      See ORBIT_PROGRESS.md for fixes and remaining release gates.

## 7. Existing automated evidence inventory

Network tests (`services/network/test/`): availability-attachments,
backup-restore, call-service, calls, chat-controls, delivery,
devices, edit-delete, enrollment, group, http, polls,
presence-scheduled, presence, reminders, scheduled.
Dart (`packages/network_dart/test/`): contract (two-client),
recovery (lost-ack), room, voice_note.
Known skips: backup/restore drill is server-only (skipped embedded);
Dart contract is gated by `ORBIT_DART_CONTRACT=1` locally and runs in
CI. Report skips honestly in every candidate summary.
