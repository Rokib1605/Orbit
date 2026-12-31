# Native Keystore + auth/App Links (priority 1–2, flags off)

Actual native implementation, not a checklist. Kotlin sources
live in `tool/android_native/` and are injected into the
generated `android/` shell by `tool/prepare.sh` on every run
(the shell is not committed). Channels:

- `adda/secure_vault` — AES-256-GCM Android Keystore
  wrap/unwrap/deleteKey, alias allowlist `adda-(vault|mls)-*`,
  blob `base64url(iv).base64url(ciphertext)`, bounded error
  codes only (`key_invalidated`, `vault_error`, …), no
  plaintext fallback. Existing Dart vault/MLS stores now have
  a real native side; `isKeystoreBacked` still flips only
  after a successful native wrap/unwrap in-process.
- `adda/device_proof` — EC P-256 Keystore key
  (`adda-device-proof-v1`), SPKI + `hardwareBacked` from
  KeyInfo, `SHA256withECDSA` DER signatures matching the
  Dart canonical-shape validators.
- `adda/biometric` — framework BiometricPrompt (API 28+,
  BIOMETRIC_WEAK); older devices report unavailable and
  authenticate returns false, never a fake unlock.
  `USE_BIOMETRIC` permission injected by prepare.sh.
- `adda/app_links` — launching intent delivered once via
  `initialLink`, later VIEW intents via `onLink`.
  Dart `AuthCallbackController` (lib/core/app_links.dart)
  validates host/path/state fail-closed, single-use state,
  code exposed only on a fully valid callback, raw links
  never stored/logged.

App Link intent-filter is injected only when
`ADDA_APP_LINK_HOST` is set to a bare hostname at prepare
time; no placeholder host ships. Muse 1 must serve
`/.well-known/assetlinks.json` for that host and provide the
real IdP issuer/client config before sign-in can activate —
until then the controller rejects every link.

Not verified here: Kotlin compilation and on-device
Keystore/biometric behaviour (no Android SDK/Java in this
workspace) — CI emulator/APK build is the first compile
proof, two-phone acceptance still owed. No production
auth, MLS, media, FCM or WebRTC claim.
