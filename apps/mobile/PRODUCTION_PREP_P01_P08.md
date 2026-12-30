# Production acceleration P01–P08 (apps/mobile, base e6027d9e)

Local only, not pushed. Flags off. No fake claims: every area
below is **blocked** today; this batch builds the fail-closed
evidence checklists (`lib/core/production_prep.dart`) so each
gate flips only on real evidence, never on compilation, a
debug/USB artifact, or a green unit suite.

## P01 Emulator readiness
Evidence required: Android SDK + JDK where the run happens,
installed system image, booted API ≥ 24 (evidence floor, does
not set minSdk), ABI x86_64/arm64-v8a, boot observed complete,
passing on-emulator instrumentation run recorded.
Current: none of it exists in this workspace (no SDK/Java);
CI emulator result is Muse 1/ChatGPT readback, not claimed here.

## P02 APK / signing readiness
Evidence required: SHA-256 of exact artifact bytes, built-from
commit recorded, owner-authorized release signing (debug key
stays a production blocker; `currentSigningPolicy` cannot be
overridden by a caller asserting release signing), final
applicationId, monotonic versionCode, allowBackup=false
verified in the built manifest, owner two-phone acceptance.
Current: release signing not authorized, no production APK.

## P03 Keystore gated prep
Dart adapters exist and honestly report not-backed until a
well-formed native wrap/unwrap succeeds (MA94). Evidence
required: native channel in shell, wrap/unwrap + deleteKey
proven on device, versioned alias scheme, biometric gate
proven, attestation policy reviewed, backup exclusion verified.
Current: native shell pending; custody not proven.

## P04 MLS gated prep
Carries the MA96 blockers verbatim (reviewed engine, Keystore
state custody, authenticated roster, a05 lab-only) and adds
production evidence: interop vectors vs a second implementation,
key-package expiry/rotation, encrypted backup/restore, metadata
policy. Fake/unavailable engine can never clear the blocker.
Current: no reviewed engine; no E2EE claim for any room.

## P05 Attachments gated prep
Manifest-only today. Evidence required: a07 on, byte transport,
object store, resumable upload, malware-scan policy, download
digest verification end to end, retention/deletion policy.
Validators shipped: 25 MiB cap (`attachmentSizeAllowed`) and
canonical unpadded base64url SHA-256 (`isCanonicalSha256Base64Url`,
43 chars, final char A/Q/g/w only).
Current: byte transport blocked; no upload/download claim.

## P06 WebRTC gated prep
Signalling only today; camera and microphone off by default.
Evidence required: valid ICE config incl. TURN over TLS
(`turns:`), short-lived TURN credentials (embedded credentials
in URLs are rejected by `isAcceptableIceServerUrl`),
device-bound signalling, consent UX review, codec/bandwidth
policy, media-encryption review. DTLS-SRTP alone must never be
labelled end-to-end encrypted.
Current: no TURN, no call media, no E2EE call claim.

## P07 Aggregate honest report
`ProductionPrepReport` / `currentProductionPrep()`: ready only
when every area is ready; summary always names blocker count
EN/BN; blockers/areas unmodifiable. Current state: all six
areas blocked.

## P08 Regression + checkpoint
Exact-tree bare `flutter analyze`, format, full `flutter test`
counts and the batch manifest/ZIP are recorded in
`MUSE2_NEXT_REPORT.md` (P01–P08 section) and the handoff.
Push later only on project-head signal, base head re-verified
(e6027d9e), stop if moved. No CI/APK/device/two-phone claim.

## Rebase re-check vs e6027d9e (2026-12-26, no push)
Head verified live: `codex/adda-mb11-ma32-review` =
`e6027d9ec3a515f58f12235b27cdc6024f5b977d` (REV09–REV11
integration; parent chain 44761917/db8b5281/4311ff9e/93e80194).
Complete manifest comparison (GitHub contents API per directory,
git blob SHA-1 vs complete local tree excluding `build/`,
`.dart_tool/`, `.flutter-plugins-dependencies`):
remote `apps/mobile` 222 files, local 227, identical 221,
differing 1 (`MUSE2_NEXT_REPORT.md`, this batch's section),
only-remote 0, only-local 5 — the 3 new P01–P08 files,
`INT10_RECONCILIATION.md` (still unpushed, not in this batch),
and dead `lib/m04/connected.dart.orig` (excluded). REV09–REV11
changed no `apps/mobile` file vs the 93e80194 base this batch
was built on; no rebase conflict, nothing to merge.
