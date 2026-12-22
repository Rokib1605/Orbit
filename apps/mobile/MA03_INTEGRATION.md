# MA03 Integration — account & device experience

Android-side A03 work lives in `lib/m04/account.dart`, wired from
Profile ("Account & devices") and Settings (Linked devices /
Account management). This snapshot has no `android/` folder, so
the platform pieces below are exact specs for whoever owns the
Android shell — nothing here claims they already exist.

## Security boundaries (do not weaken)

- Mock sign-in is labelled **"Preview sign-in — not verified
  identity"** everywhere it appears. `MockAuthAdapter` is not
  authentication.
- Verified provider (`VerifiedProviderGateway`), passkeys
  (`PasskeyGateway`) and recovery are interfaces + labelled UI
  behind `AccountFlags` (all default off). The bundled adapters
  fail honestly; no fake verified/passkey/recovery success.
- `FakeDeviceProofProvider` is deterministic synthetic hashing
  for tests/preview — not ECDSA, not Keystore, not
  hardware-backed. `PlatformChannelDeviceProofProvider` fails
  with `DeviceProofUnavailable` until the native side exists.
- Second-device approval follows `docs/ADDA_DEVICE_APPROVAL.md`
  exactly: 5-minute deadline from the original request,
  single-use handle/callback, only the opaque request id shown
  as QR/manual code, claim challenge stays on the new device,
  distinct approve/deny challenges, fingerprint comparison +
  explicit consent before Approve enables, claim exactly once,
  fail closed on wrong account/key, expiry, denial, replay.
- Synthetic data only; base64 is not encryption; never send or
  log private keys, tokens or callback data.

## Android App Links (manifest spec)

Dart side: `AddaDeepLink.parse` accepts
`https://adda.app/invite/<code>` and
`https://adda.app/enroll/<opaque-id>` (optional `?exp=<epoch
seconds>`) plus `adda://` equivalents; it rejects foreign hosts,
malformed codes/expiry and any link carrying sensitive keys
(token/challenge/spki/handle/callback/signature/…). Routing:
invite → invite flow, enrollment → trusted-device review,
expired/invalid → honest error state.

Native side still required (owner: Android shell / ChatGPT):

1. Register the real domain (placeholder `adda.app` above),
   publish `/.well-known/assetlinks.json` with the release
   signing-cert SHA-256 fingerprint.
2. `AndroidManifest.xml` on the main activity:

```xml
<intent-filter android:autoVerify="true">
  <action android:name="android.intent.action.VIEW"/>
  <category android:name="android.intent.category.DEFAULT"/>
  <category android:name="android.intent.category.BROWSABLE"/>
  <data android:scheme="https" android:host="adda.app"
        android:pathPrefix="/invite"/>
  <data android:scheme="https" android:host="adda.app"
        android:pathPrefix="/enroll"/>
</intent-filter>
```

3. Forward the incoming `Uri` to Dart (platform channel or a
   reviewed deep-link plugin) and feed it to
   `AddaDeepLink.parse`; verify on a physical device that
   verified links open the app and unverified ones do not claim
   verification.

## Android Keystore device proof (native spec)

Channel `adda/device_proof` (see
`PlatformChannelDeviceProofProvider`):

- `generateKey` → `{spki: <base64url canonical P-256 DER SPKI>,
  hardwareBacked: <bool>}`. Generate an EC P-256 key in
  Android Keystore (`KeyGenParameterSpec`, purpose SIGN,
  digest SHA-256; StrongBox when available, report honestly
  when not). User-presence/biometric binding is a release-gate
  decision, not assumed.
- `sign` `{challenge: <exact UTF-8 string>}` →
  `{signature: <base64url DER ECDSA-SHA256 signature>}`.
- Private key material must never leave Keystore, be sent to a
  server, or be logged. Key invalidation (lock-screen change,
  biometric enrollment change) must surface as an error that
  starts a new ceremony, not a silent fallback.

Kotlin sketch (for the shell owner; not compiled here):

```kotlin
val spec = KeyGenParameterSpec.Builder(
    "adda-device-proof",
    KeyProperties.PURPOSE_SIGN,
).setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
 .setDigests(KeyProperties.DIGEST_SHA256)
 .build()
val gen = KeyPairGenerator.getInstance(
    KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
gen.initialize(spec)
val pair = gen.generateKeyPair()
val spki = Base64.encodeToString(
    pair.public.encoded, Base64.URL_SAFE or Base64.NO_WRAP)
// sign: Signature.getInstance("SHA256withECDSA") with the
// Keystore private key over challenge.toByteArray(UTF_8)
```

## Enrollment transport

`EnrollmentTransport` mirrors the synthetic lab ops
(begin/request_approval/review/decide/claim) one-to-one, so a
real adapter is a thin HTTP client for
`POST /v1/enrollment-lab` in fixture mode. Production needs
Muse 1 / ChatGPT to provide:

1. A public, rate-limited, schema-validated approval transport
   (the lab listener is loopback/fixture only; pending state is
   process-local today).
2. Candidate-SPKI conveyance for `review(access, id, spki)`:
   the QR/manual code may only carry the opaque id, so either
   an authenticated lookup by id must return the candidate SPKI
   + fingerprint, or the SPKI must travel out-of-band. The
   synthetic UI reads it from the fake transport registry and
   documents this gap.
3. Verified OIDC provider configuration (client id, redirect
   App Link, PKCE) and physical-device testing; the current UI
   simulates the redirect callback in the synthetic flow only.
4. Session/device list + revoke ops in `network_dart`
   (typed): `sessions`, `revoke_session`, `revoke_device`,
   account-switch semantics. Android currently models these in
   `SessionController` with synthetic seed data; revocation
   already clears DraftVault + sensitive in-memory state and
   returns to a signed-out/revoked state.
5. Passkey platform support (Credential Manager) behind the
   existing flag, and a reviewed lost-all-devices recovery
   policy that cannot bypass device approval.

## QR rendering/scanning

`QrPlaceholder` is a deterministic non-scannable placeholder;
manual code entry is the working path. Real QR encode/scan
needs a reviewed plugin/dependency decision (none added here).
Only the opaque request id may ever be encoded.
