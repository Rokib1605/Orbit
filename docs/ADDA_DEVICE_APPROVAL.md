# Adda — A03 signed device approval (internal checkpoint)

Status: implemented and fixture-tested, including synthetic loopback HTTP; **not a public enrollment API**.
The existing OIDC + P-256 ceremony still creates the first device or signs
in an already bound, active device. A second key on an existing account
requires a separate ceremony. No real provider credentials or hardware
attestation have been supplied.

## Internal contract

Instantiate one enrollment service per process using
`enrollment(database, {env, clock, fixture})`. The five-minute deadline
begins at the original enrollment request. Use only synthetic profiles in
fixture mode.

1. New device generates its own canonical P-256 DER SPKI, encoded base64url.
   `begin(spki, sample?)` returns the external-browser URL, a private handle,
   and a signing challenge. The sample value is fixture-only.
2. After a matching, verified OIDC redirect, sign the exact UTF-8 challenge
   with ECDSA SHA-256 and encode the DER signature as base64url.
   `requestDeviceApproval(handle, callback, signature)` returns
   `{id, claimChallenge, expiresAt}`. The callback and original handle are
   single-use. Only the opaque random id may be displayed as a QR code.
   Keep the claim challenge on the new device.
3. An existing trusted device signed in to the same account calls
   `reviewDevice(access, id, spki)`. It receives a review handle,
   candidate fingerprint, distinct approve/deny signing challenges and
   expiry. The UI must compare the displayed fingerprint on both devices
   and request explicit consent. Re-review invalidates the previous handle.
4. `decideDevice(access, id, handle, approve, signature)` uses the original
   approving session and its bound key. Sign the exact corresponding
   challenge; approval does not create an account, key or session.
5. New device calls `claimDevice(id, signature)` with its own signed
   claim challenge. Only a valid approved request can be used, once.
   The transaction checks the consenting session, account and active key,
   then binds the new device and issues normal session tokens atomically.

Wrong-account approvals, wrong keys, expired/denied/replayed requests,
revoked devices, signed-out approvers, duplicate candidate keys and
concurrent claims fail closed. A failed valid claim requires a new
ceremony rather than silently retrying credentials. A first registration
and its session issuance now share a transaction too.

## Boundaries and next integration

- Pending challenges are process-local, not durable or shared across
  replicas, capped at 256 and removed at expiry or restart. Route limits,
  request schema/size validation, shared state and operational monitoring
  must be evaluated before a public transport is enabled.
- An OIDC session and software possession test are not evidence of hardware
  protection or user presence. Android verified App Links, platform Keystore
  generation/signing, user-presence consent and actual provider testing
  remain release gates. Do not send the private key or log token/callback data.
- Lost-all-devices recovery needs a separately reviewed recovery policy.
  It must not bypass approval using an account identifier or mock OTP.
- This is server-account device trust, not an MLS credential or authenticated
  roster. Real conversations remain blocked until CP02 review and encrypted
  local storage are complete. Preserve separate local preview / USB modes.
- Run `node --test services/network/test/enrollment.test.mjs` from the
  repository root; the normal integration CI must also use real PostgreSQL.

No external environment, real identity, recovery provider or live account
has been configured by this checkpoint.

## Synthetic HTTP transport for Android integration testing

`createEnrollmentLab(database, {fixture: true, host: "127.0.0.1", port: 0})`
constructs an independent test listener; the normal network server does not
register it. The explicit fixture option is mandatory and non-loopback
binds are refused. The only route is POST `/v1/enrollment-lab`; use
`Content-Type: application/json` and `{version:1, op, data}`.

| op | Exact data keys | Bearer required |
| --- | --- | --- |
| begin | spki, sample | No |
| finish | handle, callback, signature | No |
| request_approval | handle, callback, signature | No |
| review | id, spki | Yes |
| decide | id, handle, approve, signature | Yes |
| claim | id, signature | No |

Success returns `{version:1,result}`, errors
`{version:1,error:{code}}`. Use one of the five fictional sample identities.
No browser-origin or wrong-host access, arbitrary provider, account id,
or extra fields are accepted; response bodies are not cacheable. Requests
are bounded to 12 KiB, eight in flight and 120 per minute per lab process.
These are rehearsal limits, not production abuse protection. The transport
test checks that tokens issued via the lab work in the existing network RPC
and revocation invalidates them. It does not expose any public listener,
change any Flutter screen or configure a real provider.
