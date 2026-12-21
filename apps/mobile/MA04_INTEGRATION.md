# MA04 integration notes — offline / local storage (A04/A05)

Android side is complete for synthetic data. The items below are
the exact dependencies for Muse 1 (backend/encryption), ChatGPT
(integration/release) and the Android shell owner. Until they
land, **no real protected messages may be stored on device** and
no UI copy may claim encryption.

## What Android implemented

- `lib/m04/storage.dart`: `StorageBackend` (in-memory for
  tests/preview; `SharedPreferencesStorageBackend` over the
  existing `shared_preferences` dependency — Android app-private
  storage, removed on uninstall), versioned per-account
  `AccountLocalStore` (schema v2, v1→v2 migration, corruption
  quarantine + labelled recovery), `OutboxEntry` (stable
  clientId, attempts, exponential backoff 2–60s, max 5 attempts
  then failed/manual-retry), `EnvelopeCodec` boundary with
  `SyntheticEnvelopeCodec` (base64url, `isEncrypted=false`,
  labelled "not encryption"), `SecureKeyStore` boundary with
  labelled fake + platform-channel provider that fails honestly.
- `MultiRoomController` integration: durable inbox summaries,
  per-room sync cursors, private read progress, drafts, events
  (capped 200/room) and outbox persisted per account;
  `restoreLocal()` after restart/account discovery (restored
  data labelled stale, state offline until verified-live sync);
  `flushOutbox()` per-room ordered, ack/echo dedupe by
  clientId; `reconnect()` resumes cursors then flushes only
  after a successful sync round-trip; revocation stops the
  outbox and wipes the account namespace; `logoutLocal()` /
  `clearLocalData()` wipe one account only.
- UI: offline banner with last-synced time + stale/corruption
  labelling, queued/failed outbox indicators in the connected
  panel, Storage & offline settings (usage, encoding/key-store
  honesty labels, clear-local-data with confirm).
- `SessionController.onWipeLocalData` hook for logout/revocation
  durable wipe.

## For Muse 1 — reviewed encryption (CP02/A05)

1. Select/integrate the reviewed interoperable MLS library;
   provide an `EnvelopeCodec` implementation whose
   `isEncrypted` is true only after external review and
   cross-platform test vectors pass. Android will not invent
   crypto or flip the flag itself.
2. Define how stored events/drafts/outbox envelopes are
   re-encrypted at rest (wrapped data keys), roster/epoch
   binding, rekey on member removal, and what happens to
   queued envelopes across an epoch change.
3. Confirm server dedupe semantics for retried `send` with the
   same clientId across devices (Android assumes idempotent).
4. Typed `network_dart` `inbox`/`syncAll` (still outstanding
   from MA01b) so persistence hooks bind to typed results.

## For the Android shell owner — native storage/keys

1. Implement the `adda/secure_keys` method channel
   (`createKey`/`hasKey`/`deleteKey`, alias argument) backed by
   Android Keystore: AES-256-GCM data-key wrapping or P-256 as
   the encryption design requires, StrongBox when available
   (report actual security level — do not claim hardware-backed
   when it is not), `setInvalidatedByBiometricEnrollment`
   policy decided with ChatGPT, and `key_invalidated`
   PlatformException on `KeyPermanentlyInvalidatedException`
   (Android Dart side already maps it to
   `SecureKeyInvalidated` → wipe + re-enroll, never plaintext
   fallback).
2. Decide the durable store upgrade path: current
   SharedPreferences backend is fine for synthetic data; for
   real data move behind the same `StorageBackend` interface
   to app-private files/SQLite with `android:allowBackup=false`
   (or explicit backup rules excluding account namespaces) and
   no external-storage copies.
3. Physical-device tests: restart restore, airplane-mode
   queue → reconnect flush, logout wipe verification (namespace
   gone from app-private storage), key invalidation after
   lock-screen change.

## Honesty boundaries kept

- Ordinary storage is never called encrypted; synthetic codec
  labelled "not encryption" in code and UI.
- Fake key store labelled "not secure storage";
  platform-channel provider throws until native side exists.
- Restored offline data labelled stale with last-synced time;
  corruption quarantined and labelled, never silently dropped.
- Revocation/logout wipe is per-account and verified by tests;
  other accounts' namespaces are untouched.
