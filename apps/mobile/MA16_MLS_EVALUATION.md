# MA16 — MLS library evaluation and integration boundary

Contracts fetched before this work from `muse/adda-backend-next`
head `f1b3a2b65b`: `docs/ADDA_MLS_CONTRACT.md`,
`docs/ADDA_MLS_COORDINATION.md`, `docs/CP02.md`. This document
records the Android-side evaluation; it does not integrate any
library and adds no dependency.

## Contract summary (binding)

- Flag `a05` default off, lab only; real messaging disabled
  until reviewed MLS library + authenticated roster + secure
  local storage + independent review pass (CP02).
- Client does all MLS cryptography; private keys, init-key
  halves, epoch secrets and ratchet state never leave the
  device. Server routes opaque key packages/commits/welcomes,
  enforces one commit per epoch (first wins, never fork),
  suspends groups with pending rekeys.
- Ciphersuite pinned to RFC 9420 MTI `0x0001`
  (`MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`); all other
  suites, including experimental PQ, rejected.
- Key packages: register (TTL 5m–30d, thumbprint binding to
  enrolled P-256 device key, duplicate → `id_conflict`), claim
  consumes exactly once, last-resort returned unconsumed and
  must be rotated, keep ≥5 stocked (`replenish` when stock < 5).
- Commits: epoch must equal current (`cursor_ahead`), replay /
  concurrent commit → `id_conflict`, fetch in epoch order,
  fail closed on gaps. Welcomes: queued only by committing
  device, claimed exactly once, 7-day expiry.
- Revocation queues rekeys + suspends groups atomically; sends
  fail closed while suspended/epoch mismatch. Recovery never
  restores history keys; new device joins at current epoch.
- Secure storage: Keystore-wrapped (StrongBox where available)
  app-private store; never SharedPreferences plaintext, logs,
  backups or exports; wipe group secrets on revocation, keep
  tombstone only; app lock is a UI gate, not encryption.

## Library options (per contract evaluation, MB01)

| Candidate | Licence | Audit | Android/Flutter fit | Verdict |
|---|---|---|---|---|
| OpenMLS (Rust) | MIT | Published 2026 third-party audit (SRLabs); scope excluded crypto/storage providers — provider choice needs separate review | Rust FFI to Android, WASM for web; single core plausible | **Primary candidate** |
| Dart `openmls` package | — | Third-party, unverified publisher, prebuilt native libraries | Easy Flutter, unacceptable supply chain as-is | Only if native libs built from pinned source in Adda CI or vendored/forked; capabilities narrowed to `0x0001` |
| mls-rs (Rust) | Apache-2.0/MIT | No full third-party audit yet; breaking-release cadence; fuller RFC 9420 coverage | Rust FFI similar to OpenMLS | Fallback |
| MLS++ (C++) | BSD-2 | Interop reference | Highest Flutter integration cost | Interop reference only |

No candidate has official Dart bindings; Adda's FFI/WASM glue
and web key storage need their own review. No library is
integrated in MA16 — integration is BLOCKED on the Android
spike, supply-chain review, official test vectors/interop,
independent review and two-physical-phone tests.

## What MA16 implemented

`lib/core/mls.dart`: `MlsFeatureGate` (a05 off/lab),
`MlsEngine` boundary + `UnavailableMlsEngine` (honest failure)
+ `FakeMlsEngine` (synthetic, labelled, tests only),
`MlsStateStore` (Keystore-wrapped via MA15 channel, never
plaintext; fake labelled), `MlsCoordinator` implementing the
contract ops (key-package replenish/claim/last-resort rotation
flag, group create, add/remove commits + welcome queue/claim,
commit catch-up fail-closed on gaps, `assertSendAllowed`,
duplicate/replay rejection, decrypt-failure limited error +
sync trigger, revocation wipe + tombstone, trust fingerprint),
and `MlsEncryptionBadge` (lock/E2EE copy only when a reviewed
engine has an established non-suspended group).

## Completion criteria — NOT met

Encryption is complete only after genuine cross-device
encrypt/decrypt, membership changes and revocation are
independently tested with a reviewed library. Until then
private messaging stays gated off outside synthetic lab mode,
and no E2EE indicator appears on synthetic paths.
