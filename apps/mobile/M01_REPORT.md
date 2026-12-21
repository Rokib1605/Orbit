# Alpha 1 · M01 — Android Reliability and Premium UX

Branch: `muse/alpha1-android` (based on `codex/android-preview`
@ `5b4c9ab8f0710bdda537b7444454f65133555ddf`; see base note below)
Scope: `apps/mobile` only. No backend, contracts, media directories
or package dependencies changed. Visual identity preserved
(midnight `#0E151D`, surface `#1D2732`, mint `#A1F7D2`,
lilac `#C4B3FF`, gold `#F9DA82`).

## Reliability fixes

1. **Duplicate prevention (QA-BUG-01)** — every intentional send has
   a persistent client-generated `clientId` (32 lowercase hex digits
   from 16 secure random bytes, per `docs/ALPHA1.md`). The id is
   created and persisted with the draft when typing starts, so a
   retry after restart reuses it. Same id + same content = no-op
   success; same id + changed content = failure (`id_conflict`);
   deliberately repeating identical text uses a fresh id and sends.
2. **Corrupt direct conversations (QA-BUG-02)** — load is defensive:
   solo/invalid direct rooms, unknown members, duplicate ids,
   messages pointing at missing rooms/people and dangling reply
   links are dropped; valid history is preserved (`recovered` flag,
   storage banner). `peer()` never throws. Undecodable storage falls
   back to the fixture instead of crash-looping.
3. **Unread counters (QA-BUG-03)** — read positions clamped to
   `[0, message count]` on load and in `unread()`.
4. **Persistence cost (QA-BUG-04)** — split storage: history
   (`orbit.local.v1`: people/rooms/messages) vs meta
   (`orbit.local.v1.meta`: drafts, read positions, flags, hearts,
   pending send ids). Only dirty parts are written; draft typing,
   reactions, read marks and mutes write meta only (~679 bytes,
   ~0.01 ms encode at 10,000 messages headless) instead of rewriting
   the 1.84 MB history document (~41 ms encode).
5. **First-run unread (QA-BUG-05)** — sample history starts read for
   every sample profile; no badges on first launch (see screenshots:
   before 4/1/1/1, after none).
6. Search also matches sender names; message length limit counts
   runes (Bangla/emoji not double-counted).

## Conversation UX

- Gentle fade/slide appearance for the newest message only;
  disabled under reduced-motion (`MediaQuery.disableAnimations`),
  which also makes scroll-to-latest instant.
- Visible message-actions button on every bubble (long-press and
  double-tap heart kept, with haptics); TalkBack semantics label +
  custom Reply / Message actions.
- Reply preview shows sender + text with cancel; composer counter
  near the 4,000-rune limit.
- Failed-send state inline with Retry (text and pending clientId
  kept, so retry cannot duplicate).
- Keyboard: composer focus pins to latest message after the inset
  settles; drafts (with pending id) restore reliably.
- Group creation lists every friend; blocked/non-contact friends are
  shown disabled with the reason instead of silently missing.

## Test results (2026-12-18, headless host, Flutter 3.38.5)

The brief targets Flutter 3.38.9 (preview workflow); this
environment has 3.38.5. No version-specific behaviour was used.

- `dart format lib test` clean; `flutter analyze` no issues.
- `flutter test`: **20/20 passed** — original 3, M01 suite 15
  (3 QA defects unskipped, clientId contract, retry after restart,
  split persistence, sender search, 1k/10k perf, 360×720
  Bangla+emoji, failed-send retry, reduced motion), goldens 2.
- Performance (headless, best of 5, **not device figures**):

  | Operation | 1,000 msgs | 10,000 msgs |
  | --- | ---: | ---: |
  | Load + sanitise | 18.0 ms | 177.3 ms |
  | Inbox build | 0.6 ms | 1.3 ms |
  | Search miss | 2.6 ms | 10.6 ms |
  | Unread | 0.6 ms | 1.1 ms |
  | Encode history | 5.9 ms / 182 KB | 40.8 ms / 1.84 MB |
  | Encode meta | 0.01 ms / 678 B | 0.01 ms / 679 B |

  Load at 10k includes full sanitisation; search is still a linear
  scan. Both are acceptable at Alpha scale; index before real
  histories grow.

## Screenshots

Before/after goldens at 360×720 (`test/screenshot_test.dart`,
regenerate with `--update-goldens`): inbox badges 4/1/1/1 → none;
thread gains subtle message-actions chevrons. Golden PNGs are binary
and cannot travel through this branch's text-only push channel, so
they are delivered in chat, not committed. Bangla glyphs render as
tofu in headless goldens (no Bengali font in the test harness);
on-device shaping is unverified.

## APK

Not generated: the Gradle daemon/wrapper is killed in this
environment (verified with `gradle help` in an empty directory;
`flutter build apk --debug` fails at `assembleDebug`). Build route:
`bash tool/prepare.sh && flutter build apk --debug` on a normal
machine or the preview branch's CI workflow. No APK checksum is
claimed.

## Remaining issues / unverified

- **Branch base note:** `muse/alpha1-android` was created through
  the GitHub connector, which based it on `main` (`30c7815`) instead
  of `5b4c9ab8`; no ref-update tool is available here. The pushed
  `apps/mobile` tree is byte-identical to the preview plus M01
  changes, so integration can cherry-pick or rebase onto
  `codex/android-preview`.
- No physical-device/emulator testing (none available): startup,
  frame rate, memory, Bangla IME/shaping, TalkBack walkthrough,
  keyboard behaviour on hardware, low-end performance — all
  unverified.
- Persistence is still unencrypted SharedPreferences JSON (preview
  only). History encode remains O(history) when history changes.
- No backend adapter yet (per ALPHA1.md, neither Android branch
  depends on the delivery service); clientId rule is implemented
  locally ready for it.
