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
- REV-05 (2026-12-26): ceremony proven against a local mock IdP
  (`services/network/test/oidc-mock.test.mjs`, 3/3): discovery +
  JWKS + auth-code/PKCE S256, RS256 id_token, (iss,sub) binding;
  fails closed on forged state/nonce, wrong verifier, expired
  token, wrong aud/iss, unverified email, unlisted signing key,
  code reuse and wrong client secret. Plain-HTTP loopback seam
  (`ADDA_OIDC_ALLOW_HTTP_LOOPBACK=1`) is lab/test-only:
  `loadConfig` refuses it in staging/production and the provider
  re-checks loopback + non-deployed mode. Real Zitadel tenant,
  domain/App Links and credentials remain owner inputs; this
  proves the client ceremony, not a deployed IdP.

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
- REV-05 re-verify (2026-12-26): spike workflow patch-ready file
  still at `docs/staging/openmls-spike.workflow.yml` (App cannot
  push workflows; owner/Muse 2 commits it), a05 still off and
  config-refused in deployed modes, no Rust toolchain appeared on
  this machine. Exit criteria unchanged; no spike result claimed.

## Staging / audit status (labelled, not claimed)
- Docker absent here: compose file YAML-verified only, run
  unverified. Needs owner staging host to verify.
- `npm audit` retry 2026-12-25: registry policy 403
  (`policy_denied`); dependency vulnerability status remains
  UNVERIFIED, not clean. CI workflow handover includes audit step.

## REV-03 review verdicts adopted (2026-12-25)
- No real-content pilot until X1 core gate (now in code) + real
  IdP ceremony + MLS library/CP02. Production core ops hard-off.
- Registration closed by default outside lab (A4); owner chooses
  open/allowlist explicitly. Last-device revoke refused until a
  recovery ceremony exists (A3) — recovery design is a pilot gate.
- Attachment byte endpoint still gated on C3 remainder (server-
  namespaced refs, signed-URL redeem, verified size) + object
  store provider. Push dispatch still gated on C4 sealed token
  vault + provider credentials; hashed tokens cannot dispatch.
