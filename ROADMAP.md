# Adda • Master roadmap (formerly ORBIT)

For the current five-phase execution plan, checkpoint status, team assignments and release criteria, see [Adda development plan](docs/ADDA_DEVELOPMENT_PLAN.md). This master roadmap retains the original CP, G, X and F identifiers and full feature scope.

**Product** — A private messenger for friends in Bangladesh. A group should be able to plan a Friday out, joke around and catch up while a direct conversation stays one tap away. English and Bangla, Android first. All 56 features remain in scope. These are gates, not release dates or claims of readiness.

## Start here

1. **Codex, CP01 web and integration** — establish this repo, test workflow, sample accounts, identity boundaries, requests, blocking and revocation. Provide a working local conversation preview and shared test data. Keep the preview off the public internet.
2. **Muse, CP01 Android** — build the phone UI and offline fixture adapter against the same contract. Read MUSE.md. Submit an independent PR including small-screen evidence.
3. **Integrate** — review both clients side by side. Connect production sign-in and device authorization only after the privacy review. A fixture switcher does not qualify as authentication. Gate real conversations behind CP02.
4. **First five-person test** — invite with a friend code, start a group, exchange a message with a reply, reconnect after losing connectivity, pick a plan and receive reminders. Rehearse with synthetic accounts first.

## Interface rules

- Land on Chats. Treat Groups and Direct equally. Keep unread counts, search, drafts and back position. In the conversation, show a compact Now strip for a relevant activity. A phone uses a navigation stack. A laptop can use adjacent panes.
- Five destinations are Chats, Live, Moments, Spaces and Profile. Keep the composer visible. Use contextual Magic actions under Hang out, Make something and Organize. Hide unfinished actions or label previews. No grid of 56 buttons.
- Midnight #0E151D, surfaces #1D2732, mint #A1F7D2, lilac #C4B3FF and gold #F9DA82. Space Grotesk headings and DM Sans body with a Bengali fallback. Use names, icons and labels alongside colour. Avoid romantic defaults, public scores and engagement pressure.
- At 360 × 720, verify 48-unit actions, 16-unit message text, large text, Bangla wrapping, keyboard, screen reader labels, focus return, reduced motion and contrast. Aim for two taps from inbox to compose. Test on a modest Android phone and restricted data. A failed send must retain its text.
- Pilot gate with five friends. At least four must start a chat, locate a group plan and mute a conversation unaided. Any private content shown to a removed member or duplicate send blocks release. Record failure paths and timings without recording message content.

## Delivery gates

Keep the original blueprint checkpoint numbers. G and X items below extend those gates. Enable a feature only when its dependencies, safety tests and rollback work. Ship small opt-in cohorts first.

| Gate | Scope | Evidence before promotion |
| --- | --- | --- |
| CP01 | C01 identity, devices, requests, blocks, C07 privacy controls, navigation | Two accounts and a second device. Revoke, deny a blocked action, check all five destinations. Replace test identity with real authentication before closing. |
| CP02 | Audited MLS integration, pairing, encrypted local store | Interoperable test vectors, device removal and offline recovery. No custom cryptography. |
| CP03 | C02 direct and group chats, replies, edits, receipts, reactions and offline outbox | Two devices converge after reordered events and retries. No duplicate messages or stale access. |
| CP04 | C03 encrypted media and C05 delivery worker | Interrupted upload resumes. Push contains no private preview by default. |
| CP05 | F26 Meetup Alerts | Asia/Dhaka plan, 30-minute notification and 10-minute alarm. Test cancellation, reschedule, late join, reboot and permission denial. Never promise OS delivery. |
| CP06 | F21 Instant Group Decisions, F09 Social Battery | Turn a vote into a confirmed plan. Respect quiet settings. |
| CP07–08 | F03 Double Lock, F12 Blind Typing, F01 Live Thoughts, F07 Parallel Chat, F13 Message Layers, F19 Interactive Messages | Mutual opt-in, revocation, expiry, resume and invalid branch tests. |
| CP09–11 | C04 calls, F02 Invisible Call, F04 Live Voice Messages, F08 Teleport, F16 Digital Touch, F17 Parallel Watching | Join muted, decline, leave and recover on weak connections. No surprise recording. |
| CP12–13 | F06 Ghost Messages, F18 Secret Mutual Wishes, F10 Friendship Universe, F14 Live Reactions, F20 Mood-Based Chat | Check conditions, private matches, preview consent and appearance overrides. |
| CP14–15 | C06 local search, F05 Friendship Memory Engine, F11 Message Time Travel, F15 Friendship Wrapped, F23 Personalized AI Memory Search, F25 Live Translation | Opt-in processing, source links, deletion propagation, Bangla and English checks. |
| CP16–17 | F22 Message Teleportation and paired web client, F24 Friendship Vault | Verified laptop pairing, draft handover, two-key recovery review. Keep vault synthetic until audited. |
| CP18–20 | Accessibility and OS matrix, backup and security drills, staged release | Physical devices, denied permissions, restore and rollback rehearsal, owner signoff. Repeat for later releases. |

## Group and experimental releases

| Gate and dependencies | Features | Acceptance scenario |
| --- | --- | --- |
| G01 after CP03–06 | F30 Since You Left, F31 Fair Meet, F32 Claim & Cover, F36 Home Circle | Show only confirmed changes, compare worst journeys, require takeover acceptance and use voluntary check-ins without tracking. |
| G02 after CP04 and CP09 | F27 Same Minute, F28 Adda Switch, F29 Sound Tables | Four concurrent clips, private threshold and isolated audio. |
| G03 after CP04 and CP13 | F33 Inside Joke Dictionary, F34 Pass the Mic, F35 Who Said It? | Consent, withdrawal, partial participation and session-only results. |
| X01 after G01 | F38 Mystery Mode, F39 Favour Loop, F43 Surprise Room, F44 Date Keeper, F45 Split & Settle, F50 Promise Pact, F53 Fair Draw, F54 Borrow Board | Check budget conflicts, circular approvals, hidden membership and birthdays, integer currency balancing, commitments, verifiable draw and returns. No money movement. |
| X02 after CP04–06 | F46 Daily Echo, F47 Focus Orbit, F49 Moment Pool, F51 Sky Clock, F55 Pulse | Unlock only submitted answers, quiet timers, consent and upload window, manual sunset override, daily limits. |
| X03 after CP09–11 | F37 Multiverse, F40 Time Shield, F56 Bluff Meter | Synchronized camera changes, timestamp-safe spoilers, vote counts and reveal. Bluff Meter is a game. No lie inference or biometrics. |
| X04 isolated prototypes | F41 Fusion, F42 Nearby Mesh, F48 Perfect Group Shot | Calibrate screens, measure drift, verify offline relay privacy and battery, opt-in on-device photo merging. Disable unsupported modes. |
| X05 after delivery review | F52 Need Help Now | Opt-in contacts, accidental activation, cancel, delivery failure and no-response tests. Never imply guaranteed help or replacement for emergency services. |

## Engineering and collaboration

Use Flutter and Riverpod on Android, React and TypeScript on web. The first web build is a local usability harness. The target is NestJS, PostgreSQL, Redis, a deadline worker, versioned contracts and encrypted clients. Never deploy the fixture server as a production API. Keep content out of logs. Derive production actor and device from the session, scope reads and writes to membership and replay from durable cursors. Use stable client IDs, UTC instants and named time zones.

Codex owns the root, contracts, web, services, security, integration and release. Muse owns apps/mobile. Branch off the same reviewed baseline, keep topic branches separate and use PRs. Each PR lists tested commands, before/after, two-client evidence where applicable, known gaps, screenshots for UI changes and rollback. No force push, committed credentials or personal test data. If integration breaks, revert the small PR or disable its flag.
