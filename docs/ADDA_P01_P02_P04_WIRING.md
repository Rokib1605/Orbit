# P01/P02/P04 wiring prep (AUTONOMOUS-NEXT2-B, 2026-12-27)

Synthetic, flag-off, 0/56 promoted. Nothing here enables a gate,
wires a worker/route, or claims production/auth/crypto/capacity.
Integrator = whoever lands this on the exact integration tree;
Muse 2 = Android (`apps/mobile`, not touched here).

## What changed in code

1. **Real P04 flags** (`services/network/flags.mjs`,
   `config.mjs`): `p04_outbox`, `p04_vault`,
   `p04_attachment_bytes` are now known `ADDA_FLAGS` tokens, no
   RPC ops. Default OFF in every mode incl. lab (not prototypes);
   opt-in lab, or staging only with `ADDA_SYNTHETIC_DATA=1`;
   production/unknown forced OFF in `flags.mjs` and explicit
   `:on` startup-refused in `config.mjs` (production, and
   staging without ack) — same pattern as `oidc_ceremony`.
   Closes the residual "P04 flags informational, wiring must gate
   on a real flag". `P04_*_FLAGS` frozen-false constants remain
   as prototype markers; the real gate is the flag token.
2. **P04 construction gate** (`prod-b-p04/src/
   p04-wiring.synthetic.mjs`): `constructP04(kind, flags, opts)`
   / `p04Enabled(kind, flags, opts)`, kind
   `outbox|vault|attachmentBytes`. Refuses (`p04_flag_off`)
   unless `flags.enabled(name) === true` exactly (truthy/
   throwing/missing refuse, mirroring http ceremony check) AND
   mode is lab or staging+ack. Constructors re-assert synthetic
   mode. Integrator must re-probe per worker tick / request;
   flag flip off stops new work, in-flight leases settle via
   existing fencing.
3. **P01 token/JWKS timeout** (`services/identity/idp-fetch.mjs`,
   wired in `provider.mjs`): discovery already had timeout +
   breaker (`discovery-guard.mjs`, verified present). The gap
   was post-discovery: `customFetch` reset to unbounded plain
   fetch, so token exchange + JWKS inside
   `authorizationCodeGrant()` could hang `finish()` forever.
   Now each post-discovery fetch has its own 5 s deadline
   (`options.idpFetchTimeoutMs`, integer 100..60_000, validated
   eagerly, no disable value), caller signal merged. No retry,
   no breaker on token exchange: the code is single-use and may
   already be consumed; fail fast generic, user restarts
   ceremony. Fixture path untouched (no network).

## Integrator wiring checklist (exact order, rollback each step)

Do not reorder 1–3; each step is independently revertible and
flag-off behaviour must stay byte-identical to today.

1. Land `flags.mjs` + `config.mjs` + tests. Verify: default
   snapshot all three `false`; `ADDA_FLAGS=p04_outbox:on` in
   production/staging-no-ack refuses startup. Rollback: revert;
   no data touched.
2. Land `idp-fetch.mjs` + `provider.mjs` + tests. Verify mock-IdP
   ceremony suite green; hung token endpoint fails ≤ deadline.
   Rollback: revert (restores unbounded fetch — known gap).
3. Land `p04-wiring.synthetic.mjs` + tests (still unwired).
   Rollback: delete file.
4. ONLY with owner inputs (below) + ChatGPT/owner promotion:
   rename draft migrations 030/031/032 to the next free numbers
   after `030-rev07.sql` (draft numbers collide — do not reuse),
   add to `database.mjs files[]` in order outbox→vault→bytes,
   run real-PG ≥2-connection contention suite (SKIP LOCKED
   disjoint claims, vault register-vs-retire, fan-out lock,
   fetch-budget parallel ranges, lock-order outbox→token→
   pending pinned). Rollback before any flag-on: remove from
   `files[]`; after flag-on, forward-fix only (tables may hold
   rows) — flag off first, drain leases, then decide.
5. Wire producers/worker/byte routes behind `constructP04` +
   per-tick `p04Enabled` re-probe, staging+ack synthetic first.
   Byte routes: principal from session resolve only, exact-field
   bodies, octet-stream/nosniff/no-store, range ≤8 MiB, budget
   charged before bytes. Rollback: flag off (routes 404 like
   ceremony flag-off), worker stops claiming; rows expire/sweep.
6. P01 real tenant: set `ADDA_IDP`, issuer/client/secret,
   `ADDA_APP_LINK_HOST`, redirect; enable `oidc_ceremony` in
   staging+ack first; trusted-proxy edge per contract below.
   Rollback: flag off → ceremony routes 404; sessions already
   issued remain governed by existing revocation.
7. P02: `a05` stays off until Day-1 runbook below passes +
   audit gate. No step here enables it.

## Trusted-proxy edge contract (P01, already coded, pin at wiring)

- App binds loopback only; TLS edge is the only ingress.
- Edge MUST strip client-supplied `X-Forwarded-For`,
  `Forwarded`, `X-Real-IP` and set XFF to the real client IP
  (append is tolerated: right-to-left walk ignores spoofed
  prefix, but strip-and-set is the contract).
- `ADDA_TRUSTED_PROXIES` = exact edge IPs only (no CIDR);
  empty = trust nobody (socket peer is source, shared bucket).
- Only XFF honoured; malformed/over-long (>8) chain falls back
  to socket peer, never partial parse. IPv6 canonicalised
  (RFC 5952, mapped→v4) so one client = one bucket.
- Caveat: trusting loopback lets any local process assert XFF;
  acceptable only while local processes are trusted.
- Per-client rate limiting still belongs at the edge; app
  buckets (60/min/source, 600/min global ceremony) are backstop.
- Acceptance: spoofed XFF direct-to-app ignored; via edge,
  two clients get separate buckets; edge-down = ceremony 404/
  refused, never direct exposure.

## Muse 2 client contracts (build flag-off; hide/label preview)

### P01 ceremony (existing routes, flag `oidc_ceremony`)
All POST, exact fields only, flag-off = `404 not_found`
(indistinguishable from unknown path — client shows "sign-in
unavailable", never retries in a loop).
- `POST /v1/enrollment/begin` `{spki}` (122-char b64url P-256
  SPKI DER per http.mjs; handle/id are 43-char tokens) → `{url, handle,
  challenge}`. Open `url` in Custom Tab / App Link flow only;
  never WebView. Handle/challenge are single-ceremony, short
  lived; do not persist beyond the attempt.
- `POST /v1/enrollment/finish` `{handle, callback, signature}`
  → session material per enrollment contract. Callback is the
  full App Link URL; signature proves device key possession.
  Single-use: any failure (incl. `discovery_unavailable`,
  timeout, `429 rate_limited`) burns the attempt — restart at
  begin, never re-post finish. Backoff on 429 (≥60 s).
- Device approval: `request-approval {handle, callback,
  signature}`, `review {id, spki}` + `decide {id, handle,
  approve, signature}` (bearer-authenticated, existing device),
  `claim {id, signature}` (new device). Approval deadline
  ≤300 s; expired = restart, generic error, no existence leak.
- Offline: ceremony needs network end-to-end; queue nothing,
  store no code/verifier/state on disk; process death mid-
  ceremony = restart. Identity is (iss, sub), never email;
  client never sees IdP tokens.

### P04 push + attachment bytes (future routes, flags above)
- `push_register` (a07 today) unchanged: `{provider, token}` →
  `{provider, registered:true}`. Registration ≠ delivery; UI
  must not promise notifications. Token rotation: re-register,
  server fences in-flight claims (`token_rotated` internal).
  Wake-up payloads only (kind + collapse key), never content;
  on wake, sync over authenticated channel. Duplicate wake-ups
  are normal (at-least-once): dedupe by sync cursor, not push.
- Attachment bytes (when `p04_attachment_bytes` promoted):
  reserve/complete manifest flow unchanged (sha256 required);
  grant redeem returns a short-lived fetch token, NEVER
  `blobRef` as capability (client must not treat blobRef as
  fetchable). Fetch: bearer session + fetch token, `Range`
  ≤8 MiB/call, total budget = size + resume slack; 403/404
  generic on revoke/roster-change mid-download — stop, do not
  retry ranges; re-grant only via fresh redeem. Ciphertext
  only; decrypt client-side; verify sha256 before use.
  Response-lost redeem replay (≤60 s, same device) returns the
  identical token; client may retry redeem once on network
  loss, never in a loop.
- Offline: uploads/downloads resumable only within budget/
  expiry; expired grant/fetch token = restart from grant, not
  range retry. Push token unregister on logout/device revoke.

### P02 Android FFI boundary (contract only, no code yet)
- Native OpenMLS behind a narrow Dart FFI surface; Dart never
  handles raw group secrets. Ops mirror a05 RPC names
  (key-package register/claim/status, group create, commit,
  state, welcome queue/claim, commit fetch) with opaque blobs.
- Errors: single generic `unavailable` to UI; detailed codes
  stay in local logs without key material. Offline: queue
  commits/welcomes durably, epoch monotonic, fork = fail
  closed + resync, never merge silently.
- Acceptance before any a05 client flag: vectors + add/remove/
  rejoin + offline commit fetch on a real device, keystore-
  backed storage (ADDA_KEYSTORE_CONTRACT), no plaintext
  fallback path in the build.

## P02 Day-1 verification runbook (when cargo/owner inputs land)

1. Pin OpenMLS version + `Cargo.lock`; record source + licence;
   verify pin against upstream release (currently unverified).
2. `cargo test --locked` in spike crate; interop vectors must
   actually run (workflow `docs/staging/openmls-spike.
   workflow.yml` is patch-ready, owner installs; fail-closed
   until `spikes/openmls/Cargo.toml` exists).
3. `cargo audit` clean or waived in writing; no `|| true`
   silence at promotion time.
4. Add/remove/rejoin, welcome claim race, offline commit fetch
   against existing a05 coordination ops in lab only.
5. External crypto review gate; then staging+ack, then owner
   promotion decision. `a05` off in production throughout.

## Owner-input blockers (exact)

- P01: Zitadel tenant + domain, OIDC client/secret, App Links
  host + assetlinks, edge host/IP for trusted proxies,
  registration policy.
- P02: cargo/Rust toolchain or CI workflow install, OpenMLS pin
  verification, external crypto audit, Android FFI build owner.
- P04: FCM/APNs credentials, KMS/HSM for vault keys, object-
  store provider/bucket, fetch-secret management/rotation,
  TTL/shed/replay/grace/slack policy numbers, real-PG host for
  ≥2-connection contention proof, two-phone acceptance.
- All: exact-tree integration + CI/APK readback, ChatGPT final
  review, merge-main owner gate. No gate enabled by this prep.
