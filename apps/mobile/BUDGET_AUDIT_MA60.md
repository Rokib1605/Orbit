# MA60 — Entry-level budget audit (VM-measured only)

Scope: `apps/mobile` in the local rehearsal tree, measured
2026-12-26 on the VM. **No FPS, jank, cold-start, memory,
battery, radio or APK-size claim is made anywhere in this
document** — none of those can be measured here (no device,
no emulator run, no `android/` shell in this tree, and no
`dart`/`flutter` on this VM's PATH). Everything below is
source/asset size, static grep inventory, and code reading.
Local only; nothing pushed. No `lib/` code, report or
manifest was edited for this audit.

Repeatable measurement: `tool/budget_audit.dart` (pure
`dart:io`, no Flutter import):

```sh
cd apps/mobile
dart tool/budget_audit.dart
# shell equivalent of the headline numbers:
find lib  -name '*.dart' | wc -l
find lib  -name '*.dart' -exec cat {} + | wc -lc
find test -name '*.dart' -exec cat {} + | wc -lc
wc -c assets/pilot.json pubspec.yaml pubspec.lock
grep -rn 'Timer.periodic' lib --include='*.dart'
grep -rn 'BoundedLruCache' lib test --include='*.dart'
```

Honesty note: `dart` is not on this VM's PATH, so the tool
itself was not executed here; its logic was mirror-run in
Python and the shell commands above were run directly. Both
produced the numbers below. First run on a machine with the
SDK should confirm the tool prints the same table.

## 1. Size: lib / test per area (actual, run now)

| Area | Files | LOC | Bytes | KiB | Share of lib LOC |
|---|---:|---:|---:|---:|---:|
| `lib/` total (Dart) | 59 | 37,748 | 1,288,242 | 1,258.0 | 100% |
| `lib/m04/` | 26 | 21,597 | 739,028 | 721.7 | 57.2% |
| `lib/` root (8 files) | 8 | 7,136 | 248,550 | 242.7 | 18.9% |
| `lib/core/` | 12 | 4,736 | 161,236 | 157.5 | 12.5% |
| `lib/m03/` | 6 | 2,486 | 81,232 | 79.3 | 6.6% |
| `lib/m02/` | 4 | 948 | 31,561 | 30.8 | 2.5% |
| `lib/alpha/` | 3 | 845 | 26,635 | 26.0 | 2.2% |
| `test/` total (Dart, not shipped) | 65 | 22,982 | 772,428 | 754.3 | 60.9% of lib LOC |

Largest lib files: `m04/connected.dart` 86,351 B / 2,441 LOC,
`m04/spaces.dart` 63,066 / 1,974, `main.dart` 59,062 / 1,629,
`m04/calls.dart` 56,343 / 1,750, `thread.dart` 55,467 / 1,462,
`m04/account.dart` 54,146 / 1,538, `m04/attachments.dart`
53,426 / 1,561, `m04/voice.dart` 51,983 / 1,617,
`network_ui.dart` 46,129 / 1,406,
`m04/connected_conversation.dart` 45,999 / 1,131.

Findings:

- **GAP (repo weight, not runtime):** `lib/m04/connected.dart.orig`
  is a 74,548 B non-Dart editor backup sitting in `lib/` —
  5.5% of all lib bytes. It is not compiled, but it is cloned,
  grepped and can be mistaken for source. Recommend deleting
  it in a normal cleanup commit (not done here; audit-only).
- Source size is not binary size. With 44 imports in
  `main.dart`, zero `deferred` imports and every m04 screen
  reachable from the root, how much tree-shakes out of a
  release build is **unverified** (needs a release build +
  size analysis on a real shell).

## 2. Assets and dependencies

- Bundled assets: exactly one — `assets/pilot.json`,
  **1,727 B** (5 people / 6 rooms / 10 messages seed).
  `uses-material-design: true`; no bundled fonts, images,
  audio or video in `pubspec.yaml`. Avatars/art are
  `CustomPaint` (14 sites, 6 files); `Image.` / `NetworkImage`
  / `AssetImage` count in lib is **0**.
- `pubspec.yaml` 533 B; `pubspec.lock` 11,316 B, 50 locked
  packages: **6 direct main** (`flutter`,
  `flutter_localizations`, `flutter_riverpod` 2.6.1,
  `shared_preferences` 2.5.4, path deps
  `orbit_network_contract`, `orbit_delivery`), **2 direct dev**
  (`flutter_test`, `flutter_lints` 6.0.0), **42 transitive**
  (mostly shared_preferences platform splits + test stack).
  Path packages are small: `network_dart` + `alpha_dart`
  ≈ 1,729 LOC of lib Dart combined.
- This is a genuinely lean dependency surface for entry-level:
  no image, video, maps, analytics or crash SDK. The cost
  risk is not deps today; it is the first real-media/MLS/push
  dependency landing without a size budget (see §7).

## 3. Cache bounds inventory (grep `BoundedLruCache` / caps)

Bounded, with the actual cap in code:

| Cache / store | Cap | Where |
|---|---|---|
| Flutter image cache | 100 entries / 32 MiB (vs 1000 / 100 MiB default), set at startup | `core/performance.dart:18-19,53`, called `main.dart:53` |
| `BoundedLruCache` | caller-set `maxEntries`, runtime-guarded > 0, true LRU eviction | `core/performance.dart:63` |
| Visible-messages per room | ≤32 rooms, then clear-all | `store.dart:886` |
| Inbox projection / total-unread | 1 entry each, version-keyed | `store.dart:381,396` |
| Connected projection | ≤8 rooms, then clear-all | `m04/connected.dart:1595` |
| Diagnostics ring | 200 events | `core/diagnostics.dart:82` |
| Event dedupe | 2,000 ids | `core/network.dart:500` |
| Drafts | 200 entries × 4,000 runes | `core/draft_vault.dart:23,26` |
| Outbox | 200 entries, backoff ≤60 s, ≤5 attempts | `m04/storage.dart:260-265` |
| Attachment queue retained terminal | 200 | `m04/attachments.dart:491` |
| Call history / media list | 100 / 100 entries | `m04/calls.dart:381`, `m04/media.dart:314` |
| Scheduled / pending reservations | 50 / 50 | `m04/scheduled.dart:23`, `m04/media.dart:42` |
| Signals per poll page | 50, payload ≤16 KiB | `m04/call_signalling.dart:29,36` |
| History page | default 50, max 100 | `m04/history_backend.dart:143-144` |
| Search hits | top-50 default, sender-name cache is per-search transient | `m04/inbox.dart:33,41` |
| Message / composer text | 4,000 runes | `store.dart:73`, `m02/composer.dart:108` |
| MLS blob | 65,536 chars | `core/mls.dart:41` |

Gaps:

- **`BoundedLruCache` has zero lib callers** (grep: definition
  + ctor in lib; 3 test usages). The bounded primitive exists
  but nothing uses it; the real caches are hand-rolled
  clear-all maps (32/8 rooms). Clear-all is bounded and
  simple, but on an entry-level phone it turns a warm cache
  cold in one frame. Either adopt the LRU for
  visible/projection caches or delete the dead primitive —
  keeping an unused "bounded" class invites false assurance.
- **`ExpiringCache` (`core/secure_storage.dart:217`) is
  TTL-only**: no entry cap, no byte cap, prune is a full
  `backend.keys()` scan. It also has no lib caller yet
  (test-only), so this is a pre-landing fix, cheap now.
- **Domain data is unbounded**: `OrbitStore._messages/_rooms`
  (plus `_byRoom/_byId/_roomById` indexes), connected
  `rooms/cursors/drafts/...`, `plans`, spaces
  `spaces/meetups/polls/offlineQueue` have no count or byte
  cap. That is correct for "your data is not cache", but it
  means RAM and the persisted history string grow linearly
  forever (see §5). The budget question is paging/windowing,
  not eviction.
- Attachment size caps are generous for entry-level storage
  (photo/voice 25 MiB, file 100 MiB, video 200 MiB,
  `m04/attachments.dart:76-79`; server cap 25 MiB in
  `m04/media.dart:36`) — currently synthetic, no bytes move,
  so this is a policy number to revisit before real media,
  not a present cost.
- Memory-pressure path exists: lifecycle shed clears image
  cache + store derived caches (`main.dart:152-154`,
  `store.dart:118`), never drafts/outbox/messages. Good.

## 4. Polling / timer inventory (grep `Timer` / `Duration`)

12 `Timer.periodic` sites in 7 lib files; 3 one-shot `Timer`s.

Network-facing polls (the battery/radio budget):

| Poll | Interval | Overlap guard | Unchanged-skip |
|---|---|---|---|
| Room state (presence/typing/incoming) | **4 s** `roomStatePollInterval` | yes (`_refreshing`) | yes, notify only on change (`network_ui.dart:431-475`) |
| Call state (2 screens) | **3 s** `callStatePollInterval` | yes (`_polling`) | yes (`call_screen.dart:251`) |
| Foreground sync | caller interval, **floored at 5 s** in code | yes (`_foregroundSyncInFlight`) | n/a |
| Presence heartbeat | 20 s (server TTL 45 s) | client-identity check | n/a |
| Typing throttle | 3 s (server TTL 6 s) | — | — |
| Linked-store plan tick | 15 s, only if `plans.isNotEmpty` | — | — |

Local UI tickers (no network): voice playback 200 ms and
recording 250 ms ×2 — only while playing/recording, cancelled
on stop/dispose; call screens 1 s ×2 (duration clock);
auth resend countdown 1 s for 30 s; composer long-press
550 ms one-shot; draft flush debounce 220 ms one-shot;
send timeout one-shot in `connected.dart:1909`.

Gaps:

- **The constrained-device multiplier is not wired.**
  `SyncConstraints.pollMultiplier` (4× when battery/network
  constrained, `core/lifecycle.dart:138`) and
  `ConnectedInbox.startForegroundSync` (`m04/connected.dart:1518`)
  have **no lib callers** (tests only for the multiplier).
  So today nothing actually polls slower on a saver/metered
  device, and foreground sync only runs if some future caller
  starts it. The 5 s floor inside it is real code, but dead
  until wired — do not claim saver behaviour.
- Room/call poll intervals are constructor-overridable with
  **no floor** at the call site (`network_ui.dart:201`,
  `call_screen.dart:298` use the constants, but nothing stops
  a future caller passing 500 ms). Only foreground sync
  floors its interval. Proposed floor enforcement in §7.
- Worst-case concurrent timers in a connected call: room poll
  4 s + call poll 3 s + heartbeat 20 s + 1 s call clock +
  15 s plan tick. Each is individually guarded; the aggregate
  wakeup rate (~0.9/s) is a device measurement, unverified.

## 5. Startup path (`lib/main.dart:51-108`)

Before first frame, non-USB path:

1. `WidgetsFlutterBinding.ensureInitialized()`,
   `configureImageCacheBounds()`, error handlers — sync, cheap.
2. Five loads started **concurrently**, awaited in original
   order with failure semantics preserved (MA52):
   seed asset `rootBundle.loadString('assets/pilot.json')`,
   history string, meta string, `appearance.load()`,
   `OrbitPrefs.onboarded()`. No network await. Good shape.
3. `OrbitStore(seed, saved:, savedMeta:)` constructed
   synchronously: `jsonDecode` of seed + saved history/meta,
   full validation pass, `_reindex()` building three indexes.
4. `runApp(ProviderScope(... OrbitApp(showIntro: true)))`,
   then splash → onboarding/auth → home.

Costs / gaps:

- `appearance.load()` is one future but **6 sequential**
  `SharedPreferencesAsync` reads inside it
  (`m03/onboarding/onboarding.dart:34-46`: theme, textScale,
  reducedMotion, language, notifications, accent), plus a 7th
  read for onboarded. The concurrency in `main` does not
  cover this inner chain. Each read is a platform-channel
  round trip on device — latency unverified here, but
  parallelising or batching is a free win.
- The 1,727 B seed is loaded and decoded on **every** launch
  even when saved history exists (it is the corruption
  fallback). Trivial at this size; the pattern matters if the
  seed grows.
- **History decode is whole-document and uncapped**: the
  entire persisted history JSON is read as one
  SharedPreferences string, decoded and indexed on the main
  isolate before `runApp`, and `flush()` re-encodes the whole
  history (`encodeHistory()`, `store.dart:639`) on change
  (split history/meta + 220 ms debounce already mitigate
  write frequency, not size). At pilot scale this is nothing;
  at 10k messages it is the single biggest entry-level
  startup/RAM risk in the app. No size cap, paging or isolate
  offload exists today.
- **Splash adds a fixed 1,400 ms** animation (350 ms with
  reduced motion) after `runApp` before auth/home
  (`m03/onboarding/onboarding.dart:91-103`), including for
  returning onboarded users. That is perceived startup spent
  on branding, on exactly the slow phones that can least
  afford it. Proposed budget in §7.
- USB-lab path (`ORBIT_USB`) skips all loads and runs
  immediately — good for lab, not a user path.

## 6. Placeholder / empty-state / list cost notes

- Empty states: `OrbitEmptyState` (4 call sites) = static
  `CustomPaint` illustration at 170 px + title/hint/button.
  No image decode, no animation, `shouldRepaint` compares
  scene/logo progress. Cheap and honest.
- Loading: `InboxLoadingList` = 5 `const OrbitSkeletonRow`s,
  **no shimmer animation** (skeleton/shimmer grep: static
  rows only), with a live-region semantics label. This is
  the right entry-level choice — zero ticker cost while
  loading.
- Progress indicators: 1 `CircularProgressIndicator`,
  5 `LinearProgressIndicator` in lib. `Placeholder` widget: 0.
- Lists: `ListView.builder` ×5 — thread ×2,
  connected conversation, call history, network lab — i.e.
  the unbounded/user-grown lists are builder-based. But
  eager `ListView(` ×26 (15 files) and
  `SingleChildScrollView` ×15 (11 files) remain; most are
  bounded settings/profile/forms, some iterate user-grown
  collections (spaces polls/meetups, saved items, friends).
  Eager lists build every child up front; fine at tens of
  rows, a jank/RAM risk at hundreds. Audit rule in §7.
- `AnimatedBuilder` ×24 (13 files), `AnimationController` ×1
  (splash only), `setState` ×144 (24 files), `const` widget
  expressions ≈1,663. **`RepaintBoundary` ×0**: avatar/art
  `CustomPaint`s inside scrolling lists have no repaint
  isolation, so a repainting row can dirty a larger layer.
  Whether that matters is a device frame measurement —
  unverified — but adding boundaries around list-row art is
  the standard cheap guard.
- No raster images anywhere means the 32 MiB image-cache cap
  is currently a guard for future media, not a present cost.

## 7. Proposed entry-level budgets — pass / gap

Target class assumed for the numbers (assumption, not a
measurement): 2–3 GB RAM Android, slow eMMC, metered data.
"Pass" = current code already meets it by inspection;
"Gap" = does not, or the mechanism exists but is unwired.

| # | Budget | Now | Verdict |
|---|---|---|---|
| B1 | Bundled assets ≤256 KiB, no bundled raster/font | 1,727 B, one JSON | **Pass** |
| B2 | Direct main deps ≤8, no media/analytics SDK without a size review | 6 direct main | **Pass** |
| B3 | Image cache ≤100 entries / ≤32 MiB before real media lands | exactly that, set at startup | **Pass** |
| B4 | Every derived cache has a stated entry cap | visible 32, projection 8, inbox/unread 1, diagnostics 200, dedupe 2,000 | **Pass**, except B5 |
| B5 | No dead/unbounded cache primitives | `BoundedLruCache` unused in lib; `ExpiringCache` TTL-only, no cap | **Gap** — adopt or remove; cap before first caller |
| B6 | Network poll floors enforced in code: room ≥4 s, call ≥3 s, sync ≥5 s, heartbeat ≥20 s | defaults meet floors; only sync enforces its floor | **Partial** — floor room/call at construction |
| B7 | Constrained (saver/metered) devices poll ≥4× slower | multiplier defined, **no lib caller**; foreground sync also uncalled | **Gap** — wire or drop the claim |
| B8 | Sub-second timers only while user is actively recording/playing/ringing | 200/250 ms voice, 1 s call/auth, all stop on end/dispose | **Pass** |
| B9 | No network await before first frame; ≤5 concurrent local loads | 5 concurrent, no network | **Pass** |
| B10 | Startup prefs reads batched/parallel, not sequential chains | 6 sequential reads inside `appearance.load()` + 1 onboarded | **Gap** — parallelise |
| B11 | Persisted history: size budget + paging before it can grow unbounded (propose: warn at 2 MiB encoded, page/window decode, consider isolate decode) | whole-document decode/encode, no cap | **Gap** — biggest startup/RAM risk |
| B12 | Splash/branding delay ≤600 ms, skipped or instant for returning onboarded users (350 ms reduced-motion already) | fixed 1,400 ms for everyone | **Gap** |
| B13 | User-grown lists use `ListView.builder`; eager `ListView` only for bounded (<~50) children | builder for thread/connected/calls; 26 eager lists, some user-grown | **Partial** — audit spaces/saved/friends lists |
| B14 | Loading/empty states: no ticker/shimmer, no image decode | static skeleton ×5, CustomPaint empty states | **Pass** |
| B15 | Repaint isolation for CustomPaint art in scrolling lists | `RepaintBoundary` ×0 | **Gap** (cheap guard; effect unverified) |
| B16 | No non-source files under `lib/` | `connected.dart.orig` 74,548 B | **Gap** — delete in cleanup |
| B17 | Source growth guard: flag lib growth >10% or any new direct dep per milestone, re-run this audit | lib 1,258.0 KiB / 37,748 LOC baseline recorded here | **Proposed** — baseline set by this doc |
| B18 | Real-media caps revisited for entry storage before bytes move (propose photo ≤10 MiB default on constrained) | 25/100/200 MiB caps, synthetic today | **Deferred** — decide at media landing |

Suggested order: B16 (one delete), B10 (parallel prefs),
B6+B7 (floor + wire multiplier, or remove dead code),
B12 (splash), B5 (cap `ExpiringCache`, adopt/remove LRU),
then B11 (history paging — the only structural one) before
real history volume exists.

## 8. Unverified list (honest)

- FPS / frame times / jank on any device or emulator.
- Cold/warm start milliseconds; `SharedPreferencesAsync`
  latency; splash-to-home perceived time on hardware.
- Peak RSS/PSS, low-memory kill behaviour, cache behaviour
  under real pressure (shed path exists, unmeasured).
- APK/AAB size, tree-shaking result, per-ABI split — no
  `android/` shell in this tree; `build/` here is test cache
  (~54 MB), not a release artifact, and must not be quoted
  as app size.
- Battery/radio cost of the poll set, singly or combined.
- Bangla text shaping/layout cost at large text scale.
- Image-cache behaviour with real media (none exists yet).
- `tool/budget_audit.dart` execution under a real Dart SDK
  (mirror-run in Python + shell here; no `dart` on VM PATH).
- `flutter analyze` / test suite for this change: not run —
  this audit adds only this doc and `tool/budget_audit.dart`,
  neither imported by `lib/` or `test/`.

## Files

- Added: `BUDGET_AUDIT_MA60.md` (this file),
  `tool/budget_audit.dart` (3,563 B, repeatable measurement).
- Not edited: all of `lib/`, `test/`, `MUSE2_NEXT_REPORT.md`,
  `pubspec.yaml`/`pubspec.lock`, manifests. Nothing pushed.
