# Adda device-key / Keystore contract (Muse 1, 2026-12-26)

Verified against `services/network/enrollment.mjs`,
`services/network/device-approval.mjs`, `services/network/sessions.mjs`
and Muse 2's MA36 proposal. **Ceremony-only: there are no production
device-key RPC ops yet.** Do not invent client ops beyond this doc.

## What exists today

- Device key: P-256 ECDSA. Client sends canonical DER SPKI
  (base64url, 122 chars, uncompressed point); server re-exports and
  requires byte equality (`enrollment.mjs`, `device-approval.mjs`).
- `keyThumbprint` (devices list, MLS credential binding) is the
  **RFC 7638 JWK thumbprint** (SHA-256, base64url, 43 chars) of the
  public key — NOT SHA-256 of the SPKI. Clients must not compute or
  compare an SPKI hash against it.
- Binding happens only inside ceremonies, never a standalone op:
  - First enrollment: OIDC authorization-code + PKCE, challenge
    `ORBIT-device-v1.<nonce>.<thumbprint>.<state>` signed by the
    device key; handle burned on every attempt, 5-minute deadline.
  - New device on existing account: recent OIDC proof, then an
    existing device reviews (`ADDA-device-approve-v1.…` /
    `ADDA-device-deny-v1.…` signed by the approver key, same
    account, thumbprint-matched) and the new device claims
    (`ADDA-device-claim-v1.…`, single-use even on failure).
  - Registration is closed by default outside lab
    (`ADDA_REGISTRATION`, REV-03 A4); device cap 10/account (A10);
    last active device cannot be revoked (`last_device`, A3).
- Sessions are bearer tokens after enrollment (access ~10 min,
  refresh family 24 h, rotation + reuse detection). Refresh token
  storage in Keystore-wrapped storage is a client requirement;
  access token memory-only.
- MLS key packages must carry `credentialThumbprint` equal to the
  enrolled thumbprint (C1); claim results return it for client
  verification against the package's internal credential.

## Explicitly not production yet

- No `device_key_register` / `device_proof_challenge` /
  `device_proof_verify` ops. Muse 2's proposed shapes are noted
  for the future step-up design, not implemented or promised.
- No per-RPC or refresh proof-of-possession; stolen-refresh risk
  is accepted until the A11 design decision (bind rotation to
  device-key signature vs shorter family + telemetry).
- No key rotation op: re-registering a thumbprint is rejected;
  a new key means a new device via approval ceremony. Sessions
  bound to a revoked device die on next resolve/refresh.
- Android Keystore attestation chain: out of scope for v1.
  `isHardwareBacked` is client self-assertion, never server proof;
  UI must not claim hardware-backed security from it.
- Recovery ceremony does not exist yet; that is why last-device
  revocation is refused. Recovery design is a pilot gate.

## Future step-up contract (needs design + review before code)

Candidates for device-key step-up signature: `device_revoke`,
`logout_all`, MLS key-package register, recovery. Any such op
must specify: domain-separated challenge format, nonce length,
expiry, single-use, error codes (unknown device / expired /
reused / bad signature / rotated key), challenge-issuance rate
limits, and rotation semantics. Until published here, clients
keep the `DeviceProofProvider` seam and label fakes not-Keystore.
