# Adda OpenMLS evaluation refresh (B81 slice A, 2026-12-29)

Status: **evaluation and spike design only. No library is integrated,
no Rust was compiled on this machine (no cargo/rustc), no proprietary
cryptography is proposed, flag `a05` and all gates stay OFF,
0/56 features production-promoted, production 48/100.**
Everything in §6–§8 is a plan labelled **unverified-until-CI**.
This refresh supersedes the version/audit facts in
`ADDA_MLS_COORDINATION.md` (MB01, 2026-12-22) and
`ADDA_GATE_DECISIONS.md` where they differ; the contracts in
`ADDA_MLS_CONTRACT.md`, `ADDA_KEYSTORE_CONTRACT.md` and the P02
runbook in `ADDA_P01_P02_P04_WIRING.md` are unchanged by this doc.

Access date for every web source below: **2026-12-29**.
"Verified" = read on a primary/upstream page fetched that day.
"Unverified" = search snippet, secondary source, or repo-doc claim
not re-confirmed on a primary page; do not pin or promote on it.

## 1. Recommendation (unchanged direction, refreshed facts)

**OpenMLS remains the primary candidate; mls-rs remains the
fallback; MLS++ remains an interop reference only. `a05` stays
lab-only** until ALL of these hold, in order:

1. Pinned source + committed `Cargo.lock` built **in Adda's own CI**
   (never downloaded prebuilt native binaries), audit step green
   with no `|| true` silencing (see hardened workflow, §9).
2. Official MLS test vectors pass for ciphersuite `0x0001` (§5),
   with the vector files pinned by commit + SHA-256.
3. Add / remove / rejoin and offline commit fetch proven against
   the existing `a05` coordination ops in lab.
4. Two physical phones pass the device acceptance in §7.
5. Keystore / secure-storage design reviewed against
   `ADDA_KEYSTORE_CONTRACT.md` (§8.6).
6. External crypto review of Adda's integration (not just the
   library) completed; findings fixed or waived in writing.
7. Supply-chain pinning complete: crate versions, lockfile,
   GitHub Action SHAs, Dart/FFI binding source, vector commit.

Any one missing ⇒ `a05` off outside lab, real messaging disabled,
no silent unencrypted fallback. This is the same exit bar as
`ADDA_GATE_DECISIONS.md`; B81 adds pinning detail, not a shortcut.

## 2. Verified upstream facts (2026-12-29)

### 2.1 OpenMLS

- Latest release in upstream changelog: **0.10.0 (2026-11-23)**,
  with an "Unreleased" section above it, i.e. 0.10.0 is the newest
  tagged release the changelog lists. MSRV raised to **Rust 1.94**
  in 0.10.0. Pre-1.0: breaking changes per minor release are
  expected (0.10.0 itself breaks PQ-suite derivation and
  `Capabilities` defaults — neither affects a `0x0001`-only,
  explicit-capabilities client, but the spike must confirm).
  Source: https://raw.githubusercontent.com/openmls/openmls/main/CHANGELOG.md
- Licence **MIT** (repo docs and secondary listings agree; the
  README fetched does not restate the licence — re-confirm the
  `LICENSE` file at pin time). Maintained by Phoenix R&D and
  CE Labs. Source: https://raw.githubusercontent.com/openmls/openmls/main/README.md
- Supported ciphersuites listed upstream: `0x0001`
  `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519` (MTI),
  `0x0002` (P-256), `0x0003` (ChaCha20Poly1305). Adda pins
  **`0x0001` only**; clients must narrow advertised capabilities
  to `0x0001` (contract already requires this; note 0.10.0 changed
  `Capabilities` so unset lists are empty rather than hardcoded —
  the spike must set capabilities explicitly and assert the leaf
  advertises exactly `{0x0001}`).
- Android targets (`aarch64-linux-android`, `armv7-linux-androideabi`,
  `x86_64-linux-android`, `i686-linux-android`) and
  `wasm32-unknown-unknown` are **built but not tested** in upstream
  CI; tested targets are desktop Linux/Windows/macOS only.
  Consequence: Adda's own CI + two-phone tests carry the Android
  evidence; upstream green CI proves nothing about Android.
- OpenMLS does not implement its own primitives; crypto comes from
  a provider (`openmls_rust_crypto` or `openmls_libcrux_crypto`),
  storage from a storage provider. Provider choice is therefore
  part of Adda's security surface, not a detail.
- Developer features `content-debug` / `crypto-debug` print
  sensitive content / key material: **must be absent, including
  transitively, from every Adda build**; CI must assert this (§6).

### 2.2 OpenMLS audit

- SRLabs lists an **OpenMLS Security Assurance Assessment**
  (report dated 11 Mar 2026 on SRLabs' page; announced May 2026,
  sponsored by the Sovereign Tech Agency): **eight issues, one
  High** (MAC verification accepting truncated/empty tags), most
  of the rest denial-of-service. SRLabs' summary says six
  mitigated, one acknowledged, one accepted as risk; the Phoenix
  announcement says fixes for seven of eight shipped in the
  0.8.1 / 0.7.3 crate releases with the remaining Low being
  addressed. These two summaries differ in counting; **the exact
  disposition of each finding is unverified here** because the
  full PDF was not fetched. Before promotion, read the PDF,
  map each finding to the pinned version, and record the mapping.
  Sources: https://srlabs.de/services/software-security ;
  https://rdintel.com/news/item/hn/48307020 (secondary mirror of
  the Phoenix announcement — treat version numbers as unverified
  until checked against the changelog/PDF).
- Audit scope: existing Adda docs state the audit **excluded the
  crypto and storage providers**. That exclusion was **not
  re-verified** on a primary page in this refresh (PDF not
  fetched) — label: **unverified, assumed true for planning**.
  Either way, Adda must review its chosen provider + storage
  separately; "OpenMLS is audited" must never be quoted as
  covering Adda's provider, FFI glue, or key custody.
- The audit predates 0.9.0/0.10.0. It is evidence about the
  audited codebase, not a blanket endorsement of later releases;
  the pin decision (§6) must weigh "newest fixes" against
  "closest to audited code" explicitly, with advisories checked
  at pin time (search results referenced a parsing advisory fixed
  in 0.9.0 and P-256/P-384 timing fixes in 0.10.0 — both
  **unverified** here; check RustSec/GitHub advisories in CI).

### 2.3 mls-rs (fallback)

- AWS Labs, Rust, **Apache-2.0 OR MIT**. Its own README/security
  notice, fetched 2026-12-29: "validated for conformance to
  RFC 9420 but **has not yet received a full security audit by a
  3rd party**." Claims 100% RFC 9420 conformance incl. all
  default credential/proposal/extension types, WASM support,
  in-memory + SQLite storage.
- Crypto providers: OpenSSL (suites 1–7, stable), AWS-LC
  (1,2,3,5,7, stable), RustCrypto (1,2,3, **experimental**),
  Web Crypto (experimental), CryptoKit. For Adda's `0x0001` on
  Android, the stable-provider path implies shipping OpenSSL or
  AWS-LC — a native-dependency and licence/notice burden OpenMLS
  + RustCrypto avoids; the pure-Rust provider is experimental.
  Source: https://awslabs.github.io/mls-rs/
- Latest version: **unverified**. A secondary ADR reported crate
  version 0.56.0 at a 2026-09-10 revalidation; do not pin from
  that. If the fallback is ever activated, read crates.io +
  changelog fresh and expect breaking-release cadence.
  Source (secondary): https://peerborne.io/reference/security-design/0002-mls-implementation-dependency/

### 2.4 MLS++ (interop reference only)

- Cisco's C++ implementation (`cisco/mlspp`), **BSD-2-Clause**
  per secondary listings; protocol library with an interop
  harness, OpenSSL-based. No audit claim was found or is made
  here. Highest Flutter integration cost (C++ FFI, own build
  system, OpenSSL). Role unchanged: a second implementation to
  interop-test against (directly or via vectors), never the
  shipped engine. Latest release/version: **unverified** — not
  needed for a reference-only role; pin a commit if the harness
  is ever run. Sources: http://context7.com/cisco/mlspp/llms.txt?tokens=10000
  (secondary index of the repo); licence via secondary listing
  https://github.com/nyathea/OunceCord — re-confirm at use time.

### 2.5 Standards

- **RFC 9420** (MLS protocol, Proposed Standard, July 2023):
  defines MLS 1.0; **mandatory-to-implement suite is `0x0001`**
  `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`; seven initial
  suites `0x0001`–`0x0007` registered.
- **RFC 9750** (MLS architecture, Informational, April 2025):
  Authentication Service is trusted to bind identity↔key; the
  Delivery Service is largely untrusted but is trusted to select
  the single Commit ending each epoch; MLS does not enforce
  access control — the application sets policy. This matches
  Adda's existing split (backend = AS thumbprint binding + DS
  opaque routing, one-commit-per-epoch, owner/member authority
  rules in the contract).
- Post-quantum suites are still draft territory with moving code
  points (OpenMLS 0.10.0 and the Dart package both renumbered
  them). Adda stays on `0x0001`; PQ is a future re-evaluation,
  not a flag flip.
  Sources: http://deployopen.com/post-quantum/protocols/messaging-and-group-protocols/group-messaging/mls-design
  (secondary summary, accessed 2026-12-29); RFC texts themselves
  were not re-fetched — section-level claims must be checked
  against the RFCs during spike/review.

### 2.6 Dart / Flutter binding options + supply-chain risk

- No official Dart/Flutter binding from the OpenMLS project was
  found; the earlier "no official Dart/JS bindings" position
  stands (**unverified negative** — absence in search, re-check
  at pin time).
- A third-party pub.dev package **`openmls`** exists (repo
  `djx-y-z/openmls_dart`, MIT per its page): Dart bindings via
  **flutter_rust_bridge**, Android SDK 24+, iOS/macOS/Linux/
  Windows/Web (WASM), encrypted storage (SQLCipher native /
  Web Crypto AES-256-GCM), Basic + X.509 credentials. Its current
  release tracks **OpenMLS 0.10.0** (`openmls_frb` v3.0.0) and
  lists `0x0001` among four IANA suites plus ten experimental PQ
  suites. Sources: https://pub.dev/packages/openmls ;
  https://pub.dev/packages/openmls/changelog
- **Supply-chain risk is the blocker, unchanged:** by default
  "native libraries are downloaded automatically during build via
  Dart build hooks" / "precompiled binaries are downloaded from
  GitHub Releases" (package's own words). Downloaded native
  crypto binaries from a third-party publisher are **not
  acceptable** for Adda. Acceptable uses, in preference order:
  (a) own narrow FFI surface over pinned OpenMLS source built in
  Adda CI (P02 contract direction); (b) vendor/fork the Dart
  package at a pinned commit, build its Rust from source in
  Adda CI, disable its download hook, strip PQ suites /
  narrow capabilities to `0x0001`, and review its storage
  (SQLCipher key custody vs `ADDA_KEYSTORE_CONTRACT.md`) and its
  extra native deps (it bundles SQLCipher + OpenSSL — versions
  move per release). Either way the binding code is Adda's
  review responsibility; its test suite passing is not evidence
  for Adda's configuration.
- Publisher identity / pub.dev verified-publisher status:
  **unverified** in this refresh. Record it at pin time; do not
  rely on download counts or pub points as security evidence.

## 3. Decision matrix

| Criterion | OpenMLS (primary) | mls-rs (fallback) | MLS++ (reference) |
|---|---|---|---|
| Licence | MIT | Apache-2.0 OR MIT | BSD-2-Clause (secondary) |
| Independent audit | SRLabs 2026, 8 findings, 1 High; scope excl. providers (unverified); predates 0.9/0.10 | None full 3rd-party (own README) | None claimed/found |
| `0x0001` support | Yes, MTI, listed first | Yes (all providers) | Yes (interop suites incl. 1) |
| RFC 9420 coverage | Near-complete; branch/reinit added 0.10.0 | Claims 100% incl. defaults | Reference-grade protocol |
| Android path | Rust FFI; targets built-not-tested upstream | Rust FFI; stable provider = OpenSSL/AWS-LC native dep | C++ FFI + OpenSSL, highest cost |
| Web path | WASM (`js` feature), built-not-tested | WASM; Web Crypto provider experimental | None practical |
| Dart binding | Third-party only; prebuilt-download default = reject as-is | None found | None |
| Release risk | Pre-1.0, breaking minors, MSRV 1.94 | Pre-1.0, fast breaking cadence (unverified rate) | Version unverified |
| Provider risk | RustCrypto vs libcrux choice is Adda's to review | RustCrypto experimental; stable = native lib | OpenSSL |
| Verdict | Spike it (§6) | Keep warm; activate only if spike fails a gate | Vectors/interop only |

## 4. What did NOT change

Server coordination (`a05` ops, caps, authority, welcome grace,
thumbprint binding C1, one-commit-per-epoch, suspension on
pending rekey), ciphersuite pin `0x0001`, keystore contract, and
the P02 FFI boundary (Dart never handles raw group secrets;
generic `unavailable` to UI) all stand as written. B81 is an
evaluation refresh + workflow hardening, not a contract change.
No `apps/mobile` change, no push, no gate change in this slice.

## 5. Test vectors

- Official vectors live in the MLS working group's
  `mlswg/mls-implementations` repo (`test-vectors.md` describes
  them; categories include crypto-basics, key schedule, secret
  tree, message protection, TreeKEM, tree validation, Welcome,
  transcript hashes, and passive-client welcome / handling-commit
  scenarios). OpenMLS's own KAT code references that repo.
  Sources: https://docs.rs/crate/openmls/latest/source/src/group/tests_and_kats/kats/messages.rs ;
  https://github.com/thomas-vilte/mls-go (secondary: lists the
  categories it replays).
- Licensing/redistribution of vector files: **unverified** (one
  secondary source notes the upstream repo states no licence).
  Therefore the spike must **fetch vectors at CI time from a
  pinned commit, verify SHA-256 per file, and not vendor them**
  into Adda's repo until licence is confirmed in writing.
- Scope for Adda: every vector category filtered to suite
  `0x0001`; a missing/mismatched vector file fails CI (never a
  silent skip); report counts (files, cases, commits) in the CI
  log so "vectors ran" is provable, per the P02 runbook.
- Known trap (secondary, unverified): ECDSA-suite vectors contain
  high-S signatures some strict verifiers reject — another reason
  Adda's `0x0001`/Ed25519-only scope is the right spike scope.
  Source: https://mailarchive.ietf.org/arch/msg/mls/FY91HwT0oLcajZnISF7s7riZKxo/

## 6. Spike design / pin plan (unverified-until-CI)

No Rust is created in this slice. Muse 2 / CI implements exactly
this layout; any deviation is recorded in the spike report.

```
spikes/openmls/
  Cargo.toml          # publish=false; exact pins (see below)
  Cargo.lock          # committed; CI builds --locked only
  rust-toolchain.toml # pinned toolchain >= MSRV of pinned OpenMLS
  deny.toml           # cargo-deny: licences, bans, sources
  .cargo/audit.toml   # cargo-audit ignores ONLY with written waiver
  vectors.lock.json   # mlswg commit + per-file SHA-256 + suite filter
  src/lib.rs          # thin wrapper: the ONLY API surface (below)
  src/credential.rs   # thumbprint-bound credential encode/verify
  src/storage.rs      # StorageProvider over encrypted store seam
  tests/vectors.rs    # §5 replay, 0x0001 only, fail on missing file
  tests/lifecycle.rs  # create/add/remove/rejoin/offline-fetch (§7)
  tests/negative.rs   # §10 negative cases (slice C list)
  README.md           # pin record: versions, sources, licences, advisories checked
```

Pin rules:

- `openmls = "=0.10.0"` is the **candidate** pin (newest release
  found 2026-12-29) — but the spike report must first check
  RustSec/GitHub advisories and the SRLabs finding→version map,
  and may instead pin the newest patch of an older line if
  advisories dictate; either way exact `=` pins for `openmls`,
  the chosen provider crate, storage crate, and
  `openmls_basic_credential` (if used), with `Cargo.lock`
  committed and `--locked` everywhere. Caret ranges are banned
  in the spike manifest.
- Provider: spike **both** `openmls_rust_crypto` and
  `openmls_libcrux_crypto` behind mutually exclusive features if
  feasible; promotion picks one with a written rationale
  (audit/verification status, Android build, side-channel notes).
  Default hypothesis: RustCrypto for `0x0001` (libcrux's value is
  mainly PQ, which Adda does not use) — hypothesis, not decision.
- Features: default-features off where possible; explicitly list
  enabled features; **assert `content-debug` and `crypto-debug`
  absent** via `cargo tree -e features` grep in CI; no
  `extensions-draft`, no PQ feature, no `fork-resolution`
  (server enforces one-commit-per-epoch; fork handling is
  fail-closed + resync, §8.4) unless the spike report justifies
  one in writing.
- Wrapper API mirrors the `a05` ops and nothing more:
  `key_package_create/register_blob`, `group_create`,
  `commit_add`, `commit_remove`, `commit_self_update`,
  `welcome_process`, `commit_process` (ordered, gap = error),
  `message_encrypt/decrypt` (lab only), `export_secret`
  (attachment boundary, §8.5), `group_delete/wipe`. Opaque
  blobs in/out; no secret ever crosses to Dart.
- Toolchain: pin exact Rust version in `rust-toolchain.toml`
  (≥1.94 if 0.10.0 is pinned); CI records `rustc -V`, target
  triples built (host + `aarch64-linux-android` at minimum),
  and artefact hashes. Android `.so` built in Adda CI from the
  pinned source — the Dart package's downloaded binaries are
  never used, even in lab, so lab evidence transfers.

## 7. Acceptance tests Muse 2 / CI must run

CI (workflow §9, `workflow_dispatch` only until owner installs):

1. `cargo test --locked` — vectors (§5) + lifecycle + negative,
   counts printed; zero skipped vector files.
2. `cargo audit` on the committed lockfile — **fails the job**
   on any vulnerability; ignores only via `.cargo/audit.toml` entries (CI verifies cargo-audit reads it from the spike dir)
   each carrying a written waiver (advisory id, reason, expiry).
3. `cargo deny check` (licences/sources/bans) if adopted in the
   spike; same no-silence rule.
4. Feature assertion: no `content-debug`/`crypto-debug`, no PQ /
   extensions-draft features in the resolved graph.
5. Android target build (`aarch64-linux-android`) from pinned
   source; record `.so` hash + size. (Build ≠ run: device proof
   is the two-phone step.)
6. Reproducibility spot-check: clean rebuild yields identical
   lockfile resolution (`--locked` already enforces) and the
   report records source commit + crate checksums from the lock.

Lifecycle (lab, against existing `a05` ops, synthetic accounts):

7. Create group (epoch 0) → claim key package → add → welcome
   queue/claim (incl. 10-min grace redelivery dedupe by id) →
   both sides send/receive at epoch 1.
8. Remove member → epoch advances → removed device cannot
   decrypt new-epoch messages; group suspended until rekey
   settles; `assertSendAllowed` fails closed while suspended.
9. Rejoin removed/new device via fresh key package at current
   epoch; it cannot read pre-join messages (no history keys).
10. Offline: device offline for ≥3 commits, then
    `mls_commit_fetch` catch-up in epoch order; gap or reorder
    ⇒ fail closed + resync path, never silent merge.
11. Concurrent commits same epoch: exactly one wins server-side,
    loser gets `id_conflict`, loser resyncs to winner's epoch;
    no fork state persists on either client.
12. Key-package stock: replenish below 5, caps respected
    (100 + 5 last-resort), last-resort claim flagged + rotated,
    expired package claim ⇒ `unavailable`.
13. Credential binding: package whose internal credential /
    ciphersuite mismatches `credentialThumbprint` / `0x0001`
    is rejected client-side even if the server routed it (§8.1).

Two physical phones (owner/Muse 2, before any `a05` client flag):

14. Fresh install → enrol → key packages stocked → add across
    phones → message both ways → remove → rejoin → offline
    catch-up → device revoke → rekey + suspension observed.
15. App kill / reboot mid-commit and mid-welcome-claim: state
    recovers to a single epoch, no duplicate welcome processing,
    no plaintext fallback UI at any point.
16. Storage inspection: MLS state only in Keystore-wrapped
    encrypted store; nothing in SharedPreferences/logs/backups;
    wipe on revoke verified.
17. Entry-level Android performance sanity: add/commit/welcome
    latency and APK size delta recorded (numbers, not adjectives).

## 8. Integration design points

### 8.1 Credential binding (thumbprint)

The MLS credential must carry, or be verifiably bound to, the
enrolled device identity: server already requires
`credentialThumbprint` = RFC 7638 JWK thumbprint (SHA-256,
base64url, 43 chars) of the P-256 device key, and claim results
return it + `ciphersuite` for client verification (C1). Spike
must define the exact credential encoding (Basic credential
identity bytes = ? — proposal: domain-separated
`ADDA-mls-cred-v1.<accountId>.<deviceId>.<thumbprint>`; final
format needs review, not invention here), and clients MUST
reject: thumbprint mismatch, suite ≠ `0x0001`, credential type
other than the pinned one, expired leaf lifetime. The MLS
signature key (Ed25519 in `0x0001`) is a **separate** key from
the P-256 device key; the binding is the credential + server
thumbprint check + (future step-up) device-key signature over
key-package registration — until step-up exists, state plainly
that a stolen session could register a package for the device
and the mitigation is session/revocation discipline, not crypto.

### 8.2 Key-package lifecycle

Generate ≥5 regular + 1 last-resort per device, TTL within
5 min–30 days (contract), replenish when `stock < 5` or
`replenish:true`; private halves never leave the device and are
deleted after use/expiry; last-resort reuse is flagged, audited
server-side, counts toward drain caps, and must be rotated ASAP
after any claim; never poll-claim. On device revoke: server
stops claims for the device, client wipes private halves.
On app reinstall / new device: fresh packages, old ones expire
or are revoked — never restored from backup.

### 8.3 Epoch / concurrent commit

One commit per epoch transition, first valid commit wins
(server-enforced, `id_conflict` for concurrent/replayed).
Clients stage, never merge, a commit until the server accepts
it as the epoch's commit; on conflict, discard staged state and
fetch the winning commit. Epoch is monotonic per group;
`mls_commit` with stale/future epoch ⇒ `cursor_ahead`.
Proposals by reference vs by value, external commits, and
external senders: **disabled in v1** unless separately designed
(external-commit policy is still an open contract item).

### 8.4 Offline recovery

Catch up via `mls_commit_fetch` strictly in epoch order, fail
closed on gaps; welcomes expire in 7 days, claim grace 10 min
with dedupe by id, persist-before-ack. A device offline beyond
welcome/commit retention rejoins as a new leaf at the current
epoch (no history). Long-offline leaves weaken FS/PCS
(RFC 9750 idle-client warning): policy for forced self-update /
removal of idle devices is a product decision to record before
promotion, not a library default. Fork detected (same epoch,
different commit hash than server's) ⇒ freeze group, resync
from server order, surface generic error; never pick a side
locally.

### 8.5 Encrypted attachments boundary

MLS encrypts messages, not blobs. Attachment keys must be
derived per-attachment from an MLS exporter secret (label +
context bound to room/epoch/message id) inside the native
layer, used to encrypt the blob client-side, and never sent to
the server; the server stores ciphertext + the existing
grant/fetch-token machinery (P04) unchanged. Removed members
must not obtain keys for attachments created after removal
(epoch binding gives this only if exporter use is per-epoch and
old exporter secrets are deleted on epoch advance — spike must
prove deletion). Attachment metadata (size, timing) remains
server-visible; say so in product copy. Exact exporter label /
KDF / AEAD choice needs external review — not specified here,
and no proprietary construction is proposed.

### 8.6 Key custody

Per `ADDA_MLS_COORDINATION.md` + `ADDA_KEYSTORE_CONTRACT.md`:
signature/init/leaf/HPKE private keys, epoch secrets, ratchet
state only in Keystore-wrapped (StrongBox where available)
encrypted app-private storage; never SharedPreferences
plaintext, logs, backups, or exported files; cloud backup of
the encrypted store off until a reviewed recovery design
exists; lock timeout re-locks in-memory keys; biometric/PIN
lock is a UI gate, not encryption. If the Dart package's
SQLCipher store were ever vendored, its key must be
Keystore-wrapped and its journal/WAL handling reviewed
(the package changelog itself notes past secret-deletion
issues — treat as a review prompt, unverified for Adda).
`isHardwareBacked` is self-assertion, never server proof.

### 8.7 Device removal / rekey

Revocation queues `device_revoked` rekeys and suspends affected
groups in the same transaction (existing server behaviour);
a removal commit by an authorised member (own-account devices,
or room owner for others — REV-02 authority) settles the rekey;
sends fail closed while suspended. Removed device wipes group
secrets, keeps tombstone metadata only. Account recovery never
restores history keys: recovered device joins at current epoch
with new leaves. Last-device revocation stays refused until a
recovery ceremony exists (A3).

## 9. Workflow hardening (this slice)

`docs/staging/openmls-spike.workflow.yml` (patch-ready, owner /
Muse 2 installs to `.github/workflows/`; the GitHub App here
cannot push workflows):

- `workflow_dispatch` only; `permissions: contents: read`;
  fail-closed if `spikes/openmls/Cargo.toml` **or**
  `Cargo.lock` is missing; `cargo test --locked`.
- **Audit can no longer be silenced:** the old
  `cargo install cargo-audit --locked || true` and
  `cargo audit ... || true` are removed. Install failure fails
  the job; audit findings fail the job. Waivers live only in a
  reviewed `.cargo/audit.toml` with reasons/expiry (§7.2). This
  implements the P02 runbook line "no `|| true` silence at
  promotion time" now, in lab too — a red audit in lab is
  information, not noise.
- Added: toolchain/version recording, debug-feature assertion,
  vector-count reporting hook (spike test prints counts; CI
  fails if the vector step produced no output file — exact
  mechanism is Muse 2's to wire, contract is "silence = fail").
- Still to pin at install time (not invented here): GitHub
  Action full-length SHAs for `actions/checkout` and
  `dtolnay/rust-toolchain`, and the `cargo-audit` version.
  Until pinned, the workflow is lab-grade, not promotion-grade.

## 10. Interop negative cases (for slice C)

Each must fail closed with a generic client error, no state
advance, no plaintext fallback; server behaviour noted where
relevant. Slice C turns these into tests/fixtures.

1. Key package with suite ≠ `0x0001` (incl. `0x0002`, PQ code
   points) — client reject; server registration reject.
2. Credential thumbprint ≠ enrolled device thumbprint; missing
   thumbprint; thumbprint of a different account's device.
3. Expired / not-yet-valid leaf lifetime; expired key package
   claimed; last-resort package claimed repeatedly (drain caps).
4. Welcome for a different device/group/epoch; welcome replay
   after grace; welcome after membership revoked.
5. Commit with stale epoch, future epoch, replayed commit id,
   concurrent commit for same epoch (exactly one wins).
6. Commit adding a non-member / revoked / foreign-account
   device without authority; removing another account's device
   as non-owner.
7. Commit whose internal proposals don't match the server-side
   add/remove lists (client-asserted lists vs library-verified
   commit divergence — the known interim gap; test must document
   current behaviour, not assume verification that doesn't exist).
8. Truncated / bit-flipped commit, welcome, key package,
   application message (incl. truncated MAC tag — the SRLabs
   High pattern); oversized blobs (>65536 chars) at the RPC layer.
9. Message from a removed member at the new epoch; message at
   old epoch after advance; replayed application message.
10. Gap in offline commit fetch; out-of-order delivery; forked
    commit for an already-applied epoch.
11. GroupContext extensions / required-capabilities the client
    doesn't support; GREASE values; unknown credential type;
    external-sender proposal; external commit (v1: reject).
12. Self-update that drops `0x0001` from capabilities or changes
    credential type without the required capability lists.
13. Attachment key requested for a past epoch after removal;
    exporter secret reuse across epochs/rooms.
14. Storage tampering: corrupted encrypted store, wrong
    Keystore key, restored backup of MLS state on a new device.
15. Clock skew beyond leaf-lifetime tolerance; device clock
    moved backwards across a key-package expiry.

## 11. Sources (all accessed 2026-12-29)

Verified (fetched primary/upstream):
- OpenMLS changelog (0.10.0, 2026-11-23; MSRV 1.94):
  https://raw.githubusercontent.com/openmls/openmls/main/CHANGELOG.md
- OpenMLS README (suites, platforms built-vs-tested, providers,
  debug features): https://raw.githubusercontent.com/openmls/openmls/main/README.md
- SRLabs audit listing (8 issues, 1 High, dates):
  https://srlabs.de/services/software-security
- mls-rs README (no full 3rd-party audit; providers; licence):
  https://awslabs.github.io/mls-rs/
- Dart `openmls` package page (binding, suites, download hooks):
  https://pub.dev/packages/openmls
- Dart `openmls` changelog (tracks OpenMLS 0.10.0):
  https://pub.dev/packages/openmls/changelog

Secondary / unverified (labelled as such above):
- Phoenix audit announcement mirror:
  https://rdintel.com/news/item/hn/48307020
- RFC 9420/9750 summary:
  http://deployopen.com/post-quantum/protocols/messaging-and-group-protocols/group-messaging/mls-design
- mls-rs version report:
  https://peerborne.io/reference/security-design/0002-mls-implementation-dependency/
- MLS++ repo index / licence listing:
  http://context7.com/cisco/mlspp/llms.txt?tokens=10000 ;
  https://github.com/nyathea/OunceCord
- Test-vector categories: https://github.com/thomas-vilte/mls-go ;
  OpenMLS KAT reference:
  https://docs.rs/crate/openmls/latest/source/src/group/tests_and_kats/kats/messages.rs
- ECDSA vector note:
  https://mailarchive.ietf.org/arch/msg/mls/FY91HwT0oLcajZnISF7s7riZKxo/

Not fetched / still unverified: SRLabs full PDF (scope +
per-finding disposition), crates.io current versions for
OpenMLS/mls-rs, pub.dev publisher verification, MLS++ latest
release, vector-repo licence, RFC section text. Each is a
pin-time check in §6–§7, not a gap this doc papers over.
