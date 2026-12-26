# Adda MLS contract (Muse 1 backend ↔ Muse 2 Android)

Published early, before building on it, so Muse 2 can read it from
branch `muse/adda-backend-next`. Status: coordination boundary
only. **No cryptography is implemented server-side and real
messaging remains disabled** (flag `a05` default off, rejected
outside lab mode) until a reviewed MLS library, authenticated
roster, secure local storage and independent review pass (CP02).

## Roles (RFC 9420 / RFC 9750)

- Client (Android): all MLS cryptography. Private signature keys,
  init-key private halves, leaf/HPKE keys, group/epoch secrets and
  ratchet state never leave the device. Storage key in Android
  Keystore (StrongBox where available); see secure-storage contract
  in `ADDA_MLS_COORDINATION.md`.
- Backend Authentication Service: binds account + device to the
  enrolled P-256 device key thumbprint (`orbit_device_keys`).
  A key package may claim a `credentialThumbprint`; the server
  rejects it unless it equals the enrolled thumbprint for that
  device. This binds the package to the device identity; it does
  not prove the package contents are valid MLS — only the client
  library can verify that.
- Backend Delivery Service: stores and routes opaque public key
  packages, opaque commits and opaque welcomes; enforces exactly
  one commit per epoch transition (first valid commit wins,
  concurrent commits conflict, never fork); suspends groups with
  pending rekeys. It must never store private keys, epoch secrets,
  plaintext, or act as a group member.

## Ciphersuite policy

Pinned to RFC 9420 MTI suite `0x0001`
(`MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`). Registration of
any other ciphersuite, including experimental post-quantum
suites, is rejected until a reviewed library and negotiation
policy exist. Clients must explicitly narrow advertised
capabilities to `0x0001`.

## Library direction (evaluation, not integration)

OpenMLS is the primary candidate (only candidate with a published
2026 third-party audit; audit scope excluded crypto/storage
providers). A Dart `openmls` package exists but is third-party
with an unverified publisher and prebuilt native libraries —
if used, native libraries must be built from pinned source in
Adda's own CI or the package vendored/forked, never trusted as
downloaded binaries, and capabilities narrowed to `0x0001`.
mls-rs is the fallback (fuller RFC 9420 coverage, no full
third-party audit yet, breaking-release cadence). MLS++ is an
interop reference only (highest Flutter integration cost).
No library is integrated yet; that is BLOCKED on Muse 2 Android
spike + supply-chain review + two-physical-phone tests.

## RPC ops (flag `a05`, default off)

Envelope and error codes: see `ADDA_API_CONTRACT.md`. All blobs
are base64url, 1–65536 chars, opaque to the server.

### mls_key_package_register
Data: `{package, ttlMinutes (5–43200), ciphersuite? (=1 only),
lastResort? (bool), credentialThumbprint? (43-char, must match
enrolled device key)}`. Binds to the authenticated device.
Duplicate package hash → `id_conflict`.
Result: `{id, expiresAt, stock, replenish}` — `stock` counts
unexpired non-last-resort packages for this device;
`replenish:true` when stock < 5. Clients should keep ≥5 stocked.

### mls_key_package_claim
Data: `{deviceId}`. Caller must be the same account or share an
active room with the target; target device must be live.
Consumes one unexpired non-last-resort package exactly once.
If only a last-resort package exists it is returned **without**
consumption and flagged `lastResort:true`; the owning client must
rotate it as soon as possible. None available → `unavailable`.
Result: `{id, package, expiresAt, lastResort}`.

### mls_key_package_status
Data: `{}`. Own device only.
Result: `{stock, lastResort, nextExpiry, replenish}`.

### mls_group_create
Data: `{room}`. Epoch 0, creator device sole roster member.
Existing group → `room_conflict`. Result `{room, epoch:0,
rosterHash, suspended:false}`.

### mls_commit
Data: `{room, commitId, epoch, commit, add?:[{accountId,deviceId}],
remove?:[deviceId]}`. `epoch` must equal current epoch (stale or
future → `cursor_ahead`); sender device must be on the roster;
replayed commit id or concurrent commit for the same epoch →
`id_conflict`. Added devices must be active devices of active
room members. The opaque commit blob is stored for delivery.
Removal settles pending rekeys for removed devices; the group
stays suspended while any rekey is pending.
Result: `{room, epoch (next), rosterHash, suspended}`.

### mls_commit_fetch
Data: `{room, afterEpoch (-1..), limit? (1–50, default 50)}`.
Room members only. Returns stored opaque commits with
`epochFrom > afterEpoch`, ordered by epoch, for offline catch-up.
Result: `{commits:[{id, epochFrom, senderDevice, commit, at}],
next}` where `next` is the last returned `epochFrom` (or the
input cursor when empty). Clients must process commits in epoch
order and fail closed on gaps.

### mls_state
Data: `{room}`. Result `{room, epoch, rosterHash, suspended,
members:[{accountId,deviceId}], pendingRekeys}`. `rosterHash` is
a deterministic hash of sorted active device ids for divergence
detection; it is not a cryptographic roster proof.

### mls_welcome_queue / mls_welcome_claim
Queue: `{room, deviceId, epoch, welcome}` — only the device that
committed the admission epoch may queue; target must be the newly
added active device. Claim: `{}` — returns unexpired welcomes for
the calling device exactly once while admission and membership
remain active. Welcome expiry 7 days.

## Revocation and recovery

Device revocation queues `device_revoked` rekeys and suspends
every affected group in the same transaction; sends must fail
closed while suspended or on epoch mismatch
(`assertSendAllowed`). Account recovery never restores history
keys: a recovered/new device joins at the current epoch with new
leaves and cannot read prior messages. Metadata visible to the
service: account/device ids, room membership, epoch numbers,
package/commit/welcome sizes and timing, delivery cursors. No
plaintext, no private keys, no silent unencrypted fallback.

## What is mocked or blocked

Mocked/synthetic: all blobs in tests are synthetic; no real MLS
library produces or verifies them. Blocked: library integration
and Android binding supply chain (Muse 2), credential issuance
beyond thumbprint binding, external-commit policy, official test
vectors/interop, independent review, two-phone acceptance.
Reviewer should check first: epoch-race handling, last-resort
semantics, credential-thumbprint binding, and that `a05` stays
off outside lab.

## REV-02 changes (2026-12-25, Muse 1 project head)

Flag `a05` remains default off outside lab; no cryptography added.

- **Key-package stock cap:** max 100 unexpired unconsumed regular +
  5 last-resort packages per device; registration beyond returns
  `rate_limited`. Clients should replenish below stock 5, not flood.
- **Claim-drain caps:** claiming your own device's package is
  `unavailable`. Per claimer: max 10 claims against one target
  device and 50 total per rolling 24h (`rate_limited`). Claims are
  audited (`claimed_by_account/device`, migration 026).
- **Roster removal authority:** add/remove lists are client-asserted
  until a reviewed library verifies commits. Interim rule: a member
  may remove only their own account's devices; removing another
  account's device requires the room owner (`unavailable` otherwise).
  Android UI must not offer member-removal of others to non-owners.
- **Welcome claim grace:** `mls_welcome_claim` redelivers a welcome
  for 10 minutes after first claim (crash safety). Clients MUST
  dedupe by welcome `id` and persist before the grace expires.

## REV-03 changes (2026-12-25, Muse 1 project head)

Flag `a05` remains default off outside lab; no cryptography added.
- **Last-resort claims count:** every key-package claim, including
  reusable last-resort claims, is written to the claim-audit ledger
  (migration 027) and counts toward the 10/target + 50/total per
  24h drain caps (`rate_limited`). Clients must not poll-claim
  last-resort packages; claim once per group add.
- **Claim serialization:** concurrent claims by one account are
  serialized server-side; caps hold across the claimer's devices.
- **Welcome grace vs cleanup:** claimed welcomes are retained for
  the full 10-minute redelivery grace even if the cleanup worker
  runs; dedupe by welcome `id` still required.
- **Stock hygiene:** registration prunes the device's expired
  packages and consumptions older than 7 days; stock/replenish
  semantics unchanged.

## REV-03 independent-review changes (2026-12-25, Muse 1)

- **C1 credential binding mandatory:** `mls_key_package_register`
  REQUIRES `credentialThumbprint` matching the enrolled device key
  (`invalid_request` if absent, `unavailable` if mismatched).
  Claim results now include `credentialThumbprint` and
  `ciphersuite`; clients MUST reject a package whose internal
  credential/suite does not match these binding fields / 0x0001.
- **C-F1 add authority:** adding another account's device (incl.
  re-adding a removed one) requires room owner or a roster device
  of that same account (`unavailable` otherwise). Android UI must
  not offer foreign-device add to non-owners.
- **C2 send assert:** server-internal `assertSendAllowed` is now
  sender-bound and in-transaction; no client shape change. Core
  send remains gated per X1 until CP02.
