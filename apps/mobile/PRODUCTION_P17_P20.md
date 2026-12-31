# P17–P20 — secure DB / MLS gate / offline sync / voice (priority 3–5)

Base `4fb71ac5` (as assigned), apps/mobile only, flags off, no push.
Actual code, not checklist; gated items remain gated.

- **P17 SecureRecordStore** (`lib/core/production_p17.dart`): records
  wrapped via native Keystore channel before ordinary storage; ordinary
  storage holds opaque blobs only; wrap failure throws, never plaintext;
  account-scoped purge; honest label (reviewed DB engine not active yet).
- **P18 MlsBindingGate**: activation requires reviewed library + interop
  vectors + Keystore custody + independent review; synthetic never qualifies.
- **P19 OfflineSyncPlanner**: offline wait, gap refetch before send,
  dedupe + stable order; queued never labelled delivered.
- **P20 Voice**: real Kotlin MediaRecorder channel `adda/voice`
  (app-private cache, AAC, ≤120 s, permission re-checked native-side,
  RECORD_AUDIO injected by prepare.sh) + Dart consent/bounds controller.
  Bytes stay on device; no upload/encryption claim.

Limits: Kotlin compile/on-device unverified (no Android SDK/Java here);
no reviewed MLS/SQLCipher, media transport, FCM dispatch or two-phone claim.
