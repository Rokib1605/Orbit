# M04 Connected Messaging — Report

Branch: `muse/adda-android-marathon` (continuation of
`muse/android-m04-connected`). Baseline: reviewed integration
`codex/alpha1-android-integration` @ `6b6f6b32` (CP03 multi-room
API + signed device approval contracts; Android app code unchanged
from `ff8e9d42`). Ownership: `apps/mobile/**` only.
Fictional/synthetic data only; base64 is not encryption; no fake
live/security/receipt/media claims. Preview, USB rehearsal and
Network Lab remain clearly distinguished modes.

## Checkpoints

| Checkpoint | Commit | Scope |
|---|---|---|
| CP1 connected inbox | `28b94972` | Multi direct/group inbox, unread badges, previews/relative timestamps, pin/mute/archive, conversation+message search, loading/empty/offline/retry, scroll/selection preservation |
| CP2 messaging screen | `4090c601` | Composer (Bangla/English/emoji), reply/edit/delete, hearts, honest receipts, typing/presence, swipe-to-reply, selection/copy, jump-to-latest, date separators, long messages, failed-retry |
| MA01b verified retry + multi-room | `56c1ddfa` | Verified retry (real round-trip required for "live"), CP03 `inbox` pagination + `sync_all` controller, private-unread vs public-receipt split, revocation clearing, account isolation, reconnect |
| MA01c complete M04 | this commit | Connected conversation in Network Lab, group membership, friends/blocking, history pagination, draft restoration, multi-device behaviour, reports |

## MA01c implementation

- **Connected conversation** (`lib/m04/connected_conversation.dart`,
  controller ops in `lib/m04/connected.dart`): opening a room from
  `ConnectedInboxPanel` shows messages projected from `sync_all`
  events; composer sends via existing `send` op with a stable
  client message ID; receive via sync; reply/edit/delete/heart via
  existing ops (network_dart contract); long-press menu; read
  marking via `read` op clearing private unread (server enforces
  receipt privacy; locally never counted as a public receipt);
  duplicate prevention by id/seq/clientId on echo and retry;
  failed send stays as a retryable bubble reusing its clientId.
- **Group membership**: member list with owner badge, add_member,
  remove, transfer_owner, leave (remove self); owner-only actions
  gated in UI with an explanatory note for non-owners; failures
  surface the error code and leave state unchanged. Labelled
  local-preview equivalent with fictional members.
- **Friends/blocking**: `friends`/`invite`/`accept`/`block`/
  `unblock` via injectable RPC; blocked direct rooms excluded
  from the inbox immediately and on refresh, shared groups stay;
  unblock allows a new invite and does not restore the old chat.
  Labelled local-preview equivalent with fictional friends.
- **Pagination**: inbox pagination (MA01b, "More rooms" in panel)
  plus message-history pagination — latest-20 window,
  "Load older messages" widens the window and fetches older
  slices with the existing `sync` op, de-duplicated, scroll
  offset retained in the reverse list.
- **Draft restoration**: per-account/room drafts in an in-memory
  vault shared across controller instances within the session;
  restored on thread re-entry and controller recreation; cleared
  on revocation. Durable storage is MA04 (encryption-gated); no
  real messages are stored in plaintext.
- **Multi-device behaviour** (fake-transport tested): chat prefs
  (pin/mute/archive) set on another device sync via
  `chat_pref_list`; a message sent from another device appears
  exactly once; private read progress clears unread via inbox
  refresh without any public receipt appearing.
- **Feature entry points**: scheduled (Experimental), saved &
  Moments, availability/quiet hours, voice-note prototype,
  attachment prototype and call signalling are reachable from the
  connected conversation overflow, each labelled prototype; no
  upload/call/encryption/background delivery is simulated.

## Verification (actual)

- `dart format` on touched files: clean.
- `flutter analyze`: **No issues found**.
- `flutter test` full suite: **131 passed / 12 skipped / 0 failed**
  (122 previous + 9 new MA01c tests in `test/m04_ma01c_test.dart`:
  connected send/receive/reply/edit/delete/heart/read, failed
  retry + echo dedupe, membership ops + gating, friends/block
  inbox exclusion, history pagination, draft restoration +
  isolation, multi-device prefs/remote-send/private-read, widget
  conversation+members+friends at 360dp, labelled preview).
  Skips are absent golden PNGs.
- Screenshots (360×720 @2x, visually inspected, no overflow):
  `m04_ma01c_conversation.png`, `m04_ma01c_members.png`,
  `m04_ma01c_friends.png` (goal files). Heart/Bangla glyph tofu in
  headless renders is the known harness font gap, not a code issue.
- APK/CI: marathon-branch pushes do not trigger the existing
  path-filtered workflows (see marathon report); no workflow files
  modified (ownership).

## Limitations

- Connected multi-room UI lives in Network Lab mode; unifying the
  main connected (USB) inbox on `MultiRoomController` needs the
  typed client + account session in the main app (MA03).
- Drafts/pending/cursors in-memory only until MA04 encrypted
  storage review.
- Preview envelopes are synthetic decode only; production
  previews must come from verified decrypted events.
- Membership/friends payload shapes follow the network_dart
  contract tests; exact `add_member`/`remove`/`transfer_owner`
  result shapes need Muse 1 confirmation (see M04_INTEGRATION.md).
