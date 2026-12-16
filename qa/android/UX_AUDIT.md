# ORBIT Android QA — UX Audit

Date: 2026-12-16
Target: `apps/mobile` on `codex/android-preview` (PR #4)

Method: headless widget tests (320×568 and 360×720, 2× text scale,
300dp keyboard inset), code inspection, and computed colour-contrast
ratios. **Not** covered: real-device rendering, IME behaviour,
TalkBack, sunlight readability, one-handed use — those are in
`DEVICE_TEST_CHECKLIST.md` and remain unverified.

## What works well

- **Dark-mode readability:** every text colour on the midnight
  background exceeds WCAG AAA for normal text — muted `#A9BACA`
  9.2:1, lilac 9.8:1, coral 11.0:1, gold 13.5:1, mint 14.7:1 on
  `#0E151D`; on panels all are ≥ 7.6:1. Badge/nav dark-on-mint is
  14.7:1; the storage-error banner (dark on coral) is 11.0:1.
- **Small screens:** inbox and thread render without overflow at
  320×568; composer and Send stay reachable.
- **Large accessibility text:** at 2× text scale, inbox and thread
  render without overflow (rows scroll; nothing is clipped into
  unusability in headless layout).
- **Keyboard overlap:** with a 300dp keyboard inset the composer
  remains visible and a message can be typed and sent.
- **Navigation/back:** five labelled sections (Chats, Live, Moments,
  Spaces, Profile); back from a thread returns to the inbox; profile
  switch resets filter/search and returns to Chats, so one profile's
  view never leaks into another's.
- **Accidental taps:** double-tap on Send sends once. Destructive or
  social actions (block, delete message, reset data) ask for
  confirmation first. RSVP Join/Going is a reversible toggle.
- **Empty and error states:** empty search ("No chats here"), empty
  Moments with a how-to hint, honest Live empty state ("Voice and
  video are unavailable in this preview"), persistent local-preview
  banner, and a distinct storage-error banner. Nothing pretends to
  be a working network feature.
- **Labels:** icon actions carry tooltips (New group, Send, Magic,
  Chat settings, Block/Unblock *name*, Clear search, Unsave); the
  lake artwork has a semantics label ("Sailboat at sunset").
- **Bangla:** mixed Bangla/English/emoji text round-trips through
  persistence, is searchable, and a long Bangla message renders and
  sends headlessly. Font fallback declares Noto Sans Bengali.
  (Shaping/IME on hardware still unverified.)

## Findings

### UX-01 (Medium) — Message and room actions are long-press-only
Reply/heart/save/edit/delete hide behind long-press on a bubble;
pin/mute behind long-press on an inbox row. There is no visible
affordance, so first-time users (the target audience: close friends,
not power users) may never find edit/delete/save. Long-press is also
the hardest gesture for motor-impaired users and is poorly exposed
to screen readers via a bare `GestureDetector`.
*Suggestion:* keep long-press, but add a visible entry point (e.g.
tap-to-select or a small chevron on the bubble/row) and semantics
actions. Moments' empty state already teaches "Hold any message and
choose Save" — the inbox and thread could teach similarly once.

### UX-02 (Low) — Double-tap-to-heart is easy to trigger accidentally
Double-tap on a bubble toggles a heart with no confirmation or undo
toast. Scrolling with a thumb resting on bubbles can heart messages
unintentionally; the only feedback is a small "♥ n".
*Suggestion:* acceptable if hearts stay lightweight, but consider
making double-tap add-only (remove via long-press menu) so an
accidental second double-tap doesn't silently un-heart.

### UX-03 (Low) — New-group sheet silently omits non-contact friends
Only friends who already have a direct chat are listed (Ayan is
absent for Rokib at first run). The sheet does say "Add friends in
Profile", which helps, but a user looking for Ayan gets no per-person
explanation.
*Suggestion:* list all friends, with non-contacts disabled and a
"Add in Profile first" caption, or an inline Add button.

### UX-04 (Low) — First-run unread badges (see QA-BUG-05)
Sample history arrives with unread counts (Friday Adda 4, directs 1
each). Calm first impression vs. badge noise — seed read counts so a
fresh install starts at zero.

### UX-05 (Low) — 4,000-character limit is invisible until it bites
The composer has no counter; exceeding the limit only produces a
snackbar after tapping Send, and the text stays unsent. The limit
counts UTF-16 code units, so emoji and some Bangla conjuncts count
double — a long Bangla message hits the wall sooner than users
expect.
*Suggestion:* show a counter near the limit (e.g. from 3,500), and
consider counting grapheme clusters.

### UX-06 (Low) — Search does not match sender names
Search matches room titles and message text only. In a group,
searching "Nila" finds messages containing the word, not messages
*from* Nila.
*Suggestion:* include sender name in the match for group rooms.

### UX-07 (Info) — Draft save window
Drafts persist after a 220 ms debounce, with a lifecycle flush when
the app goes inactive. A hard kill inside the debounce window can
lose the last keystrokes. Acceptable for a preview; note for CP02.

### UX-08 (Info) — Profile switch is device-shared by design
All five sample profiles share one local store; switching is
instant and unauthenticated, and the app says so ("All profiles
share this device. Use fictional messages only."). Correct for a
preview — just never let this UI pattern survive into a build with
real accounts.

## Low-end device considerations (untested on hardware)

- Full-state JSON encode+write per change (QA-BUG-04) is the main
  low-end risk as histories grow; at preview scale it is fine.
- `ListView.builder` in the thread only builds the visible window;
  headless scrolling through 10,000 messages showed no layout
  errors. Frame rates on a low-end GPU remain to be measured.
- Custom-painted avatars/art avoid image decode cost — good for
  low-end devices and APK size.
