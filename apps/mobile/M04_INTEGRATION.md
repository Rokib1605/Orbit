# M04 Integration Guide for ChatGPT / Muse 1

## Architecture (apps/mobile only)

- `lib/m04/connected.dart` — `MultiRoomController` (ChangeNotifier)
  over an injectable `ConnectedRpc` (adapter over the existing
  `NetworkClient.call`). Per-account isolated state: rooms,
  cursors, events, pending sends, private read progress, public
  receipts, friends/blocked, history windows. `DraftVault`:
  in-memory per-account/room drafts shared across controller
  instances in-session, cleared on revocation.
- `lib/m04/connected_panel.dart` — Network Lab connected inbox
  panel (verified Retry; room tap opens the conversation;
  Friends entry; inbox "More rooms" pagination).
- `lib/m04/connected_conversation.dart` —
  `ConnectedConversationScreen`, `GroupMembersScreen`,
  `ConnectedFriendsScreen`, plus `previewConnectedController()`
  labelled fictional preview equivalents.
- `lib/m04/inbox.dart`, `inbox_state.dart`, `thread_extras.dart` —
  CP1/CP2/MA01b inbox states, verified retry, receipt split.
- Modes stay distinct: local preview (sample data), USB rehearsal
  (paired snapshot), Network Lab (synthetic RPC). No mode claims
  another mode's guarantees.

## RPC ops used (existing contract, no new ops invented)

- CP03: `inbox` (limit/cursor), `sync_all` (cursors/limit/waitMs,
  batching ≤20 rooms, rooms×limit ≤200).
- Messaging: `send`/`edit`/`delete`/`heart`
  ({room, rev, clientId, envelope?, target?, reply?, active?} →
  {event, duplicate}), `read` ({room, rev, through}), `sync`
  ({room, after, limit}) for older-history slices.
- Membership: `add_member`/`remove`/`transfer_owner`
  ({room, rev, member}).
- Friends: `friends`, `invite` (→{code}), `accept` ({code} →
  {friends:[ids]}), `block`/`unblock` ({id}).
- Multi-device prefs: `chat_pref_list`.
- Presence/typing, scheduled, saved, calls, availability,
  attachments remain on the existing `NetworkUiController` /
  typed client surfaces from B01–B07.

## Behaviour contracts honoured

- "Live" only after a real RPC round-trip (verified retry).
- Private unread progress ≠ public read receipts; "Read by N"
  only from server-published, privacy-enforced receipts.
- Blocked direct rooms excluded from inbox; shared groups stay.
- Edit supplies preview, deleted never previews; wrong-room
  events dropped; duplicates suppressed by id/seq/clientId;
  seq gaps held, cursors never jump a gap.
- Session failure (401-class) revokes: sensitive in-memory state
  and drafts cleared, foreground sync stopped.
- Envelopes opaque synthetic; base64 is not encryption.

## API needs (Muse 1 / ChatGPT)

1. Typed `network_dart` methods `inbox(limit, cursor)` and
   `syncAll(cursors, limit, waitMs)` with `sync`-grade validation
   (Android currently uses generic `NetworkClient.call`).
2. Typed connection-state stream (replace USB status strings).
3. Room display names/aliases + member aliases in `inbox`
   summaries (panel/conversation currently show Direct/Group and
   raw member IDs where no alias is known).
4. Delivered signal distinct from sent/read, if product wants a
   delivered tick (currently only Sent / Read by N, honestly).
5. Confirm exact result shapes for `add_member`, `remove`,
   `transfer_owner`, `friends` (ids vs {id, alias} objects) and
   owner-leave semantics; Android parses defensively today.
6. Edit/delete in the alpha/phone (USB) contract, or confirm
   they stay Network-Lab-only; USB thread currently labels
   receipt derivation honestly as Sent.
7. USB snapshot: expose PUBLIC receipts separately from private
   read progress.
8. History pagination: a `before`-cursor history op would avoid
   forward-from-floor slices for very long rooms.

## Tests

`flutter analyze` clean; `flutter test` **131 passed / 12
skipped** (golden PNGs absent). New: `test/m04_ma01c_test.dart`
(9 tests, scripted fake RPC). Screenshots in goal files:
`m04_ma01c_conversation.png`, `m04_ma01c_members.png`,
`m04_ma01c_friends.png`.

## Integration steps

1. Cherry-pick/merge `muse/adda-android-marathon` checkpoints in
   order (CP1 `28b94972`, CP2 `4090c601`, MA01b `56c1ddfa`,
   MA01c this commit) onto the integration branch.
2. Replace the generic-call adapter with typed client methods
   when Muse 1 lands them; keep `ConnectedRpc` injection for
   tests.
3. Run format/analyze/test; regenerate goldens locally if wanted
   (`--update-goldens`); APK CI triggers on the codex branch.
