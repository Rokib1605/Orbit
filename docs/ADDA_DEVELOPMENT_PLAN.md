# Adda development plan

**Product:** Adda (formerly ORBIT), a private messenger for friends, with
Bangla and English support and Android as the first platform.
**Status snapshot:** 2026-12-21, Asia/Dhaka.
**Reviewed integration baseline:** `ff8e9d42` on
`codex/alpha1-android-integration`.

This is the five-phase execution plan. The [master roadmap](../ROADMAP.md)
retains the original blueprint, all 56 features and the CP/G/X release
gates. The [progress log](ORBIT_PROGRESS.md) records implementation evidence.
These phases do not change the original checkpoint dependencies or constitute
release dates. Update status when a checkpoint has new evidence.

## Current foundation

- Local preview, Android USB rehearsal and synthetic Network Lab built
  successfully. The Network Lab emulator verified messaging, reactions,
  replies, edits, deletes, receipts, incoming call signalling and revocation.
- Root checks passed 55/55. PostgreSQL 17 passed 51/51, including
  Dart contract and backup/restore. A 32-client loopback test completed
  3,712 requests without errors or rate limits.
- The old approximately 65/100 Alpha 1 + Alpha 2 estimate from Muse's
  handover is a planning estimate, not a measured completion rate or a
  percentage of all 56 features.
- Full internet connectivity, production identity, reviewed encryption,
  actual media transport and physical-phone acceptance are still open.

Evidence:
[Network CI](https://github.com/Rokib1605/Orbit/actions/runs/50857885332),
[Browser CI](https://github.com/Rokib1605/Orbit/actions/runs/50859922988),
[Android preview](https://github.com/Rokib1605/Orbit/actions/runs/50857885360),
[USB emulator](https://github.com/Rokib1605/Orbit/actions/runs/50857885510),
[Network Lab emulator](https://github.com/Rokib1605/Orbit/actions/runs/50859923329).

## Phase 1 — Alpha 1: secure connected messaging

Goal: friends can install Adda, create accounts and communicate across
different internet connections.

| ID | Checkpoint | Current state | Remaining development and acceptance evidence |
| --- | --- | --- | --- |
| A01 | CI and APK automation | Completed on integration | Keep reproducible Flutter, Dart, Node and PostgreSQL checks. Preserve APK digests and emulator checks. Muse topic-branch CI is separate from integration CI. |
| A02 | PostgreSQL messaging foundation | Verified isolated foundation | Keep migrations, membership isolation, idempotent delivery and server concurrency checks green as the service evolves. |
| A03 | Registration, login, passkeys and recovery | Partial — signed device approval internal | Internal OIDC enrollment and signed second-device approval implemented ([contract](ADDA_DEVICE_APPROVAL.md)). Integrate verified identity provider, Android App Links and Keystore-backed proof, passkeys, public approval transport and account recovery; verify physical devices. |
| A04 | Multi-room messaging, synchronization and offline recovery | Backend fixture integrated | Multi-room inbox, unread counts, pagination and bounded catch-up ([API](ADDA_MULTIROOM_API.md)); Android wiring, durable client cursor/outbox, encrypted storage after A05 and physical multi-device convergence remain. |
| A05 | End-to-end encryption and secure local storage (CP02) | Major work remaining | Select reviewed interoperable MLS library, verify device keys and roster/epoch binding, rekey on removals, protect stored keys/events/drafts, verify external review and cross-platform vectors. Gate real conversations on this work. |
| A06 | Complete connected Android application (CP03) | Multi-room backend integrated; Android M04 pending | Integrate functional multi-room inbox and composer, direct/groups, replies, edit/delete, receipts, reactions, presence, reconnect/error states, search and device revocation. Preserve preview and USB modes. |
| A07 | Photo, video and file uploads, push notifications (CP04) | Prototype | Actual resumable encrypted media upload/download, authorized blob storage, expiry and quotas, provider-based push, token lifecycle, content-free default notifications. Verify permission denial, interrupted transfer and stale roster. |
| A08 | Meetup reminders and background delivery (CP05) | Partial | Run durable reminder dispatch with current plan/attendee validation, Dhaka time, 30- and 10-minute windows, cancellation/reschedule, quiet hours, reboot handling and deduplication. OS delivery is best effort. |
| A09 | Cloud staging, monitoring and backup | Pending deployment | Prepare hosting, TLS, managed database, configuration/secrets, migrations, operational limits, monitoring, backups, restore and rollback runbook. Verify a disposable staging restore before real accounts or content. |
| A10 | Two physical phones and five-account verification | Pending | Independently install on two phones, test across Wi-Fi/mobile data, enrollment, device proof, direct/group sync, offline resend, privacy, media, reminders and revocation. Run a five-account usability rehearsal and record build SHA/digest. |

Alpha 1 acceptance: the real sign-in, device trust and encryption gates pass,
a secure connected build works between independent devices, and synthetic
and physical acceptance checks are recorded. Until then the existing
fixture builds remain appropriate for fictional messages only.

## Phase 2 — Alpha 2: advanced communication

| ID | Checkpoint | Remaining development and acceptance evidence |
| --- | --- | --- |
| B01 | Typing and online presence | Integrate existing opt-in presence and per-device typing with the full Android client. Verify expiry, hidden state, block/removal and multi-device behavior. |
| B02 | Voice messages | Real microphone recording, permission handling, hold/lock/cancel/preview, encrypted resumable upload, playback and clean deletion. |
| B03 | Voice calls | Existing call signalling plus actual WebRTC audio, STUN/TURN, short-lived relay credentials, call lifecycle, audio focus, permissions and weak-network recovery. |
| B04 | Video calls | Actual WebRTC video, explicit camera consent, camera switching, audio-only fallback, resource release, reconnect and physical-device tests. |
| B05 | Polls and availability | Convert polls into confirmed meetup plans, implement connected poll/RSVP UI, availability and quiet-hours integration. |
| B06 | Scheduled messages | Run background dispatch using atomic delivery, original device authorization, current roster, bounded retry and restart recovery. Define safe scheduling semantics before handling real content. |
| B07 | Chat controls | Complete multi-device pin/archive/mute/read preference and saved-message synchronization, local drafts and conflict handling. |
| B08 | Alpha 2 candidate | Five-account regression and two-phone tests, each feature flag on/off, low-memory/weak-network/battery checks, privacy and rollback rehearsal. |

The [Alpha 2 verification checklist](B08_VERIFICATION.md) supplements these
requirements. Call signalling, attachment metadata, voice-note state machine,
push registry and reminder claims are existing prototypes. They do not
establish that real calls, recording, uploads or notification delivery work.

## Phase 3 — Adda's unique features

The original blueprint remains in scope. The following ten highlights
are planned here, with the original master-roadmap dependencies:

| Feature | Intended experience | Original gates |
| --- | --- | --- |
| Double Lock | Mutually protected conversations with explicit opt-in | CP07–08 |
| Parallel Chat | Multiple conversation threads within a chat | CP07–08 |
| Sound Tables | Shared social audio experiences | G02 |
| Parallel Watching | Watch content together with synchronized playback | CP09–11 |
| Ghost Messages | Conditional and disappearing messages with defined expiry | CP12–13 |
| Friendship Memory Engine | Find shared memories and meaningful moments with consent | CP14–15 |
| Live Translation | Bangla and multilingual conversations | CP14–15 |
| Friendship Vault | Protected shared memories and reviewed recovery | CP16–17 |
| Bluff Meter | Interactive social game with reveal and voting tests | X03 |
| Fair Meet | Group planning and meetup coordination | G01 |

These are highlights, not reductions to the 56-feature scope. In particular,
the remaining F01–F56 features and all CP01–CP20, G01–G03 and X01–X05
dependencies remain in the master roadmap. Each unique feature needs
implementation, tests, appropriate consent/privacy behavior and a rollback
or feature-disable path before promotion. The original safety and acceptance
conditions continue to apply.

## Phase 4 — Beta

- [ ] Confirm the owner-selected premium UI and Adda brand identity.
- [ ] Complete responsive Android and web synchronization and verified pairing.
- [ ] Improve battery, memory, network and startup performance on modest devices.
- [ ] Validate Bangla and English support, contrast, keyboard, gestures,
  screen-reader labels, large text and reduced motion.
- [ ] Complete security, privacy, abuse prevention and data-retention reviews.
- [ ] Verify cloud staging, database monitoring, backups, restore and rollback.
- [ ] Test the initial capacity target of 500 users with representative usage,
  distinguish registered users from simultaneous active clients and measure
  latency, throughput, errors, CPU, memory, database connections and bandwidth.
- [ ] Conduct controlled real-user testing after the security gates pass.

The previous 32-client loopback test is a useful smoke result. Capacity for
500 users requires measurement on the intended infrastructure. It has not
yet been established.

## Phase 5 — Public release

- [ ] Signed production APK and Android App Bundle, with release-signing key
  management and versioning.
- [ ] Domain, HTTPS production hosting and operational configuration.
- [ ] Privacy policy, terms of service and appropriate data-deletion flows.
- [ ] In-app reporting, blocking, abuse response and user support.
- [ ] Crash monitoring, operational alerts, recovery and rollback.
- [ ] Google Play Store listing, required disclosures and release checks.
- [ ] Controlled staged rollout and post-launch monitoring.

Public launch is a later approval and release decision. This plan does not
authorize public exposure or release of the current synthetic fixture.

## Parallel development and GitHub coordination

The three workstreams start from the reviewed integration baseline.

| Owner | Current assignment | Branch / scope |
| --- | --- | --- |
| Muse 1 | A06 CP03 and A09 backend: multi-room APIs, synchronization, scheduling/reminder worker lifecycle, reliability and documentation | Proposed `muse/backend-a06-multiroom`; backend-specific files in `services/network/`, relevant `scripts/` and new reports |
| Muse 2 | M04: connected Android inbox and chat UX, network wiring, premium refinement, feature interfaces and QA | `muse/android-m04-connected`; `apps/mobile/` |
| ChatGPT | A03 identity/device trust, A05 encryption readiness, shared contracts, integration, release infrastructure and CI review | `codex/alpha1-android-integration` |
| Owner | UI selection, provider/hosting choices, physical-phone checks and release approval | Acceptance and deployment decisions |

Muse 2 also advanced `muse/android-b01-b06-ui` to `3e1c8138`, adding an
availability picker and report. Review and integrate that later snapshot
without losing the fixes already present on the integration baseline.
Do not count its newly reported UI results as integrated evidence yet.

Work independently on separate branches, push checkpoints and report changed
files, commits, test commands/results, limitations and additional API needs.
Coordinate shared contracts before integration. Preserve the local preview,
USB rehearsal, Network Lab and existing CI. No force-push or silent changes
to another developer's work. Integration runs verify the combined changes.
Use the current progress log for actual completion evidence.

## Immediate execution order

1. Progress the Muse 1 multi-room backend and Muse 2 connected Android work
   in parallel with identity/device trust and encryption preparation.
2. Review additional Muse changes and integrate independently tested slices.
3. Finish secure connected messaging, protected client state, media and
   notification delivery, and staging rehearsal.
4. Produce and verify a candidate APK. Complete two-phone and five-account
   acceptance.
5. Finish Alpha 2 media/call, scheduling and chat-control acceptance.
6. Continue the unique-feature gates, Beta and public release.

The central next milestone is secure internet messaging between two
independent phones.
