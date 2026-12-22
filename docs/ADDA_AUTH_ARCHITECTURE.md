# Adda authentication architecture (MB02)

Status: signed device approval + OIDC enrollment are implemented and
fixture-tested (see `ADDA_DEVICE_APPROVAL.md`, enrollment tests).
**No real identity provider is configured and no real-provider
verification has been simulated or claimed.** Provider selection and
credentials are owner decisions; this document is the integration
contract for when they exist.

## Verified identity-provider configuration

- Config is fail-closed (`services/network/config.mjs`): outside lab,
  `OIDC_ISSUER` (https), `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` are
  required at startup.
- Flow: authorization code + PKCE S256, state, nonce, ID-token
  signature/issuer/audience checks, verified-email requirement,
  exact redirect URI allow-list (Android App Links domain to be
  verified by Muse 2 with `assetlinks.json`).
- Account identity is `(issuer, subject)`; email is never an identity
  key. Provider account linking requires a fresh verified ceremony,
  never silent merge by email.
- First device: OIDC + P-256 device-key possession binds account,
  device and session atomically; racing first devices cannot both
  enroll (tested). Later devices: signed approval from an existing
  trusted device + signed one-time claim (tested, incl. denial,
  expiry, restart, logout/revocation of approver, parallel requests).

## Sessions and devices

- Access token 10 min, refresh family 24 h absolute, rotation with
  reuse detection killing the family (parallel-rotation tested in
  `test/session-concurrency.test.mjs`).
- Device list/rename/revoke are account-isolated; revocation
  invalidates every session on that device and now also queues MLS
  rekeys + suspends affected groups (MB01).
- Android contract for Muse 2: P-256 key in Android Keystore
  (StrongBox where available), sign challenges exactly as specified
  in `ADDA_DEVICE_APPROVAL.md`, show fingerprint comparison + explicit
  consent, store refresh token only in Keystore-wrapped storage.

## Passkeys and account recovery (architecture, not implemented)

- Passkeys (WebAuthn) as an additional authenticator bound to the
  account, user verification required; a synced passkey is one
  credential, not a device — MLS leaf/device tracking stays separate.
- Recovery is a reviewed ceremony, independent of device approval:
  recovery code issued at enrollment (hashed at rest, single-use),
  cooling-off period with notification to existing devices, and
  mandatory MLS rekey + history-access warning after recovery.
  No email-only or SMS-only reset.
- Lost-all-devices recovery must never silently restore message
  history keys; new device starts with new MLS leaves.

## Blockers

Real provider selection/credentials, verified App Links domain,
physical-device Keystore proof, passkey implementation, recovery
ceremony review. Independent backend work continues without them.
