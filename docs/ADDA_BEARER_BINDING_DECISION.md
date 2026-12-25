# A11 bearer-token binding — decision (REV-04, 2026-12-26)

Status: **decided, not implemented.** No silent weakening; current
bearer behaviour is unchanged until the gates below pass.

## Threat model

Access tokens are 32-byte random bearer secrets, stored hashed,
10-minute lifetime, bound server-side to one account+device+
session family (24 h), revoked with the device, and re-resolved
inside every transaction. A stolen access token is usable from
any network location until expiry/revocation. Refresh tokens are
single-use rotating with reuse detection (family invalidation +
audit). The residual risk A11 targets is token theft from device
storage/logs/proxies, not guessing (256-bit) or replay after
rotation.

## Options

1. **DPoP (RFC 9449) proof-of-possession** — per-request signed
   proof with the device key. Strongest binding; needs client
   key custody (Android Keystore contract already drafted),
   server verify + nonce/replay cache, clock-skew policy, and a
   migration path for existing sessions. Cost: every RPC gains a
   signature verify; failure modes must not lock out low-end
   phones with skewed clocks.
2. **mTLS client certificates** — transport binding; poor fit for
   mobile networks, certificate lifecycle on entry-level Android,
   and our single-host staging topology.
3. **IP/ASN binding** — rejected: mobile carrier NAT churn in
   Bangladesh makes this a lockout generator; IP is also personal
   data we deliberately do not store.
4. **Shorter access lifetime + refresh rotation only** — already
   in place (10 min). Further shortening trades battery/data for
   marginal gain.

## Decision

Adopt **DPoP as the target design**, gated on: (a) real IdP
(Zitadel) issuing tokens, (b) Android Keystore device-key
ceremony shipped by Muse 2 with two-phone evidence, (c) CP02
security review of the verify/replay design. Until then: bearer
tokens stay lab/synthetic-gated (core content hard-off in
production, synthetic-ack in staging), session families capped
at 5 per device (REV-04 A10), security audit trail on
issue/reuse/revoke/logout_all (REV-04 A12). No flag-gated partial
DPoP: a half-bound token path that silently falls back to bearer
would be a weakening disguised as hardening.

## Non-goals

No custom crypto, no biometrics, no device fingerprinting, no
IP-based risk scoring.
