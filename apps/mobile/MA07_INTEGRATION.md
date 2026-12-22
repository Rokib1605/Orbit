# MA07 integration notes — advanced chat (B01/B07)

Android side: `lib/m04/advanced_chat.dart`, wired from Profile
("Privacy & chat") and the Moments tab ("Saved & Moments").
Existing B01 presence/typing (`lib/network_ui.dart`), B07 chat
prefs sync, scheduled messages (Experimental) and swipe-to-reply
are preserved; MA07 adds the privacy/prefs/saved/sync layer.

## Privacy contracts Android enforces now

- Presence opt-in, off by default. Hidden presence renders
  nothing on any surface (inbox, thread, profile, Spaces);
  `presenceLabel` fails closed for hidden, expired, blocked and
  audience-restricted (everyone/contacts/nobody) cases.
- Typing can be disabled ("don't send typing"); disabling
  mid-typing clears immediately. Sending is throttled (3s),
  server TTL assumed 6s, labels handle 1/2/N typists.
- Read receipts: private read progress always clears own unread
  on all devices and is never shown to others. Public receipts
  publish only progress made while receipts were on; re-enabling
  (globally or per-chat) jumps the public baseline to the
  current private point so past reads are never published
  retroactively. Per-chat override supported in the model.

## Backend ops needed (Muse 1)

1. Presence: last-seen audience enforcement server-side
   (everyone/contacts/nobody), block/removal interplay, presence
   expiry timestamps in room state.
2. Typing: per-device typing with the privacy flag honoured
   server-side (a client that disables typing must not leak via
   another device).
3. Chat controls: pin/archive/mute/read/presence prefs with
   `rev` + `updatedAt` + `deviceId` per room. Android conflict
   rule: higher rev wins; equal rev is last-write-wins by
   updatedAt, tie-broken by deviceId; private read progress is
   monotonic and never moves backwards on merge. Server should
   adopt or explicitly supersede this rule.
4. Saved messages: save/unsave/star/unstar ops + list sync;
   Android queues ops offline and flushes in order
   (`SavedTransport` boundary, currently a labelled fake).
5. Moments share/export: no backend yet; Android labels it
   prototype and shares nothing.
6. Notification levels (all/mentions-only/none) + mention
   detection need server-side mirroring for push decisions;
   Android decides locally for in-app presentation. Mentions
   never break through mute or level=none; archived chats
   notify only on mention.

## Limitations

- Preview privacy settings are session-local; enforcement in
  connected mode needs the ops above.
- Pin limit (5) and ordering are local policy until the server
  defines its own.
- Swipe-archive row is the accessible pattern (long-press menu +
  semantics actions + undo + gestures toggle); inbox rows keep
  the existing swipe pin/mute from M03.
- Scheduled messages remain Experimental with pending list,
  cancel and reschedule (existing B06 screen, unchanged).
