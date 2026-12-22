# Adda MLS coordination + secure local-storage contract (MB01)

Status: **coordination boundary implemented and tested; real messaging
remains disabled.** No cryptography is implemented server-side. Key
packages and commits are opaque client-produced blobs. Selecting and
integrating an independently reviewed MLS library (RFC 9420) for
Android + web, with licensing/interoperability evidence, is still an
open CP02 gate; see the evaluation section in
`MUSE1_MARATHON_REPORT.md`.

## Server coordination (migration 018, `services/network/mls.mjs`)

RPC ops exist behind feature flag `a05`, **default off**
(`ADDA_FLAGS=a05:on` enables for synthetic testing only):

- `mls_key_package_register {package, ttlMinutes}` — binds an opaque
  key package to the authenticated device; duplicates rejected;
  TTL 5 min–30 days.
- `mls_key_package_claim {deviceId}` — consumes one unexpired package
  exactly once for a live device on the same account or in a shared active room.
- `mls_group_create {room}` — epoch 0, creator device sole roster member.
- `mls_commit {room, commitId, epoch, commit, add?, remove?}` — epoch
  must equal current epoch (stale/future rejected `cursor_ahead`);
  sender device must be on the roster; commit id replay and concurrent
  commits for the same epoch conflict (`id_conflict`), never fork.
  Added devices must be active and belong to active room members.
  A removal commit settles pending rekeys for removed devices. Groups stay suspended until all pending rekeys are settled.
- `mls_state {room}` — epoch, roster hash (deterministic hash of sorted
  active device ids), suspension, members, pending rekey count.

- `mls_welcome_queue` lets the committing device queue an opaque welcome for the device admitted in the current epoch.
- `mls_welcome_claim` returns an unexpired welcome once while the same admission and room membership remain active.

Device revocation (`device_revoke`) queues `device_revoked` rekeys and
suspends every affected group in the same transaction as revocation. The future
encrypted send path must call `assertSendAllowed(room, epoch)` and fail
closed while suspended or on epoch mismatch.

Not yet done / externally blocked: reviewed MLS library selection and
integration, client welcome processing, external-commit policy, credential
authentication binding (device key thumbprints exist in
`orbit_device_keys`), cross-platform test vectors, external review.
None of this is evidence of production encryption.

## Secure local-storage contract for Muse 2 (Android)

- MLS private keys, epoch secrets and ratchet state live only in
  platform-backed storage: Android Keystore-wrapped keys (StrongBox
  where available) encrypting an app-private database; never in
  SharedPreferences plaintext, logs, backups, or exported files.
- No export of plaintext history or private keys. Cloud backup of the
  encrypted store is off until a reviewed recovery design exists.
- On device revocation/removal: wipe group secrets for affected rooms,
  keep only tombstone metadata needed to show "removed" state.
- Drafts and decrypted message cache use the same encrypted store;
  lock timeout re-locks keys in memory.
- Key-package private halves never leave the device; only public
  packages are registered via `mls_key_package_register`.
- Biometric/PIN app lock (Double Lock) is a UI gate only and must not
  be represented as encryption.

## Library evaluation (MB01, 2026-12-22)

Recommendation: **OpenMLS primary candidate, mls-rs fallback, MLS++
interop reference only.** OpenMLS (Rust, MIT) is the only candidate
with a published independent audit (SRLabs, announced May 2026; scope
excluded crypto/storage providers, so provider choice needs separate
review) and a plausible single-core Android (Rust FFI) + web (WASM)
path. mls-rs (Apache-2.0/MIT) has fuller RFC 9420 coverage but states
it is not yet fully third-party audited. MLS++ (BSD-2) is the interop
reference but protocol-only with the highest Flutter integration cost.
No candidate has official Dart/JS bindings; Adda's FFI/WASM glue and
web key storage need their own review. Pin MTI ciphersuite 0x0001;
PQ suites experimental. This supports selection only — real messaging
stays disabled until CP02 gates pass.
