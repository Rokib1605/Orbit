# ORBIT Android QA — Device Test Checklist

Date: 2026-12-16
Target: `apps/mobile` on `codex/android-preview` (PR #4)

Everything in this checklist needs real hardware and is **not yet
verified**. The QA environment had no Android device and no emulator
(no `/dev/kvm`). Headless results are in the other reports; do not
treat them as substitutes for these checks.

## Devices to cover (minimum)

- [ ] Small-screen Android (≤ 5.5″ / 720p class)
- [ ] Low-end Android (2–3 GB RAM, entry SoC — the common case for
      the target audience in Bangladesh)
- [ ] One current mid-range phone as control
- Record for each: model, Android version, RAM, build (commit SHA),
  tester, date.

## Install & startup

- [ ] Debug APK from PR CI installs; app label "ORBIT Preview",
      icon correct, no permission prompts on first launch
- [ ] Cold start time (tap → inbox interactive), 3 runs per device
- [ ] Warm start after backgrounding; state intact
- [ ] Kill from recents mid-draft → relaunch: draft present?
      (tests the 220 ms debounce + lifecycle flush on real Android)
- [ ] Rotate on inbox and thread: layout sane, draft/composer kept
- [ ] Split-screen / picture-in-picture: no crash, usable layout

## Typing, keyboard, Bangla

- [ ] Bangla keyboard (e.g. Gboard বাংলা / Ridmik): conjuncts,
      vowel signs and mixed Bangla+English render correctly in
      bubbles, inbox preview and search
- [ ] Emoji picker input; ZWJ emoji (👨‍👩‍👧) not broken in preview line
- [ ] Keyboard open: latest message and composer visible; sending
      keeps the thread pinned to the bottom
- [ ] Gesture navigation back with keyboard open: first back closes
      keyboard or leaves thread — confirm behaviour feels standard
- [ ] Voice typing into composer (Bangla and English)
- [ ] Paste a >4,000-character text: error message understood,
      text not lost

## Accessibility

- [ ] TalkBack walkthrough: inbox rows, thread bubbles, composer,
      Send, tabs, profile switch — everything reachable and labelled
- [ ] Long-press actions discoverable/operable with TalkBack
      (see UX-01)
- [ ] System font size at maximum + display size large: no clipped
      controls in inbox, thread, sheets, dialogs
- [ ] Touch targets: Join/Going, chips, block icons comfortably
      tappable one-handed
- [ ] Colour-blind sanity: unread badge, going state and error
      banner distinguishable without colour alone

## Interaction & gestures

- [ ] Rapid double-tap Send on device: one message only
- [ ] Double-tap bubble heart; accidental hearts while scrolling
- [ ] Long-press menus: reply/edit/delete/save/heart; pin/mute
- [ ] Block flow: confirm dialog → direct chat gone → unblock →
      history back; shared group unaffected throughout
- [ ] New group sheet with keyboard open; create with 2 friends;
      Ayan (non-contact) absence noticed/understood (UX-03)
- [ ] Friend request → switch profile → accept → direct chat works
- [ ] RSVP Join/Going from plan card and from Magic sheet agree

## Performance on device

- [ ] Profile-mode run (`flutter run --profile`) on low-end device:
      scroll a long thread, record jank % / worst frame (DevTools)
- [ ] Seed a large history (QA perf fixture: 10,000 messages) if a
      test build allows it: inbox open, search, send latency feel
- [ ] Memory (PSS) after opening the largest thread; background the
      app, use other apps, return — state intact, no reload flash
- [ ] Storage size in Android Settings after normal use

## Reliability / offline

- [ ] Airplane mode: everything still works (local-only preview),
      no spinners or errors
- [ ] Storage nearly full: send messages, confirm the storage-error
      banner appears rather than silent loss
- [ ] Clear app data: returns to seeded samples, no crash
- [ ] Update install over previous build: local data preserved
- [ ] Date/time changed on device: message times still sane

## Sign-off

- [ ] All Critical/High findings filed with device + build + repro
- [ ] Results appended to `BUG_REPORT.md` / `PERFORMANCE_REPORT.md`
      with device names and dates (measured, not estimated)
