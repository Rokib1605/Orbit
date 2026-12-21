# B01–B06 Android UI wiring report

Scope: `apps/mobile` only. No `packages/`, `services/` or `docs/`
changes. Synthetic data only; no real credentials; no encryption
claims (scheduled envelopes are base64 encoding, not encryption).

## Architecture

`lib/network_ui.dart` — `NetworkUiController` (ChangeNotifier)
wrapping an optional typed `NetworkClient`:

- **Server mode** (client attached): every action goes through the
  typed methods in `packages/network_dart/lib/client.dart`
  (`setPresence`, `setTyping`, `clearTyping`, `roomState`,
  `schedule`, `reschedule`, `cancelScheduled`, `scheduled`,
  `setChatPref`, `chatPrefs`, `callInvite`, `callAccept`,
  `callDecline`, `callHangup`, `callState`, `setAvailability`,
  `friendsAvailability`). Generic `client.call` is used only for
  Network Lab `scope`/`rooms` discovery and `availability_clear`
  (no typed clear method exists).
- **Local preview** (client == null): the main app has no network
  session, so state is in-memory and labelled "local preview"
  wherever shown. Online/typing state is never invented locally.
- `OrbitStore.networkUi` owns the main app's local controller;
  Network Lab owns its own controller bound to `LabChat.client`.
- Server feature flags (`ADDA_FLAGS`) may disable ops, returning
  `NetworkFailure('unavailable')`. The controller records an honest
  message in `error`, shown via `NetworkErrorBanner`; the UI never
  crashes and composer text is never cleared on failure.

`lib/call_screen.dart` — outgoing/incoming call screens.

## Per-feature wiring

### B01 Presence / typing
- Thread header: online dot on the peer avatar only when the peer
  id is in `room_state.online`; subtitle shows typing label, else
  "Online", else the previous local/USB text. Typing indicator row
  above the composer ("Nila is typing…", self excluded).
- Composer `onChanged` → throttled `typing_set` (~3s, server TTL
  6s); `typing_clear` on empty, successful send and dispose.
- Presence hidden by default: no `presence_set` until the user
  opts in via "Show my online status" (thread menu / lab switch).
  While visible, heartbeat every 20s (server TTL 45s); turning off
  sends `presence_set(visible: false)`.
- `room_state` polled every 3s only with a real client (lab).
  Lab discovers room/account/peer via `scope`/`rooms` after sync.

### B06 Scheduled messages (Experimental)
- Long-press send → picker (In 1 hour / Tomorrow 9:00 AM / date &
  time pickers; future only). Long-press uses manual pointer
  timing in `OrbitComposer` because the send button's tooltip owns
  the long-press recognizer; tap behaviour and the `Send` tooltip
  are unchanged. Picker and list are labelled Experimental and
  state "base64 encoding, not encryption".
- `schedule()` with a uuid `clientId` and base64Url envelope
  (padding stripped, matching LabChat). Composer clears only on
  success.
- Pending list (thread menu / Magic / lab button): room, time,
  status, cancel + reschedule. Server jobs show no text (the
  server does not return the envelope) and say so; local-preview
  jobs show their text and are labelled local.
- Network Lab: long-press "Send sample" schedules the sample text.

### B07 Inbox pin / archive / mute
- `OrbitStore`: archived flag + `muteUntil` expiry persisted in
  meta (backward compatible; legacy indefinite `mute:` flag still
  works, `mute()` toggle semantics preserved).
- Inbox excludes archived by default; new "Archived" filter chip.
  Long-press menu: pin/unpin, archive/unarchive, mute durations
  (1h / 8h / 1 week / unmute with expiry shown). Swipe-mute = 1h.
  Muted indicator is expiry-aware; pinned section preserved.
- With a real client, `syncChatPref` uses `chat_pref_set` with
  `expectedVersion`; on version conflict it reloads
  `chat_pref_list` and shows an honest message instead of
  overwriting. Network Lab exposes pin/archive/mute for its room.
  Main-app pin/archive/mute is local and labelled local preview.

### B03/B04 Call screens (signalling only)
- Outgoing from direct-thread voice/video buttons and Network Lab;
  `callInvite` + `callState` polling (~2s), hangup to cancel/end.
- Video requires explicit consent: dialog default **No** before an
  outgoing invite; camera-consent checkbox required before Accept
  is enabled on incoming video calls. Camera is always off.
- Persistent label: "Signalling only — no audio/video media in
  this build. Camera is off." Ended/declined/busy/timeout/
  unavailable states are shown honestly.
- **Limitation:** the typed client has no incoming-call list op,
  so real incoming calls cannot be discovered yet.
  `IncomingCallScreen` accepts a real `callId` + client for a
  future push integration; until then the Live tab has a clearly
  labelled "Incoming call (synthetic demo)" entry.

### B05 Availability
- Profile tile + picker (available/busy/quiet/away, expiry
  30m/1h/4h/24h within the 5..1440 minute TTL), current status +
  expiry display, Clear action. Network Lab access too.
- Server mode uses `setAvailability`; clear uses the generic
  `availability_clear` op (documented above) and keeps the status
  with an honest error if the server rejects it. Local mode is
  labelled local preview. No pressure/response-time claims.

## Network Lab preservation
`Test session required`, `Send sample`, `Mark read`, `Seen`,
refresh and revocation behaviour are unchanged; existing
`network_lab_test.dart` passes unmodified. Presence/prefs/call/
availability additions are additive and failure-isolated (a
flagged-off op shows a banner, the lab keeps working).

## Tests
- `test/network_ui_test.dart`: recording fake `Transport` verifying
  op payloads — presence opt-in/heartbeat/hidden default, typing
  throttle/clear, room_state → dot/typing, schedule/reschedule/
  cancel/list + envelope is base64 of the text, chat_pref_set
  payloads incl. `muteUntil`/archive/pin/`expectedVersion` and
  conflict reload, call invite/accept consent gating/decline/
  hangup, availability_set payload + clear, `unavailable` flag
  errors surfacing without crash, store archive/mute-expiry/
  persistence, widget flows at 360x720, and large-text (1.6x)
  survival for the new screens.
- No existing tests were modified. One behaviour note: swipe-mute
  now mutes for 1 hour instead of indefinitely (menu still offers
  durations; legacy indefinite mutes still display and unmute).
- Final: `flutter analyze` clean; `flutter test` **79 pass /
  18 skipped** (golden screenshots absent in text-only checkout).
  Baseline was analyze clean, 52 pass / 9 skipped as reported
  (12 skipped observed locally at checkpoint 1).

## Screenshots
`test/b01_b06_screenshot_test.dart` (720x1440@2x, real fonts,
skip-if-absent like `screenshot_test.dart`) generates:
thread typing+online, scheduled pending list, inbox
archived/pinned/muted, incoming call, outgoing call, availability
picker. PNG goldens are not committed (text-only convention);
generated copies were visually inspected (no overflow/clipping;
incoming Accept correctly disabled until consent; Archived chip
scrolled into view) and delivered outside the repo. To regenerate,
create the six placeholder PNGs under `test/goldens/b01_b06/` then
run `flutter test --update-goldens test/b01_b06_screenshot_test.dart`
(the skip-if-absent guard otherwise skips generation).

## Known limitations
- Main app has no network session: presence/scheduled/call/
  availability there are local-preview only, labelled as such.
  Real wiring activates wherever a `NetworkClient` is attached
  (Network Lab today).
- Incoming-call discovery needs a server op or push payload
  carrying the call id (see B03/B04 above).
- Scheduled message text is not returned by the server; the
  pending list cannot preview server jobs.
- `availability_clear` is a generic op call; if the server does
  not implement it, Clear reports the error and keeps the status.
- Chat-prefs sync is wired in the controller + lab; the main
  inbox will use it once the main app has a network session.
