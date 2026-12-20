# ORBIT Alpha 1 · Muse M02

Start from [M01 at baf0703d](https://github.com/Rokib1605/Orbit/commit/baf0703d7dc795415b87bcb976b32d429ed0e45b). Create **muse/alpha1-m02** and push there. The existing Muse workflow builds pushes on this branch. Keep the code in apps/mobile. Leave main, codex/*, backend, workflows, contracts, dependencies and store.dart untouched. The integration branch already consumes M01.

## Design work

- Keep the midnight canvas, mint controls, illustrated avatars and five destinations. Improve consecutive message grouping, spacing, timestamps, reactions, quoted replies and Bangla/English wrapping. Add a compact friend introduction for short direct chats without covering messages.
- Replace repeated chevrons with long-press actions and swipe-to-reply. Preserve a discoverable alternative for TalkBack, keyboard and switch access. Keep the existing long-press actions, double-tap reaction, reply cancellation, pending-send protection, retry and draft behavior.
- Keep the composer accessible with the keyboard open. Use gentle animation that follows reduced-motion settings. Maintain 48-unit touch targets. Support long text, emoji and large font settings.
- Build a collapsible meetup card with actual attendees, an RSVP action, status, date and Dhaka time when provided. The local fixture can keep its sample data and local preview label. Avoid hardcoded people and places in reusable widgets.
- Show only supported actions. Never infer online presence or sent/read status. Keep calls, media, uploads, permissions and new network work outside this checkpoint.

## Integration handoff

Put reusable widgets under lib/m02/. Limit edits to existing thread.dart and main.dart to mounting the widgets in local preview. Receive values and callbacks from the caller. Do not reach into storage or import a server client in the reusable widgets.

| Widget | Accept from the caller |
| --- | --- |
| Message row | Display name, avatar, body, time, quote, own/group flags, optional status and reaction count, optional callbacks for reply, menu and reaction |
| Composer | Text controller, focus node, reply and retry state, send and cancel actions, optional extra actions |
| Meetup card | Title, date/time label, participants, attendance, current response, confirmation status, open and RSVP callbacks |
| Intro | Avatar and display name, optional supported action |

Optional callbacks must disappear cleanly when absent. The connected build owns its send queue, member checks and browser-compatible meetup events. Do not replace these with local state.

## Acceptance

Run format, analyze and flutter test. Preserve existing tests. Add coverage for gesture cancellation, accessible actions, keyboard, long Bangla with emoji, retry, draft recovery and reduced motion. Check 360 × 720 and a larger phone. Push and report the commit, GitHub Actions link, APK, screenshots of direct and group chats with the keyboard open and closed, widget interfaces and any skipped checks. Keep the branch unmerged.
