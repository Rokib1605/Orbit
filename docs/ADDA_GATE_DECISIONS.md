# Adda gate decisions (Muse 1 project head, 2026-12-25)

Decisions made under owner full permission; owner-supplied inputs
still required where marked. Nothing here is deployed or purchased.

## Identity provider: Zitadel primary, Logto fallback
- Zitadel (self-hosted, OIDC + passkeys/WebAuthn, MFA) fits the
  existing OIDC+PKCE contract (`OIDC_ISSUER/CLIENT_ID/SECRET/
  REDIRECT_URI` already fail-closed in config) and the
  passkey-first, no-SMS-cost direction for ~500 users in Bangladesh.
- Logto remains fallback if phone-OTP-first onboarding is chosen;
  that path needs an SMS provider + budget (owner input).
- Local config template: point staging env at a disposable Zitadel
  instance; enrollment ceremony stays unwired until owner supplies
  issuer domain, client credentials and App Links domain. No fake
  IdP is shipped; fixture identity remains lab-only.

## MLS/OpenMLS spike plan (flag a05 stays off)
- Toolchain check 2026-12-25: no Rust/cargo, Docker or Flutter on
  Muse 1 machine, so the spike runs on CI or Muse 2 machine.
- Spike: OpenMLS (MIT, audited) via Rust FFI for Android + WASM for
  web lab; ciphersuite 0x0001 pinned already; test vectors,
  add/remove/rejoin, offline commit fetch against existing
  coordination ops (REV-02 caps/authority/grace above).
- Exit criteria before a05 can leave lab: interop vectors pass,
  device-removal + epoch tests on two physical phones, secure local
  store design reviewed, supply-chain pinning of the Dart/FFI
  binding. Until then real messaging stays disabled.

## Staging / audit status (labelled, not claimed)
- Docker absent here: compose file YAML-verified only, run
  unverified. Needs owner staging host to verify.
- `npm audit` retry 2026-12-25: registry policy 403
  (`policy_denied`); dependency vulnerability status remains
  UNVERIFIED, not clean. CI workflow handover includes audit step.
