# Adda production blockers — owner gates (B100-C, 2026-12-29)

Base: union515 (`b96-stage/union`, B98). **Production 48/100,
0/56 features production-promoted, all production flags OFF.**
This is the consolidated owner-gate list: nothing here is
deployed, purchased, or credentialed, and no gate below can be
cleared by code alone. Each blocker states the evidence needed
to clear it, who must unblock it, and what work can proceed in
parallel without faking the gate. Sources: `ADDA_GATE_DECISIONS.md`,
`ADDA_B85_B88_REPORT.md`, `ADDA_B89_B92_REPORT.md`,
`ADDA_B93_B95_REPORT.md`, `ADDA_B96_B98_REPORT.md`,
`ADDA_INTEGRATION_MATRIX.md`, `ADDA_OPENMLS_EVALUATION_B81.md`,
`LOAD_PLAN.md` / `ADDA_PERFORMANCE_RESULTS.md`.

## Summary table

| # | Blocker | Unblock owner | Blocks |
|---|---|---|---|
| 1 | Zitadel tenant + domain + App Links | Owner (domain/credentials) | Real auth, registration, pilot |
| 2 | OpenMLS integration + external audit | Owner (audit/workflow) + Muse 1/2 (spike) | `a05`, real messaging, E2EE claim |
| 3 | FCM/APNs credentials | Owner (Firebase/APNs project) | Real push dispatch |
| 4 | KMS / key custody | Owner (provider/account) | Sealed vault, backup encryption |
| 5 | Object-store provider | Owner (provider/credentials) | Real attachment bytes |
| 6 | TURN provider/host + secret | Owner (host/secret) | Real calls across NAT |
| 7 | Staging host | Owner (host/payment) | Docker/compose/Caddy/PG verification |
| 8 | Signing key / release identity | Owner (key custody) | Release APK/AAB |
| 9 | Two physical phones | Owner (devices + acceptance) | Device/E2EE/call acceptance |
| 10 | Docker host verification + DB TLS | Owner (host + certs/CA) | Compose app profile |
| 11 | `npm audit` 403 | Owner/CI (registry access) | Dependency vulnerability status |
| 12 | Workflow files (`.github/workflows/**`) | Owner (commit; App cannot push) | CI, OpenMLS spike, audit step |
| 13 | Merge to `main` | Owner + ChatGPT final review | Release line |

## 1. Zitadel identity provider, domain, App Links

- **Blocker:** Zitadel is the decided primary IdP (Logto fallback
  if phone-OTP-first, which would need an SMS provider + budget),
  but no tenant, issuer domain, client credentials, or App Links
  domain exist. Ceremony is proven only against a local mock IdP
  (REV-05, 3/3, fail-closed); fixture identity is lab-only.
  Registration stays closed by default outside lab; last-device
  revoke stays refused until a recovery ceremony exists.
- **Evidence needed:** disposable-then-real Zitadel instance with
  owner-supplied issuer/client/redirect values via secret files;
  verified App Links (`assetlinks.json` on the real domain);
  end-to-end sign-in/passkey/MFA ceremony on a physical phone;
  recovery-ceremony design reviewed before last-device revoke or
  open registration is enabled.
- **Unblock owner:** Owner — domain purchase/DNS, Zitadel hosting
  decision, credentials, open-vs-allowlist registration choice.
- **Can proceed meanwhile:** contract-first Android auth UI behind
  flags (Muse 2 P26), mock-IdP regression tests, config fail-closed
  hardening, recovery design doc. No fake IdP, no lab fixture in
  deployed modes.

## 2. OpenMLS integration and external crypto audit

- **Blocker:** OpenMLS is the primary candidate (mls-rs fallback),
  ciphersuite `0x0001` pinned, coordination ops implemented — but
  no library is integrated, no Rust compiled here (no cargo),
  no official Dart/JS binding assumed, flag `a05` OFF and
  config-refused in deployed modes. Real messaging stays disabled;
  no plaintext fallback, no invented crypto.
- **Evidence needed (all, in order):** pinned source + committed
  `Cargo.lock` built in Adda's own CI (no prebuilt binaries),
  audit step green without silencing; official MLS test vectors
  for `0x0001` pinned by commit + SHA-256 passing; add/remove/
  rejoin + offline commit fetch against coordination ops in lab;
  two-physical-phone device acceptance; keystore/secure-storage
  review; **external crypto review of Adda's integration** with
  findings fixed or waived in writing; supply-chain pinning
  (crates, lockfile, Action SHAs, binding source, vectors).
- **Unblock owner:** Owner — committing the spike workflow (see
  #12), commissioning/paying for external audit, phones (#9).
  Muse 1/2 own the spike and integration once CI exists.
- **Can proceed meanwhile:** coordination-op hardening, key-package
  lifecycle tests, Android MLS boundary UI behind `a05` OFF
  (Muse 2 P32), keystore design. Nothing may be labelled E2EE.

## 3. FCM / APNs push credentials

- **Blocker:** Notification retry/FCM error taxonomy, content-free
  dedup and vault rewrap are built against fake fetch; no Firebase
  project, FCM credentials, or APNs key exist, so no real dispatch.
  Hashed tokens cannot dispatch; sealed-vault dispatch is gated.
- **Evidence needed:** owner Firebase project + service credentials
  via secret files, APNs key if iOS is in scope, content-free push
  delivered to a physical phone (wakeup + coalesce + dedup proven),
  token rotation/unregister behaviour on device.
- **Unblock owner:** Owner — Firebase/APNs accounts and credentials.
- **Can proceed meanwhile:** preferences/muted UI, token-refresh
  client logic against contract, taxonomy tests (Muse 2 P30).
  Label push preview/unconfigured; never simulate delivery.

## 4. KMS / key custody

- **Blocker:** Vault rewrap/previous-key logic exists, but no KMS
  provider or key-custody decision; backup encryption-at-rest and
  sealed-token dispatch have nowhere production-grade to root keys.
- **Evidence needed:** chosen KMS (or documented self-hosted
  equivalent), key rotation/rewrap run proven, access policy +
  audit logging, restore-with-keys drill on staging.
- **Unblock owner:** Owner — provider account, billing, custody
  policy. Muse 1 integrates behind existing vault interfaces.
- **Can proceed meanwhile:** vault interface tests, rewrap drills
  with synthetic keys, backup-manifest/retention dry-runs (B98).
  No production secrets in synthetic vaults.

## 5. Object-store provider (attachments)

- **Blocker:** Streaming/resumable transport, 25 MiB cap, digest,
  grants/replay/revocation and orphan sweep are proven against a
  synthetic store only. No S3-compatible provider, bucket, or
  credentials; server-namespaced refs / signed-URL redeem /
  verified-size remainder (C3) needs the real store to close.
- **Evidence needed:** provider + bucket + least-privilege
  credentials via secret files; upload/download/resume/revoke and
  orphan-sweep proven against it; session-TTL vs long-upload
  behaviour decided and tested.
- **Unblock owner:** Owner — provider choice, account, billing,
  data-residency call.
- **Can proceed meanwhile:** Android resumable-upload UI against
  contract (Muse 2 P29), grant/replay adversarial tests, durable
  dispatch-queue design. Synthetic store stays lab-only.

## 6. TURN provider / host + secret (calls)

- **Blocker:** Signalling hardening and TURN mint grammar are
  built (B89–B92), but there is no coturn/TURN host, realm, or
  shared secret, no Android WebRTC media, and call state is
  in-memory only (restart loses live calls — pinned, documented).
  DTLS-SRTP is transport encryption, not verified E2EE.
- **Evidence needed:** TURN host + secret via secret files, ICE
  relay proven between two physical phones on different networks,
  Android SDP attribute set confirmed before enabling
  `b37_webrtc_hardening`, durable call-state design if required.
- **Unblock owner:** Owner — TURN hosting/payment, secret, phones.
  Muse 2 owns media/permissions/audio/PiP (P34–P36).
- **Can proceed meanwhile:** signalling-state UI, arbitration
  tests, ICE grammar tests. No working-call claim.

## 7. Staging host

- **Blocker:** No staging host/domain exists. Compose/Caddy/Docker
  artefacts are statically pinned templates; this VM has no
  Docker/Podman/Caddy, so image, compose, proxy and real-
  PostgreSQL behaviour are unverified runs, not evidence.
- **Evidence needed:** owner-provisioned host; `docker build`
  (both Dockerfiles), compose up with healthchecks, `caddy
  validate`, real-PostgreSQL tiers per `LOAD_PLAN.md`, restore
  drill, then a labelled staging smoke. Payment/hosting is an
  owner purchase — never made by an agent.
- **Unblock owner:** Owner — host, domain/DNS, payment.
- **Can proceed meanwhile:** template hardening, staging validator
  (61/61), rollback runbook, load-harness guards. No deploy claim.

## 8. Signing key / release identity

- **Blocker:** No release signing key or Play/release identity;
  only CI debug APKs exist. Key custody loss would orphan updates.
- **Evidence needed:** owner-generated signing key with documented
  custody/backup, signed release build verified installable,
  App Links signing fingerprint matching #1.
- **Unblock owner:** Owner — key generation/custody; agents must
  never hold or invent the release key.
- **Can proceed meanwhile:** debug-APK CI, APK readback/checksum
  discipline, release-checklist drafting (Muse 2 P39).

## 9. Two physical phones / device acceptance

- **Blocker:** No two-phone acceptance has happened. Emulator/CI
  and headless results do not establish device behaviour:
  Bangla rendering, permissions, notifications, PiP, call audio,
  keystore, MLS epoch/removal, push wakeup all need hardware.
- **Evidence needed:** scripted two-phone checklist run by owner
  (sign-in, messaging once gates allow, attachment, push, call,
  meetup reminder), results recorded with build SHA; entry-level
  Android device included, not only a flagship.
- **Unblock owner:** Owner — devices and acceptance time.
  Muse 2 prepares the checklist/build (P40).
- **Can proceed meanwhile:** emulator tests, accessibility/Bangla
  layout work, performance budgets (P37–P38). Label headless as
  headless.

## 10. Docker verification + database TLS

- **Blocker:** Compose app profile is blocked precisely: bridge DB
  is non-loopback, config therefore requires
  `sslmode=verify-full`, and no DB TLS certificates/CA are
  provisioned. Base-image digest pinning is also undone
  (unverifiable offline; mutable tags are a recorded residual).
- **Evidence needed:** Docker host run (build, read-only rootfs,
  cap-drop, internal DB network, loopback ports), DB certs/CA
  provisioned via system store or `NODE_EXTRA_CA_CERTS` (never
  downgrade TLS), digest pins recorded from the real registry.
- **Unblock owner:** Owner — Docker/staging host (#7) and cert/CA
  provisioning. Muse 1 verifies and pins once reachable.
- **Can proceed meanwhile:** static template pinning, bridge-bind
  guard tests, deployment-layout simulation. No host-networking,
  no TLS bypass, ever.

## 11. `npm audit` 403 — dependency status unverified

- **Blocker:** Registry returns 403 `policy_denied` from this
  environment (retried 2026-12-25 and again at B98); advisory
  status is **unverified, not clean**. Offline lockfile audit
  (exact pins, registry-only, sha512, no install scripts) is the
  only evidence held.
- **Evidence needed:** real `npm audit` (and Rust `cargo audit`
  for the MLS spike) run in CI or an owner environment with
  registry access, output recorded, findings triaged.
- **Unblock owner:** Owner/CI — workflow commit (#12) or running
  the audit where registry policy allows.
- **Can proceed meanwhile:** exact-pin discipline, lockfile
  regeneration checks, secrets scans. Never quote "no known
  vulnerabilities".

## 12. Workflow files (`.github/workflows/**`)

- **Blocker:** Both Muses are 403-blocked from pushing workflow
  files. The OpenMLS spike workflow
  (`docs/staging/openmls-spike.workflow.yml`), audit steps, and
  any CI shape change are patch-ready but uncommitted by agents.
- **Evidence needed:** owner (or ChatGPT with rights) commits the
  prepared workflow files verbatim, CI runs green on the exact
  tree, APK/artefact readback recorded.
- **Unblock owner:** Owner — one commit of prepared files.
- **Can proceed meanwhile:** preparing patch-ready workflow files,
  local/headless test parity, documenting exact expected CI jobs.
  Agents must not route around the 403.

## 13. Merge to `main`

- **Blocker:** Integration candidates live on dedicated branches/
  unions; `main` merge needs owner approval plus ChatGPT's final
  architecture/security/release review when it returns. B76's
  expected combined tree (816 files) still owes a full-suite run
  on the exact tree, and union515 is a local stage, not a merged
  release line.
- **Evidence needed:** full suite on the exact candidate tree,
  foundation preserve/browser/Dart suites, Android CI/emulator/APK
  evidence, gate evidence above for anything being promoted,
  written owner approval. Promotion stays per-feature with
  evidence manifest — 0/56 until then.
- **Unblock owner:** Owner (approval) + ChatGPT (final review).
- **Can proceed meanwhile:** branch checkpoints, reconciliation
  matrices, adversarial review labelled as self-review, tracker
  updates. No force-push, no overwriting other branches.

## What "unblocked" does not mean

Clearing one gate promotes nothing by itself. Each of the 56
features still needs its own evidence and promotion decision;
flags stay OFF until then, and production stays 48 until
measured evidence — real IdP, real MLS, real providers, staging,
devices — justifies moving it.
