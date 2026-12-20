# Alpha 1 · M02 — Conversation design and gestures

Branch: `muse/alpha1-m02`, work based on M01 at `baf0703d`
(branch was connector-created from `main`; full `apps/mobile` tree
pushed, cherry-pick/rebase at integration as with M01).
Untouched: `main`, `codex/*`, shared contracts, `store.dart`,
backend. `main.dart` changed only by imports (and removing a now
unnecessary semantics import); conversation wiring is in
`thread.dart`. The identical `android-muse.yml` from
`muse/alpha1-android` is included so CI runs on this branch —
not modified.

## Reusable widgets (`lib/m02/`, data + callbacks only)

- `theme.dart` — `M02Colors` (midnight/mint palette), `reducedMotion()`.
- `message_bubble.dart`
  - `MessageBubble(text, mine, timeLabel, senderName?, senderColor,
    edited, quote: QuoteData?, heartCount, heartedByMe, saved,
    media?, mediaLabel?, position, avatar?, onReply, onActions,
    onHeart)` — redesigned direct/group bubble; sender label on
    run start, avatar on run end, reaction pill, quoted reply,
    timestamp/edited. Gestures: long-press = actions, swipe toward
    centre = reply (haptic at threshold), double-tap = heart.
    TalkBack: semantics label + custom actions Reply / Message
    actions / Heart; keyboard: focus + Enter/Space = actions.
  - `groupPosition({sender, time, older…, newer…, window})` —
    pure same-sender run rule (5-minute window).
  - `DayDivider(label)`, `MessageEntrance(child, animate)` —
    reduced-motion aware.
- `composer.dart` — `OrbitComposer(controller, focusNode, onChanged,
  onSubmit, editing, compact, maxRunes, leading?)` with rune
  counter; `ReplyBar(label, onCancel)`; `SendErrorBar(message,
  onRetry)` (retry reuses pending client id via store).
- `cards.dart` — `FriendIntroCard(avatar, name, subtitle)` for
  short direct chats; `MeetupCard(title, timeLabel, attendees:
  List<Attendee>, joined, onToggleRsvp)` expandable with attendee
  avatars/names, reduced-motion aware.

No invented presence, receipts, attachments or calls; local
preview label kept; only working controls shown. Existing actions
(reply, heart, save, edit, delete) preserved.

## Checks (2026-12-20, headless host)

- `dart format lib test` clean; `flutter analyze` no issues.
- `flutter test`: **33/33 passed** — M01 suite preserved (one test
  updated: chevron tooltip → long-press actions, per M02 brief),
  plus `test/m02_test.dart` (12): grouping rule, swipe reply both
  directions, short-swipe no-op, long-press/double-tap, semantics
  custom actions invoked as TalkBack would, large text (1.6×) at
  360×720 and 412×915, reduced-motion entrance, meetup expand/RSVP,
  direct intro + swipe-reply + cancel, group day divider, larger
  phone + 1.4× text.
- Screenshots: group + direct goldens (`test/screenshot_test.dart`,
  skip when PNGs absent in CI); delivered in chat.

## Gaps / unverified

- No device testing of gestures/keyboard yet — owner phone check
  needed (swipe feel, TalkBack, large text).
- Golden PNGs not in Git (binary push limit); Bangla tofu in
  headless goldens is a harness font gap (device renders fine).
- Keyboard-open layout checked via compact-height logic + widget
  tests, not on hardware.
