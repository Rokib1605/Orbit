# Adda Android Marathon — Muse 2 report

Branch: `muse/adda-android-marathon` (continuation of
`muse/android-m04-connected`). Baseline: reviewed integration
`codex/alpha1-android-integration` @ `6b6f6b32` (multi-room API +
signed device approval contracts; Android app code unchanged from
`ff8e9d42`). Ownership: `apps/mobile/**` only. Fictional/synthetic
data only; base64 is not encryption; no fake live/security/receipt
claims. Preview, USB rehearsal and Network Lab remain clearly
distinguished modes.

## M04 CP1 — Connected inbox

- Status: pushed. Commit: `28b94972` on
  `muse/android-m04-connected` (parent of marathon branch).
- Changed: `lib/m04/inbox.dart`, `lib/m04/inbox_state.dart`,
  `lib/main.dart`, `lib/store.dart`, `test/m04_inbox_test.dart`
  (5 files, +884/−32).
- Screenshots: `m04_cp1_inbox.png`, `m04_cp1_search.png`,
  `m04_cp1_offline.png` (goal files).
- Tests: `flutter analyze` clean; `flutter test`
  **87 passed / 12 skipped** (golden PNGs absent).
- Backend dependencies: multi-room list/sync RPC (delivered as
  CP03 `inbox`/`sync_all`, consumed in MA01b).
- Limitations: search local-only; pin/mute/archive local flags in
  main app; retry treated refresh completion as success — fixed
  in MA01b per ChatGPT review.
- Next: CP2 messaging screen.

## M04 CP2 — Complete messaging screen

- Status: pushed. Commit: `4090c601` on
  `muse/adda-android-marathon`.
- Changed: `lib/m04/thread_extras.dart`, `lib/thread.dart`,
  `lib/store.dart`, `test/m04_thread_test.dart`.
- Screenshots: `m04_cp2_thread.png`, `m04_cp2_selection_long.png`
  (goal files).
- Tests: `flutter analyze` clean; `flutter test`
  **103 passed / 12 skipped**.
- Limitations: receipt derivation from USB snapshot `through`
  could not distinguish private progress from public receipts —
  split in MA01b.
- Next: MA01b retry fix + connected multi-room layer.

## MA01b — Verified retry + multi-room inbox/sync_all connected layer

- Status: pushed. Commit: `56c1ddfa` on
  `muse/adda-android-marathon`.
- Scope: ChatGPT CP1 review points 1, 3, 4, 5.
- Changed files:
  - `lib/m04/inbox_state.dart` — `RetryOutcome` verified-retry
    design: only a probe returning `verifiedLive` (real round-trip
    + live status) clears offline as live; refresh-completes-but-
    not-live stays offline; session failure is a distinct
    `revoked` state; legacy local reload records `localReloaded`
    and never sets `verifiedLive`; installed verified probe
    cannot be bypassed via `retry()`.
  - `lib/m04/connected.dart` (new) — `MultiRoomController` over
    injectable RPC v1 transport (adapter over existing
    `NetworkClient.call`): `inbox` pagination with cursor restart
    on refresh and room de-duplication; `sync_all` batching
    (≤20 rooms, rooms×limit ≤200), per-room cursors, per-room
    error isolation, wrong-room event dropping, duplicate
    suppression, seq-gap hold, edit-supplies-preview /
    delete-never-previews, pinned/archived/muteUntil mapping,
    foreground sync, reconnect backoff resuming cursors,
    401-class revocation clearing sensitive in-memory state,
    per-account isolation of rooms/cursors/events/drafts/pending.
  - `lib/m04/connected_panel.dart` (new) — Network Lab connected
    multi-room panel, mode-labelled synthetic, verified Retry.
  - `lib/network_lab.dart` — panel wired to the lab client;
    account adopted after discovery.
  - `lib/main.dart` — connected inbox retry is verified
    (refresh + `status == 'Live'` check; closed = revoked);
    preview retry stays labelled local; revoked banner state.
  - `lib/m04/inbox.dart` — revoked banner copy/icon.
  - `lib/m04/thread_extras.dart` — `ReceiptSource` split:
    "Read by N" only from public, privacy-enforced receipts;
    private/unknown sources downgrade to `Sent`.
  - `lib/store.dart` — USB snapshot `people[].through` no longer
    shown as "Read by N" (cannot distinguish private progress);
    CP03 pinned/archived/muteUntil mapped into inbox UI state
    when present.
  - `test/m04_connected_test.dart` (new) — 19 connected-mode
    tests with scripted fake transport.
  - `MUSE2_MARATHON_REPORT.md` (this file).
- Screenshots: `m04_ma01b_connected_offline.png` (goal files;
  connected panel + offline banner with verified Retry, rooms,
  unread badge, pin/mute icons; visually inspected, no overflow).
  Plus CP1/CP2 screenshots listed above.
- Tests executed (actual): `dart format` on touched files;
  `flutter analyze` — **No issues found**;
  `flutter test` full suite — **122 passed / 12 skipped / 0 failed**
  (103 previous + 19 new MA01b). New tests cover: retry
  verifies live / refresh-ok-but-not-live stays offline / throw →
  error / session throw → revoked / local reload never live /
  probe bypass impossible / verifyLive round-trip outcomes;
  inbox pagination dedupe + refresh restart + muteUntil;
  sync_all cursor advance, per-room error isolation, wrong-room
  drop, dedupe, seq-gap hold, edit/delete preview rules, `more`
  draining, contract batching limits; private unread vs public
  receipts; revocation clears state; account isolation;
  reconnect resumes cursors and stops on revocation; connected
  panel widget with verified retry.
- APK / CI: read-only workflow inspection — `alpha-android.yml`
  and `android-network-lab.yml` trigger on push to
  `codex/alpha1-android-integration` only (path-filtered), so
  pushing `muse/adda-android-marathon` does **not** trigger APK
  CI. No workflow files modified (ownership). APK artifacts will
  exist only after ChatGPT integration to the codex branch or a
  workflow trigger change by its owner.
- Backend dependency requirements (for Muse 1 / ChatGPT):
  1. Typed `network_dart` methods `inbox(limit, cursor)` and
     `syncAll(cursors, limit, waitMs)` with `sync`-grade
     validation (Android currently uses generic
     `NetworkClient.call` via an adapter in `apps/mobile`).
  2. Typed connection-state stream (replace status-string parsing
     in USB mode: `Live`/`Reconnecting`/…).
  3. USB snapshot must expose PUBLIC receipts separately from
     private read progress; until then Android shows `Sent`
     instead of "Read by N" in USB mode.
  4. Room display names/aliases in `inbox` summaries (panel
     currently shows Direct/Group + preview; member aliases are
     not in the CP03 summary shape).
- Known bugs / limitations:
  - Connected multi-room UI lives in Network Lab mode; the main
    connected (USB) inbox still projects the paired-account
    snapshot, now with verified retry and summary-field mapping.
    Unifying both on `MultiRoomController` needs the typed client
    + account session in the main app (MA01/MA03).
  - Drafts/pending/cursors are in-memory only (encryption-gated
    storage is MA04); revocation clears them.
  - Preview envelopes are synthetic decode only; production
    previews must come from verified decrypted events.
  - Bangla glyphs render as tofu in headless screenshot harness
    (known font gap since M03); device rendering unaffected.
- Next unfinished work: MA01 remainder (group membership, friend
  requests/blocking UI on connected layer, pagination UI in main
  inbox, multi-device sync behaviour), then MA02 premium UI /
  branding, MA03 account/device, MA04 offline storage, MA05
  attachments/notifications, MA06 Spaces/meetups, MA07 advanced
  chat, MA08 voice messages, MA09 calls, MA10 APK/verification,
  MA11 Phase-3 prototypes — each pushed as its own checkpoint
  with this report updated.

## MA01c — Complete M04 connected messaging

- Status: complete locally; commit: **this commit** on
  `muse/adda-android-marathon` (parent fills the pushed SHA in
  the next checkpoint's report update).
- Scope: remaining M04/MA01 items. Connected conversation in
  Network Lab (open room from panel, sync_all projection, send
  with stable clientId, reply/edit/delete/heart/read via
  existing ops, dedupe by id/seq/clientId, failed-retry bubble);
  group membership UI (list/add/remove/transfer/leave, owner
  gating, honest errors) + labelled preview; friends/blocking
  (invite/accept/block/unblock, blocked direct excluded, groups
  stay) + labelled preview; message-history pagination
  (window + older `sync` slices, scroll retained); draft
  restoration via in-memory per-account vault across controller
  recreation; multi-device behaviour (prefs sync, remote send
  once, private read clears unread without public receipt);
  scheduled/saved/Moments/availability/voice-note/attachment/
  call entry points reachable and labelled prototype.
- Changed files: `lib/m04/connected.dart`,
  `lib/m04/connected_conversation.dart` (new),
  `lib/m04/connected_panel.dart`, `test/m04_ma01c_test.dart`
  (new), `M04_REPORT.md` (new), `M04_INTEGRATION.md` (new),
  `MUSE2_MARATHON_REPORT.md` (this file). `apps/mobile/**` only.
- Screenshots: `m04_ma01c_conversation.png`,
  `m04_ma01c_members.png`, `m04_ma01c_friends.png` (goal files;
  visually inspected, no overflow).
- Tests executed (actual): `dart format` on touched files;
  `flutter analyze` — **No issues found**; `flutter test` full
  suite — **131 passed / 12 skipped / 0 failed** (122 previous +
  9 new MA01c).
- APK / CI: unchanged — marathon pushes do not trigger the
  path-filtered workflows; no workflow files modified.
- Backend dependency requirements: typed `inbox`/`syncAll`
  client methods; room/member aliases in summaries; delivered
  signal; confirm membership/friends result shapes and
  owner-leave semantics; edit/delete in alpha/phone contract;
  public-vs-private receipts in USB snapshot; before-cursor
  history op. Detail in `M04_INTEGRATION.md`.
- Known bugs / limitations: connected multi-room UI in Network
  Lab mode (main-app unification needs typed client + session,
  MA03); drafts/pending/cursors in-memory until MA04; synthetic
  envelope decode only; membership/friends shapes parsed
  defensively pending Muse 1 confirmation.
- Next unfinished work: MA02 premium UI/branding, then MA03
  account/device, MA04 offline storage, MA05
  attachments/notifications, MA06 Spaces/meetups, MA07 advanced
  chat, MA08 voice messages, MA09 calls, MA10 APK/verification,
  MA11 Phase-3 prototypes — each pushed as its own checkpoint
  with this report updated.

## MA02 — M05 Adda premium UI and branding (reconciled onto MA01c)

- Status: pushed. Commit: `aa0af833` on
  `muse/adda-android-marathon`.
  Reconciled from a duplicate-base MA02 patch onto the correct
  marathon head (MA01c f39c251c); MA01 connected features and
  tests preserved intact.
- Baseline (reconstructed marathon head): analyze clean,
  131 passed / 12 skipped.
- After: `dart format` on touched files, `flutter analyze`
  **No issues found**, `flutter test` **162 passed / 16 skipped /
  0 failed** (131 + 31 new MA02 tests; skips are absent golden
  PNGs, including 4 MA02 screenshot tests).
- What changed: configurable design tokens
  (`lib/m04/design_tokens.dart`) with Mint orbit / Lilac dusk
  accents persisted via appearance prefs + settings picker;
  user-visible ORBIT→Adda branding (audit clean; internal
  identifiers/env names unchanged); dark/light/system themes via
  `addaTheme` (legacy `orbitTheme` delegates); bubble grouping,
  sender colours, quote/reaction/meta token colours in preview
  thread AND connected conversation; `AddaAvatar`/
  `AddaGroupAvatar` in inbox, connected panel/conversation,
  members/friends; tab selected icons + unread badge; inbox
  semantics, pinned/all-chats sections in connected panel;
  empty/loading/error state panels; Bangla font fallbacks,
  responsive matrix + accessibility semantics, WCAG AA token
  pairs (tested). Network Lab panel bounded/scrollable so MA02
  theme sizing cannot push Lab controls off small screens.
- Screenshots: `m04_ma02_inbox_dark.png`,
  `m04_ma02_inbox_light.png`, `m04_ma02_thread_dark.png`,
  `m04_ma02_thread_light.png` (360x720, goal files; visually
  inspected — selected-chip contrast fixed after inspection;
  Bangla tofu is the headless harness font gap, not device).
- APK / CI: unchanged; no workflow files modified.
- Backend dependency requirements: none new. Connected
  conversation grouping is sender-adjacency only (connected
  message model has no per-message timestamp, so no date
  separators there); room/member display names still need
  aliases in inbox summaries (MA01c requirement stands).
- Known bugs / limitations: branding tokens/assets remain
  owner-configurable, no final branding approval invented;
  connected accent follows the app appearance prefs (no separate
  connected-home theme on this base).
- Next unfinished work: MA03 account/device, then MA04–MA11 as
  listed under MA01c.

## MA03 — A03 connected account and device experience

- Status: pushed.
- Commit: `682673a7` on `muse/adda-android-marathon`.
- Scope: registration/login on existing `AuthGateway` with
  exact mock labelling ("Preview sign-in — not verified
  identity" on welcome, footer, Profile/Settings rows and the
  Account & devices banner); verified-provider integration
  point (`VerifiedProviderGateway`, unconfigured adapter fails
  honestly, UI disabled behind `AccountFlags`); Dart-side App
  Links (`AddaDeepLink`: invite/enrollment routing, expiry,
  malformed/foreign/sensitive-link rejection) with manifest +
  assetlinks spec in `MA03_INTEGRATION.md`; device-proof
  abstraction (`DeviceProofProvider`: labelled fake for
  tests/preview, platform-channel provider that fails honestly
  until the native Keystore side exists — Kotlin spec in
  integration doc); explicit second-device approval per
  `ADDA_DEVICE_APPROVAL.md` (5-minute deadline, single-use
  handle/callback, opaque-id QR placeholder + manual code,
  claim challenge never displayed, distinct approve/deny
  challenges, fingerprint comparison checkbox gating Approve,
  deny/expiry/replay/wrong-account/wrong-key fail closed,
  claim exactly once); session/device management (list with
  current/trusted markers, revoke one/others, current-device
  revocation clears DraftVault + sensitive in-memory state and
  shows revoked signed-out state, logout, account switching
  with per-account isolation); passkey + recovery interfaces
  behind flags, labelled prototype, no fake success, recovery
  code format validation only. Wired from Profile
  ("Account & devices") and Settings linked-devices/account
  rows; preview skip, USB mode and Network Lab untouched.
- Changed files: `lib/m04/account.dart` (new),
  `lib/m03/auth/auth.dart` (labelling + disabled verified
  provider entry), `lib/m03/profile/profile.dart`
  (`onAccountDevices` wiring + labels), `lib/main.dart`
  (Account & devices tile/route), `test/m04_ma03_account_test.dart`
  (new), `MA03_INTEGRATION.md` (new),
  `MUSE2_MARATHON_REPORT.md` (this file). `apps/mobile/**` only,
  no new dependencies.
- Screenshots: `m04_ma03_signin.png`, `m04_ma03_sessions.png`,
  `m04_ma03_approval.png` (360x720, goal files; visually
  inspected — mock labelling, disabled verified provider,
  sessions with Revoke, candidate fingerprint + consent gate
  all readable; headless harness renders the OrbitButton label
  as blocks, a pre-existing font artifact, other text fine).
- Tests executed (actual): `dart format` on touched files;
  `flutter analyze` — **No issues found**; `flutter test` full
  suite — **186 passed / 19 skipped / 0 failed** (162 previous
  + 24 new MA03; +3 screenshot tests skip without goldens).
  New tests cover mock-vs-verified labelling, verified/passkey
  honest failure, fake-vs-platform proof, deep-link
  valid/expired/malformed/sensitive, fingerprint format +
  mismatch, enrollment happy/deny/expire/wrong-account/
  wrong-key/re-review invalidation/bad signature/single-use
  replay/claim-once, session revoke/revocation-clears-state/
  logout/account-switch isolation, recovery validation, and
  widget flows at 360dp dark + light.
- APK / CI: unchanged; no workflow files modified, marathon
  pushes do not trigger the path-filtered APK workflows.
- Backend/platform dependency requirements: public approval
  transport (lab is loopback/fixture, process-local state);
  candidate-SPKI conveyance for `review` (QR may only carry
  the opaque id); verified OIDC provider config + App Links
  domain/assetlinks + manifest intent filters (no `android/`
  folder in this snapshot — exact spec in
  `MA03_INTEGRATION.md`); native Keystore channel
  implementation + physical-device tests; typed
  session/device list + revoke ops in `network_dart`;
  Credential Manager passkeys; reviewed recovery policy;
  reviewed QR encode/scan plugin decision.
- Known bugs / limitations: account/session/enrollment data
  in the UI is synthetic (labelled); enrollment runs against
  the in-memory fake transport implementing the contract, not
  the HTTP lab; QR is a non-scannable placeholder with manual
  entry; sign-in-again after revocation is preview-only and
  does not restore sessions.
- Next unfinished work: MA04 offline/local storage, then
  MA05–MA11 as listed under MA01c.

## MA04 — A04/A05 offline and local storage

- Status: complete, pushed.
- Commit: `5861d7af` on `muse/adda-android-marathon`.
- Scope: versioned per-account local store (schema v2, v1→v2
  migration, corruption quarantine + labelled recovery) over
  injectable backends (in-memory tests/preview;
  SharedPreferences app-private durable backend, lazy/guarded
  where the platform plugin is absent); durable inbox
  summaries, per-room sync cursors, private read progress,
  drafts, events (capped 200/room) and outbox restored after
  restart with stale/last-synced labelling; outbox with stable
  clientId, per-room ordered flush, ack/echo dedupe, backoff
  2–60s, max 5 attempts then failed/manual retry; reconnect
  resumes cursors and flushes only after a verified-live sync;
  multi-account isolation by encoded namespace; logout/
  revocation/clear-data wipe one account only (revocation
  stops the outbox); `EnvelopeCodec` boundary for Muse 1's
  reviewed encryption library with synthetic base64 codec
  labelled "not encryption"; `SecureKeyStore` boundary with
  labelled fake and honest platform-channel provider;
  offline/queued/failed UI indicators and Storage & offline
  settings (usage, honesty labels, clear local data).
  Synthetic data only — ordinary storage is never called
  encrypted and no E2EE is claimed.
- Changed files: `lib/m04/storage.dart` (new),
  `lib/m04/connected.dart`, `lib/m04/connected_panel.dart`,
  `lib/m04/account.dart` (wipe hook), `lib/network_lab.dart`,
  `lib/main.dart` (storage tile),
  `test/m04_ma04_storage_test.dart` (new),
  `MA04_INTEGRATION.md` (new), `MUSE2_MARATHON_REPORT.md`.
  `apps/mobile/**` only, no new dependencies.
- Screenshots: `m04_ma04_offline.png`, `m04_ma04_storage.png`
  (360x720, goal files; visually inspected — offline
  last-synced/stale/queued labelling and storage honesty copy
  readable, no overflow).
- Tests executed (actual): `dart format` on touched files;
  `flutter analyze` — **No issues found**; `flutter test` full
  suite — **196 passed / 21 skipped / 0 failed** (186 previous
  + 10 new MA04; +2 screenshot tests skip without goldens).
  New tests cover restart restore, reconnect flush/no
  duplicates, backoff/exhaustion/manual retry, account
  isolation, logout/revocation wipe, SessionController wipe
  hook, corruption/migration, codec/key-store honesty, and
  widget offline/storage states dark + light.
- APK / CI: unchanged; no workflow files modified, marathon
  pushes do not trigger the path-filtered APK workflows.
- Backend/platform dependency requirements: Muse 1 reviewed
  MLS/encryption library behind `EnvelopeCodec` (CP02) before
  any real protected data is stored; native `adda/secure_keys`
  Keystore channel; durable-store upgrade decision
  (files/SQLite + backup rules) for real data; typed
  `inbox`/`syncAll` in `network_dart`; physical-device
  restart/airplane-mode/wipe/key-invalidation tests. Detail in
  `MA04_INTEGRATION.md`.
- Known bugs / limitations: persisted data is synthetic only
  and not encrypted; SharedPreferences backend is ordinary
  app-private storage; events capped at 200/room; preview
  storage screen uses a preview account namespace; native
  Keystore channel not yet implemented (provider fails
  honestly).
- Next unfinished work: MA05 attachments/notifications, then
  MA06–MA11 as listed under MA01c.

## MA05 — A07 attachments and notifications

- Status: complete, pushed.
- Commit: `ba84b353` on `muse/adda-android-marathon`.
- Scope: attachment manifest (photo/video/file, size limits
  25/200/100 MB, mime allow-lists, plain-name + sha256 checksum
  validation, encryption-state labelling); picker interface
  with labelled fake + honest platform-channel provider
  (grant/cancel/denied/permanent states, settings guidance);
  preview sheet with caption/remove/replace; synthetic transfer
  queue reusing MA04 outbox patterns (stable clientId dedupe,
  per-room ordering, progress/pause/resume/retry/cancel,
  restart persistence with active→queued restore, per-account
  namespace); download cards + temp-file custody abstraction
  with cleanup on cancel/logout/revocation; attach flow wired
  into preview thread and connected conversation (queue cards
  above composer); notifications: permission flow UI,
  content-free default (preview opt-in off by default with
  lock-screen warning), per-chat mute/archived gating, badge
  count excluding muted/archived, per-room grouping summaries,
  quiet-hours placeholder for MA06, push-token
  register/rotate/unregister lifecycle with labelled synthetic
  registry, tap-payload routing rejecting malformed/sensitive
  payloads. Nothing is uploaded, downloaded or delivered; UI
  labels synthetic transfer/download and inactive background
  delivery everywhere.
- Changed files: `lib/m04/attachments.dart` (new),
  `lib/m04/connected_conversation.dart`, `lib/main.dart`
  (Notifications tile), `lib/thread.dart` (attach button),
  `test/m04_ma05_attachments_test.dart` (new),
  `MA05_INTEGRATION.md` (new), `MUSE2_MARATHON_REPORT.md`.
  `apps/mobile/**` only, no new dependencies.
- Screenshots: `m04_ma05_attachments.png`,
  `m04_ma05_notifications.png` (360x720, goal files; visually
  inspected — synthetic/not-encrypted labels and content-free
  default readable, no overflow).
- Tests executed (actual): `dart format` on touched files;
  `flutter analyze` — **No issues found**; `flutter test` full
  suite — **216 passed / 23 skipped / 0 failed** (196 previous
  + 20 new MA05; +2 screenshot tests skip without goldens). New tests cover
  manifest validation, picker grant/cancel/denial + honest
  platform failure, queue progress/dedupe/ordering/pause/
  failure-retry/cancel, restart persistence + account
  isolation, download temp cleanup + wipe, notification
  permission states, content-free default, mute/badge/grouping,
  token lifecycle, tap routing, and widget flows at 360dp
  dark + light.
- APK / CI: unchanged; no workflow files modified, marathon
  pushes do not trigger the path-filtered APK workflows.
- Backend/platform dependency requirements: native Photo
  Picker/SAF + EXIF stripping + thumbnails; app-private temp
  files + FileProvider; Muse 1 authorized resumable blob
  storage with expiry/quotas, encrypted media via reviewed
  library (CP02), attachment events in `sync_all`; native
  notification permission/channels; FCM push with content-free
  wakeups + token lifecycle server-side; physical-device
  verification. Detail in `MA05_INTEGRATION.md`.
- Known bugs / limitations: transfers/downloads/push are
  synthetic simulations of state only; open/share gated;
  preview queue is in-memory (persistence exercised via
  injectable backend in tests); notification prefs are
  session-local in preview; quiet hours completes in MA06.
- Next unfinished work: MA06 Spaces/meetups, then MA07–MA11
  as listed under MA01c.

## MA06 — A08/B05 Spaces and meetups

- Status: pushed. Commit: `3a1853ff` on
  `muse/adda-android-marathon`.
- Scope: Spaces list/detail/create with owner/member roles,
  leave/archive (owner leave archives locally; ownership
  transfer is a documented backend op, not faked), space-chat
  entry point, empty states; meetup creation with title/place
  (text only, no fake maps), date/time picker, Asia/Dhaka
  display with UTC storage, fictional invitees, validation
  (missing fields, past time); polls 2–6 options, single/multi
  choice, anonymous toggle labelled backend-dependent,
  vote/change/close, counts + percentages, poll-to-meetup
  conversion from winner; availability picker with 2h expiry
  and group summary (hidden/expired never shown); RSVP
  going/maybe/can't with capacity + waitlist, attendee list,
  organizer confirmation, reschedule with re-confirmation
  flags, cancel with reason + history; agenda grouped by
  Dhaka day; add-to-calendar interface with honest fake and
  pure-Dart .ics generation/export; reminder preferences
  (off/15m/1h/1d/custom), quiet hours completing the MA05
  placeholder (start/end, days, overnight windows, meetup
  exception), exact-alarm permission states with denied
  handling, persisted reminder registry restored on launch
  (reboot design), best-effort labelling everywhere;
  injectable SpacesTransport mirroring polls/availability ops
  with offline RSVP/vote queue (MA04 pattern) and documented
  meetup/RSVP ops for Muse 1. Spaces tab integrated in both
  preview and connected modes without breaking tabs/badges;
  Notifications quiet-hours tile now opens scheduling.
- Changed files: `lib/m04/spaces.dart` (new),
  `lib/m04/attachments.dart` (quiet-hours entry),
  `lib/main.dart` (Spaces tab + controller),
  `test/m04_ma06_spaces_test.dart` (new),
  `MA06_INTEGRATION.md` (new), `MUSE2_MARATHON_REPORT.md`.
  `apps/mobile/**` only, no new dependencies.
- Screenshots: `m04_ma06_spaces.png`, `m04_ma06_meetup.png`,
  `m04_ma06_quiet.png` (360x720, goal files; visually
  inspected — agenda/space/poll, RSVP/attendees, quiet-hours
  schedule all readable, no overflow).
- Tests executed (actual): `dart format` on touched files;
  `flutter analyze` — **No issues found**; `flutter test` full
  suite — **236 passed / 26 skipped / 0 failed** (216 previous
  + 20 new MA06; +3 screenshot tests skip without goldens).
  New tests cover meetup validation, space roles/archive,
  agenda grouping, poll vote/change/multi/close/conversion,
  RSVP waitlist/reschedule/cancel, availability expiry/privacy,
  quiet-hours boundaries (start inclusive, end exclusive,
  overnight, days, meetup exception), reminder registry
  restore + denied permission, .ics generation, offline queue
  flush, Dhaka labels, widget flows 360dp dark + light.
- APK / CI: unchanged; no workflow files modified, marathon
  pushes do not trigger the path-filtered APK workflows.
- Backend/platform dependency requirements: Muse 1 space/
  meetup/RSVP/confirm/reschedule/cancel/history ops with rev
  conflict rule, anonymous-poll identity protection, durable
  reminder dispatch (A08); native exact-alarm + BOOT_COMPLETED
  + calendar intent channels; physical-device verification.
  Detail in `MA06_INTEGRATION.md`.
- Known bugs / limitations: Spaces data is synthetic and
  session-local in preview (reminder registry + quiet hours
  persist via SharedPreferences backend); meetup sync, real
  alarms and calendar creation are not live; anonymous voting
  not enforced until backend support; reschedule UI offers
  +1 day shortcut (full picker in create flow).
- Next unfinished work: MA07 advanced chat, then MA08–MA11
  as listed under MA01c.

## MA07 — B01/B07 Advanced chat features

- Status: complete, pushed.
- Commit: `02fe8699` on `muse/adda-android-marathon`.
- Scope: typing tracker with 6s expiry and 1/2/N-typist labels,
  throttled typing sender with "don't send typing" privacy
  toggle (disabling mid-typing clears immediately); presence
  opt-in off by default, last-seen audiences
  (everyone/contacts/nobody), hidden/expired/blocked presence
  fails closed on every surface; pin limit (5) with ordering,
  keep-archived-on-new-message option, per-chat notification
  levels (all/mentions-only/none) with @mention detection
  honouring mute/archive; read-receipt privacy with per-chat
  override — private unread always clears, re-enabling receipts
  never publishes past private progress (baseline jump, tested
  incl. override removal); Saved collection + Moments
  (hearted/starred) with search and person/room/date filters,
  jump-to-original, remove, offline op queue, share/export
  labelled prototype; multi-device chat-control sync (rev wins,
  equal-rev last-write + device tiebreak, monotonic private
  read, reconnect reconcile with push-back); swipe-left archive
  with undo, long-press menu and semantics actions as
  accessible alternatives, gestures toggle; scheduled messages
  (Experimental) pending/cancel/reschedule preserved unchanged.
  Wired from Profile ("Privacy & chat") and Moments tab
  ("Saved & Moments").
- Changed files: `lib/m04/advanced_chat.dart` (new),
  `lib/main.dart` (wiring), `test/m04_ma07_advanced_test.dart`
  (new), `MA07_INTEGRATION.md` (new),
  `MUSE2_MARATHON_REPORT.md`. `apps/mobile/**` only, no new
  dependencies, existing tests untouched.
- Screenshots: `m04_ma07_privacy.png`, `m04_ma07_saved.png`,
  `m04_ma07_swipe.png` (360x720, goal files; visually inspected
  — privacy copy exact, saved cards/filters readable, swipe rows
  clean, no overflow).
- Tests executed (actual): `dart format` on touched files;
  `flutter analyze` — **No issues found**; `flutter test` full
  suite — **258 passed / 29 skipped / 0 failed** (236 previous
  + 22 new MA07; +3 screenshot tests skip without goldens). New tests cover
  typing expiry/multi/privacy, presence hidden/audiences/block/
  expiry, pin limit/ordering, archive behaviour, mentions,
  notification levels, receipt transitions incl. per-chat,
  saved CRUD/search/filters/offline queue, prefs-sync conflict/
  reconcile, swipe + long-press alternative + undo, widget
  flows 360dp dark + light.
- APK / CI: unchanged; marathon pushes do not trigger the
  path-filtered APK workflows.
- Backend dependency requirements: server-side last-seen
  audience + typing-privacy enforcement, chat-control rev/
  updatedAt/deviceId contract, saved/star ops, Moments export,
  server-mirrored notification levels for push. Detail in
  `MA07_INTEGRATION.md`.
- Known bugs / limitations: preview privacy settings are
  session-local; pin limit is local policy; inbox rows keep
  M03 swipe pin/mute (swipe-archive is the MA07 pattern row);
  saved sync transport is a labelled fake until typed ops land.
- Next unfinished work: MA08 voice messages, then MA09–MA11.

## MA08 — B02 Voice messages

- Status: complete, pushed.
- Commit: pushed `3af8c370`. MA07 recorded above as pushed
  `02fe8699`.
- Scope: recorder abstraction (start/pause/resume/stop/cancel,
  amplitude stream, 5:00 max with 30s warning, 1s minimum,
  Opus/Ogg 32kbps primary + AAC/M4A fallback format spec) with
  deterministic synthetic fake recorder and honest
  platform-channel recorder/permission (`adda/voice_recorder`,
  `adda/mic_permission`) that fail until native side exists;
  hold-to-record composer microphone (slide-left cancel,
  slide-up lock, release preview, haptics, semantics) plus
  accessible tap-to-record sheet — no hold-only functionality;
  locked recording bar with pause/delete/preview; preview
  before send with playback, waveform scrub, caption, delete,
  re-record; voice bubble with waveform seek, duration/
  position, 1x/1.5x/2x speed, speaker/earpiece route toggle,
  played state, single-playback-at-a-time; pure-Dart waveform
  peak-downsampling + deterministic synthetic fixtures +
  CustomPainter rendering with semantics; mic permission flow
  (rationale/denied/permanently-denied copy), low-storage gate,
  interruption recovery (≥1s recovered to preview, shorter
  discarded), temp-file cleanup on cancel/delete/logout/
  revocation wipe; upload/download via MA05 attachment queue
  with new `AttachmentKind.voice` manifest (duration required,
  audio mime allow-list), stable clientId dedupe, retry/cancel,
  offline queueing; wired into preview thread and connected
  conversation composers, replacing the voice-note prototype
  menu entry.
- Changed files: `lib/m04/voice.dart` (new),
  `lib/m04/attachments.dart` (voice kind), `lib/main.dart`
  (import), `lib/thread.dart` + `lib/m04/connected_conversation.dart`
  (composer wiring), `test/m04_ma08_voice_test.dart` (new),
  `MA08_INTEGRATION.md` (new), `MUSE2_MARATHON_REPORT.md`.
  `apps/mobile/**` only, no new dependencies (no audio plugin
  in pubspec — channel abstraction + fakes instead), existing
  tests untouched.
- Screenshots: `m04_ma08_recording.png`, `m04_ma08_bubble.png`
  (360x720, goal files; visually inspected — locked recording
  bar with waveform/timer/synthetic label readable, bubbles
  with progress/speed/route clear, no overflow; one truncated
  synthetic label found and shortened).
- Tests executed (actual): `dart format` on touched files;
  `flutter analyze` — **No issues found**; `flutter test` full
  suite — **281 passed / 31 skipped / 0 failed** (258 previous
  + 23 new MA08; +2 screenshot tests skip without goldens).
  New tests cover recorder state machine, hold/lock/cancel
  gesture thresholds, max/min duration, permission states,
  platform honest failure, low storage, interruption recovery,
  waveform downsample/determinism, playback single/speed/seek/
  played/route, queue dedupe/retry/download temp cleanup,
  widget bubble/panel/composer 360dp dark + light.
- APK / CI: unchanged; marathon pushes do not trigger the
  path-filtered APK workflows.
- Backend/platform dependency requirements: native recorder/
  player/permission channels + audio focus/proximity routing,
  Muse 1 encrypted resumable media contract over A07 ops
  (64KiB chunks, stable clientId, stale-roster rejection),
  played-receipt privacy decision, physical-device checks.
  Detail in `MA08_INTEGRATION.md`.
- Known bugs / limitations: recording/playback/transfer are
  synthetic simulations only — no microphone opened, no audio
  captured/played, no bytes move, and copy says so at every
  surface; preview recorder/player/queue are session-local;
  waveform fixtures are deterministic synthetic data.
- Next unfinished work: MA09 voice/video calls UI, then
  MA10–MA11.

## MA09 — B03/B04 Voice and video calls UI

- Status: complete locally, awaiting parent verification/push.
- Commit: this commit (parent fills pushed SHA next checkpoint).
  MA08 recorded above as pushed `3af8c370`.
- Scope: `CallController` state machine (idle/outgoing ringing/
  incoming ringing/connecting/connected/reconnecting/ended/
  failed; declined/busy/timeout/no-answer/cancelled/missed/
  glare/remote-ended), 45s ring timeout, glare handling
  (outgoing wins) + duplicate-invite dedupe, outgoing/incoming
  UI (answer audio / answer video behind explicit camera
  consent checkbox / decline, block + report-prototype entries),
  in-call UI (duration, mute, earpiece/speaker/Bluetooth/wired
  route cycle, hold, keypad + add-participant labelled
  prototypes, leave vs end-for-all), video layout with remote
  placeholder (no fake feed) + local PiP labelled camera off/
  synthetic, camera switch, audio-only fallback on consent
  refusal / camera-permission denial / poor synthetic quality,
  group participant grid (max 8, speaking/mute/organizer),
  mic/camera permission flows, audio-focus abstraction,
  GSM interruption hold/resume states, reconnect backoff
  (5 attempts) + resource-release verification, synthetic-stats
  quality indicator, call history (missed/declined/duration,
  callback, clear), injectable `CallSignallingTransport`
  mirroring network_dart calls ops + `CallMediaTransport`
  boundary (synthetic fake; unavailable transport fails
  honestly — no unreviewed WebRTC plugin). Existing Network
  Lab call signalling screens preserved; Live tab gains MA09
  incoming-video and group-call synthetic demos.
- Changed files: `lib/m04/calls.dart` (new), `lib/main.dart`
  (Live-tab wiring), `test/m04_ma09_calls_test.dart` (new),
  `MA09_INTEGRATION.md` (new), `MUSE2_MARATHON_REPORT.md`.
  `apps/mobile/**` only, no new dependencies, existing tests
  untouched.
- Screenshots: `m04_ma09_incoming.png`, `m04_ma09_incall.png`,
  `m04_ma09_group.png` (360x720, goal files; visually
  inspected — consent gate + disabled answer-video clear,
  group grid/speaking/camera-off labels readable, no overflow;
  one PiP-truncated label shortened).
- Tests executed (actual): `dart format` on touched files;
  `flutter analyze` — **No issues found**; `flutter test` full
  suite — **303 passed / 34 skipped / 0 failed** (281 previous
  + 22 new MA09; +3 screenshot tests skip without goldens).
  New tests cover state transitions/timeout/glare/dedupe/busy,
  consent gate (camera never on without consent), permission
  denial fallbacks, mute/route/hold/interruption, poor-quality
  audio-only fallback, reconnect backoff + resource release,
  group roster cap/speaking/end-for-all, history, widget
  incoming/in-call/group/history 360dp dark + light.
- APK / CI: unchanged; marathon pushes do not trigger the
  path-filtered APK workflows.
- Backend/platform dependency requirements: reviewed WebRTC
  dependency decision, Muse 1 SDP/ICE signalling + group
  roster contract, TURN with short-lived credentials, native
  manifest/foreground-service/audio-focus/PiP shell, media
  encryption decision, physical-device matrix. Detail in
  `MA09_INTEGRATION.md`.
- Known bugs / limitations: signalling only — no audio/video
  media, no fake connected state, camera synthetic state only
  after consent+permission, encryption explicitly not active,
  quality from synthetic stats, add-participant/keypad
  prototypes, history device-local, demos session-local.
  Calling is NOT fully functional until media transport +
  physical-device tests pass.
- Next unfinished work: MA10 APK/CI verification, then MA11.

## MA10 — Alpha 1/2 APK and verification
- Status: complete locally (this commit). MA09 recorded above
  as pushed `6d0c4bc4`.
- Environment actuals: Flutter 3.38.9 / Dart 3.10.8; **no Java,
  Android SDK, Gradle or adb; `apps/mobile/android/` shell
  absent** — local APK build impossible, no APK/digest claimed.
  CI reality unchanged: APK workflows trigger only on
  `codex/alpha1-android-integration`; marathon pushes do not
  trigger them. Proposed trigger change documented in
  `MA10_VERIFICATION.md`, not applied (workflows untouched).
- Changed files: `test/m04_ma10_acceptance_test.dart` (new),
  `MA10_VERIFICATION.md` (new), `PHONE_TESTING.md` (new),
  `MUSE2_MARATHON_REPORT.md`. `apps/mobile/**` only, no new
  dependencies, existing tests untouched, no defects requiring
  code fixes found.
- Verification (actual): `dart format` check 58 files 0 changed;
  `flutter analyze` **No issues found**; `flutter test` full
  suite **320 passed / 34 skipped / 0 failed** (303 + 17 new
  MA10; skips = uncommitted goldens). Flaky re-run of
  connected/storage/calls suites: 51 passed / 5 skipped.
- New tests: five-account acceptance (Rahim/Karim/Fatima/
  Nusrat/Arif direct+group, unread, private receipts, block,
  poll→meetup RSVP, Saved/Moments, voice synthetic, call
  signalling), weak-network (offline queue→reconnect exactly
  once, revocation mid-queue clears, slow sync), performance
  headless (inbox 100 rooms = 14 first-frame builds; thread
  500 = 18 builds; lazy builders verified), responsive/
  keyboard sweep 320/360/412dp × 1.0/1.3/2.0 + 300dp inset,
  ≥48dp primary targets.
- APK / CI: blocked as above; reproducible build steps +
  proposed workflow diff + Alpha gate checklist with owners in
  `MA10_VERIFICATION.md`; physical-phone checklist +
  bug template in `PHONE_TESTING.md`.
- Known bugs / limitations: consolidated MA01–MA09 list in
  `MA10_VERIFICATION.md` (identity, encryption CP02, synthetic
  media/signalling, no push, backend ops, session-local demo
  state). Device FPS/startup/memory unmeasured — phone pass
  required.
- Next unfinished work: MA11 Phase-3 prototypes, then final
  marathon summary.

## MA11 — Phase 3 unique feature prototypes

- Status: complete locally (this commit, parent pushes final).
  MA10 recorded above as pushed `160477b7`.
- Roadmap source: `ADDA_DEVELOPMENT_PLAN.md` Phase 3 table
  (one-line experience + gates CP07–17/G01–G02/X03). Detailed
  requirements are not in the plan; prototypes are conservative
  local/synthetic interpretations, documented in
  `MA11_INTEGRATION.md`.
- Scope: `Phase3Flags` — all ten flags default OFF; hub entry only
  in dev/preview builds (`ADDA_PHASE3_PREVIEW` dart-define); every
  screen labelled Prototype + backend status. Double Lock (second
  PIN, mutual opt-in, lockout, biometric step never faked, "not
  encryption"), Parallel Chat (lanes, per-lane unread, merge-back),
  Ghost Messages (TTL, countdown, tombstone, screenshot limits
  copy), Friendship Vault (both-consent removal), Friendship
  Memory Engine (opt-in, on-this-day/milestones, rule-based, no AI
  claim), Sound Tables (host queue, no real audio), Parallel
  Watching (host sync state, no real video), Live Translation
  (Bangla↔English dictionary, original always visible, inaccuracy
  label), Bluff Meter (vote/reveal/score, entertainment only),
  Fair Meet (spread-penalised fairness ranking + explanation,
  prefill into MA06 meetup creation).
- Changed files: `lib/m04/phase3.dart` (new), `lib/main.dart`
  (flag-gated hub entry), `lib/m04/spaces.dart` (meetup prefill
  params), `test/m04_ma11_phase3_test.dart` (new),
  `MA11_INTEGRATION.md` (new), `MUSE2_MARATHON_REPORT.md`.
  `apps/mobile/**` only, no new dependencies, existing tests
  untouched.
- Screenshots: `m04_ma11_hub.png`, `m04_ma11_fairmeet.png`,
  `m04_ma11_translation.png` (360x720, goal files; visually
  inspected — prototype/backend labels clear, Fair Meet cards
  readable after layout fix; Bangla tofu is the headless harness
  font gap).
- Tests executed (actual): `dart format` on touched files;
  `flutter analyze` — **No issues found**; `flutter test` full
  suite — **335 passed / 37 skipped / 0 failed** (320 previous
  + 15 new MA11; +3 screenshot tests skip without goldens).
- APK / CI: unchanged from MA10 (no local Java/Android SDK/Gradle,
  `android/` shell absent, marathon pushes do not trigger the
  path-filtered APK workflows).
- Known bugs / limitations: prototypes are local/synthetic only,
  session-local state, no backend; promotion requires the
  per-feature backend/consent/rollback work in
  `MA11_INTEGRATION.md`.

## Final marathon summary (MA01–MA11 complete)

Branch `muse/adda-android-marathon`, `apps/mobile/**` only,
synthetic/fictional data throughout, preview/USB/Network Lab
preserved as distinguished modes. Final verification: format
clean, `flutter analyze` **No issues found**, `flutter test`
**335 passed / 37 skipped / 0 failed** (skips = uncommitted
golden screenshots).

| Checkpoint | Pushed SHA | Tests after |
|---|---|---|
| M04 CP1 connected inbox | `28b94972` | 87 / 12 |
| M04 CP2 messaging screen | `4090c601` | 103 / 12 |
| MA01b verified retry + multi-room | `56c1ddfa` | 122 / 12 |
| MA01c complete M04 | `f39c251c` | 131 / 12 |
| MA02 premium UI / Adda branding | `aa0af833` | 162 / 16 |
| MA03 account & device | `682673a7` | 186 / 19 |
| MA04 offline storage / outbox | `5861d7af` | 196 / 21 |
| MA05 attachments & notifications | `ba84b353` | 216 / 23 |
| MA06 Spaces / meetups | `3a1853ff` | 236 / 26 |
| MA07 advanced chat / privacy | `02fe8699` | 258 / 29 |
| MA08 voice messages | `3af8c370` | 281 / 31 |
| MA09 voice/video calls UI | `6d0c4bc4` | 303 / 34 |
| MA10 Alpha verification | `160477b7` | 320 / 34 |
| MA11 Phase-3 prototypes | this commit (pending push) | 335 / 37 |

### Consolidated dependencies (owners)

- **Muse 1 (backend):** typed `inbox`/`syncAll` + room/member
  aliases, delivered-receipt signal, membership/friends shape
  confirmation, session/device list+revoke ops, public device-
  approval transport + candidate-SPKI conveyance, reviewed MLS
  encryption library (CP02) behind `EnvelopeCodec`, authorized
  resumable encrypted media + attachment events in `sync_all`,
  FCM content-free wakeups + token lifecycle, space/meetup/RSVP
  ops with rev conflicts, chat-control rev contract, saved/star
  ops, SDP/ICE signalling + TURN short-lived credentials,
  Phase-3 backends per `MA11_INTEGRATION.md`.
- **Shell/native owner:** Android shell (`android/` absent in this
  snapshot) — manifest/App Links/assetlinks, Keystore device
  proof + secure-keys channels, Photo Picker/SAF + EXIF strip,
  notification channels, exact-alarm + BOOT_COMPLETED, calendar
  intent, recorder/player + mic/camera permissions, audio
  focus/routing/PiP/foreground service, reviewed WebRTC
  dependency decision.
- **Owner (rokib):** final brand/accent selection (Mint orbit vs
  Lilac dusk), verified identity provider, content licensing for
  Sound Tables/Parallel Watching, fairness/privacy policy calls,
  physical-phone acceptance (`PHONE_TESTING.md`).
- **ChatGPT (integration/review):** merge marathon branch into
  integration, enable APK CI for the branch (proposed trigger
  diff in `MA10_VERIFICATION.md`), emulator + five-account
  acceptance on real backend, review honesty labels before any
  Alpha claim.

### Alpha gates still open

Real sign-in/verified identity, CP02 reviewed encryption, real
media transport (attachments/voice/calls), push delivery, APK
build + digest, two-physical-phone + five-account verification.
Until those pass, builds remain for fictional/synthetic data only.
No fake privacy, encryption, calling, upload, translation, or
background-delivery claim exists in the release path; unfinished
capabilities are feature-flagged or labelled prototype/synthetic
at every surface.

### Known limitations

Session-local demo state in several preview surfaces; connected
multi-room UI lives in Network Lab pending typed client + account
session unification; events capped 200/room locally; no bundled
Bangla font (system fallback); device FPS/startup/memory
unmeasured; screenshots are headless goldens (Bangla/emoji tofu
is a harness font gap, not app rendering).
