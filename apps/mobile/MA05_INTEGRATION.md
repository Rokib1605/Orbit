# MA05 Integration — Attachments & Notifications (A07)

Status: Android UI/state complete with **synthetic transfers only**.
Nothing is uploaded, downloaded or delivered in this build; the UI
labels this everywhere ("Synthetic transfer — not uploaded",
"Synthetic download — no file fetched", "Background delivery is
not active in this build"). Real media/push requires the native
and backend work below. No `android/` folder exists in this
snapshot, so native pieces are specified, not implemented.

## Attachment model (already in `lib/m04/attachments.dart`)

- `AttachmentManifest`: kind (photo/video/file), name, mime,
  size, dimensions/duration, optional sha256 checksum,
  encryption-state label. Validation: size limits (photo 25 MB,
  video 200 MB, file 100 MB), mime allow-lists per kind, plain
  file names only (no paths/traversal), checksum format.
- `AttachmentQueue`: stable `clientId` dedupe, per-room ordering
  (head blocks room), queued/active/paused/failed/cancelled/
  completed, retry reusing clientId, restart persistence of the
  synthetic manifest (active restores as queued — interruption
  never fakes success), per-account namespace, wipe on
  logout/revocation including temp files.
- Existing backend contract (network_dart, metadata only):
  `attachment_reserve(room, blobRef, sizeBytes, kind)`,
  `attachment_complete(id)`, `attachment_list(room)`.

## Native spec — picker (`adda/attachment_picker`)

- Use Android Photo Picker (`PickVisualMedia`) for photo/video
  and Storage Access Framework (`OpenDocument`) for files. No
  broad storage/media permission; per-file grants only.
- Method `pick {kind}` → `{manifest: {...}, localRef: <content
  URI>}` or null (cancelled). Errors: `permission_denied`
  (details `permanent` when permanently denied).
- Copy the picked stream into app-private storage before upload;
  strip EXIF/location metadata from photos before any upload.
- Generate thumbnails natively or via a reviewed plugin; the
  current UI shows icon placeholders only.

## Native spec — temp files (`adda/temp_files`)

- Downloads land in app-private cache (`cacheDir/adda-media/`),
  never shared storage. `create/delete/deleteAll` by opaque ref.
- Open/share only via `FileProvider` after explicit user action;
  currently gated in UI until real transfer lands.
- Cleanup triggers: cancel, logout, revocation, cache pressure.

## Backend requirements (Muse 1)

1. Authorized blob storage with resumable, chunked upload/
   download, expiry and per-account quotas (development plan
   A07/CP04); reserve/complete must bind blob to room membership
   and reject stale roster.
2. Encrypted media: per-attachment keys wrapped by the reviewed
   MLS/encryption library (CP02) before any real file moves;
   manifest `encryptionState` becomes `reviewedEncrypted` only
   then. Checksum verified after download before opening.
3. Attachment events in `sync_all` (manifest + blobRef) so
   incoming cards render without a separate list call.
4. Rate limits + abuse controls for reserve/complete.

## Native spec — notifications (`adda/notifications`)

- `permissionStatus` / `requestPermission` → `unknown|granted|
  denied|permanentlyDenied` (POST_NOTIFICATIONS, Android 13+;
  rationale before first request, settings deep-link when
  permanently denied). `openSettings` opens app notification
  settings.
- Notification channels: messages (default), calls (later,
  MA09). Content-free default body "New message in Adda";
  sender/text only when the user opts into preview (off by
  default, lock-screen warning shown).
- Per-chat mute + archived rooms never notify or count toward
  the badge; grouping per room with summary counts.
- Tap payload is exactly `{type: message, room: <id>}` — no
  message text, tokens or envelopes (parser rejects sensitive
  keys). Route to the conversation; unknown room → inbox.

## Native spec — push token (`adda/push_token`)

- Provider (FCM) registration behind `register/rotate/
  unregister(accountId)`; token stored server-side per
  account+device, rotated on provider refresh, unregistered on
  logout/revocation.
- Server sends content-free wakeups only (no message content in
  push payload); client syncs via `sync_all` on wake.
- Background delivery, Doze/app-standby behaviour and OEM
  battery-killer handling must be verified on physical devices
  before any delivery claim.

## Verification still needed

- Physical-device: picker grants/denial, large-file interruption
  and resume, temp cleanup on logout, notification permission
  flows (first ask / deny / permanent), tap routing from killed
  state, badge counts, push wakeup latency.
