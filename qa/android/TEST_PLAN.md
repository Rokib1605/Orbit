# ORBIT Android QA — Test Plan

Date: 2026-12-16
Target: `apps/mobile` on `codex/android-preview`
@ `5b4c9ab8f0710bdda537b7444454f65133555ddf` (PR #4)
QA branch: `muse/android-qa`, work confined to `qa/android/`

## 1. Objective

Verify the CP01 Android preview for correctness, usability and
reliability before it is merged or shown to users: messaging flows,
friend/block rules, persistence across restarts, Bangla/English
typing, small-screen and large-text layouts, and behaviour at
1,000–10,000 messages.

Out of scope (not in the preview): server sync, real authentication,
MLS encryption, notifications, voice/video, Play Store release
builds. The persona switcher is a fixture, not authentication, and
is tested as such.

## 2. Environments

| Environment | Status |
| --- | --- |
| Headless `flutter test` on Linux host (Flutter 3.38.5, Dart 3.10.4) | **Used** — all automated results |
| Android emulator | Not available (no `/dev/kvm` in QA environment) |
| Physical Android device (small screen / low-end) | Not available — see `DEVICE_TEST_CHECKLIST.md` |
| Debug APK build | Not verified by QA; PR CI packages one with checksum |

Headless results verify logic and layout. They do not verify IME
behaviour, font shaping on hardware, GPU frame rates, cold-start
time, or memory on a phone. Those remain open until the device
checklist is run.

## 3. Coverage matrix

Automated = covered by `tests/` in this directory and run 2026-12-16.
Manual = needs a device (`DEVICE_TEST_CHECKLIST.md`).

| Area | Automated | Manual |
| --- | --- | --- |
| Individual messaging | ✅ send/trim/validation/unknown room | IME typing feel |
| Group messaging | ✅ visibility to members, unread | — |
| Friend requests & acceptance | ✅ request/accept/withdraw/no-ops | — |
| Blocking | ✅ both directions, groups intact, unblock, draft cleared | confirm dialog on device |
| Replies | ✅ same-room, cross-room rejected, deleted-target placeholder | — |
| Editing | ✅ own-only, edited flag, limits | — |
| Deletion | ✅ own-only, save/heart cleanup, unread correctness | — |
| Reactions | ✅ toggle, multi-profile stacking | double-tap feel |
| Saved messages | ✅ newest-first, blocked-chat hiding | — |
| Bangla + English mixed typing | ✅ round-trip, search, long message render | real keyboard, font shaping |
| Draft preservation after restart | ✅ encode/decode, per-profile isolation, id uniqueness | process-kill timing |
| Group creation | ✅ valid + all rejection paths | sheet layout with keyboard |
| Search & filters | ✅ All/Groups/Direct/Unread, title+text, no blocked leak, pin/mute | — |
| Meetup RSVP | ✅ toggle per profile, join button | — |
| Multiple sample profiles | ✅ room isolation, filter/search reset, revoke | — |
| Offline behaviour & recovery | ✅ corrupt-data fallback, save failure + recovery, debounce, reset | airplane mode (no network used) |
| Duplicate message prevention | ⚠️ store-level defect QA-BUG-01; UI double-tap safe | rapid tap on device |
| Unavailable/unauthorized conversations | ✅ non-member read/send/react/save/edit/delete denied | — |
| Small screens (320×568, 360×720) | ✅ no overflow, thread usable | real small device |
| Large accessibility text (2×) | ✅ no overflow inbox + thread | TalkBack walkthrough |
| Keyboard overlap | ✅ 300dp inset, composer usable | real IME heights |
| Navigation & back button | ✅ five sections, back from thread | gesture navigation |
| Accidental taps | ✅ double-tap send, confirm dialogs (code) | one-handed use |
| Dark mode readability | ✅ contrast ratios computed (all ≥ 7.6:1) | sunlight readability |
| Empty & error states | ✅ empty search, storage banner, Live/Moments empties | — |
| Performance 1k/10k messages | ✅ headless benchmarks | device frame rates |
| Startup / memory / scrolling | ⚠️ headless proxies only | **required on device** |
| Local storage reliability | ✅ round-trip at 1k/10k, failure recovery | storage-full, app-data clear |

## 4. Entry / exit criteria

Entry: implementation branch builds in CI; fixture contract
(`packages/contracts/pilot.json`) unchanged.

Exit for CP01 merge recommendation:
- All automated QA suites green (known defects tracked as skipped
  repros, not hidden).
- No Critical or High defects open.
- Device checklist executed on at least one small/low-end Android
  phone, including Bangla keyboard and large-text passes.

Current status (2026-12-16): automated criteria met (63 passed,
3 skipped known-defect repros, analyze clean). No Critical/High
defects found. Device checklist **not yet executed** — that is the
remaining gate.

## 5. Severity definitions

- **Critical** — crash/data loss on a normal user path, privacy leak
  between profiles, or blocked-user contact.
- **High** — major feature broken or wrong for typical use.
- **Medium** — feature degraded, edge-case crash, or defect that
  will bite when the next milestone (networking) lands.
- **Low** — cosmetic, minor UX friction, or performance cost that is
  acceptable at preview scale.
