# MA15 — Secure Android storage: boundaries and native spec

Contract source: `docs/ADDA_AUTH_ARCHITECTURE.md` +
`docs/SECURITY_AUDIT.md` on `muse/adda-backend-next`
(head `c5a8894ba2` at fetch time). Backend: access token
10 min, refresh family 24 h absolute, rotation with reuse
detection, tokens hashed at rest server-side. Android contract:
P-256 device key in Android Keystore; **store the refresh
token only in Keystore-wrapped storage**.

## What is protected, and how

| Data | At rest | Notes |
| --- | --- | --- |
| Refresh token | Keystore-wrapped blob only (`KeystoreWrappedSecretVault`) | Never plaintext SharedPreferences/logs; native side pending, fails honestly |
| Access token | Memory only | 10-minute lifetime; cleared on logout/revocation/expiry |
| Device identity key | Android Keystore P-256 (native pending) | Private key never leaves Keystore |
| Local inbox/drafts/outbox | Ordinary app-private storage, **synthetic data only** | Not encrypted at rest until reviewed CP02/MLS (MA16) |
| Media cache | App-private, TTL-pruned (`ExpiringCache`) | Synthetic until encrypted media lands |
| Appearance/onboarding prefs | SharedPreferences | Non-sensitive only; `SecretGuardBackend` refuses secret-shaped writes to ordinary storage |

## Lifecycle

- **Backgrounding:** app lock (off by default, unreviewed) can
  hide the interface after a timeout and require
  biometric/device-credential unlock. It is not encryption.
- **Logout:** refresh token, account namespace, cache and
  drafts for that account are wiped (`SecureCleanup`); other
  accounts untouched.
- **Session/device revocation:** same wipe; device revocation
  wipes every account's vault entries on the device.
- **Key invalidation** (e.g. lock-screen change): wrapped data
  is unrecoverable; wipe and re-enroll. Never plaintext fallback.
- **Recovery:** the server cannot recover device keys;
  encrypted history is not restored by account recovery.
- **Compromised/rooted device:** outside this protection model.
  No perfect protection is promised.

## Native spec (no `android/` shell in this snapshot)

Channels (Dart side implemented, fail-honest until native lands):

- `adda/secure_vault`: `wrap{alias,plaintext} -> wrapped`,
  `unwrap{alias,wrapped} -> plaintext`,
  `deleteKey{alias}`. AES-256-GCM key in Android Keystore
  (`KeyGenParameterSpec`, StrongBox when available, report
  honestly when not), IV prepended to ciphertext, base64url
  blob. `key_invalidated` platform error on
  `KeyPermanentlyInvalidatedException`.
- `adda/secure_keys` (MA04): account key create/has/delete.
- `adda/biometric`: `availability`, `authenticate{reason}`
  via BiometricPrompt with device-credential fallback;
  never report success without a real prompt result.
- Manifest: `USE_BIOMETRIC`; no storage permissions.
  `android:allowBackup=false` for vault blobs, or backup rules
  excluding them — wrapped blobs are useless on another device
  but must not be restored into a different Keystore.

Physical-device verification required: Keystore wrap/unwrap,
lock-screen-change invalidation, biometric enrolment states,
backup/restore behaviour, logout/revocation wipe inspection.
