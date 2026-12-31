# Muse 1 marathon report — B75 to B100 (2026-12-29)

Backend hardening marathon on top of pushed B74
(`muse/adda-backend-b34-checkpoint` @ `e2ea9afb`). Everything from
B75 onward is **local-only** in stage unions, ending at
**union515** (`b96-stage/union`). Throughout: flags OFF,
**0/56 production-promoted, production 48/100**, no
`apps/mobile` edits by Muse 1, no push, no deploy, no purchases,
no invented crypto. Evidence below is quoted from the stage
reports; each section separates what was actually run from what
was not verified. Test runs were serial, on embedded PGlite /
localhost with borrowed `node_modules` farms (removed after,
0 symlinks left), unless stated otherwise.

Union file-count progression as reported: B74 474 → B75-CI 479 →
both B75 rounds 482 → B76 candidate 486 → B80 489 → B84 493 →
B88 496 → B92 500 (B93 report says B92 base 501; discrepancy in
source reports, not resolved here) → B95 508 → B98 515.

## B75 — CI fix (plus earlier B75 hardening round)

Two distinct B75 rounds exist and must not be conflated:

- **B75 hardening** (earlier): adversarial / promotion-provider /
  auth-MLS hardening, 477-file union in `b75-stage/`, preserved
  byte-identical; its checkpoint copied to
  `ADDA-B75-hardening-preserved-2026-12-29.zip` before the CI-fix
  ZIP reused the B75 name.
- **B75 CI-fix** (`b75-ci-stage/`, base B74 union474 → 479):
  - **A, auth-fixture:** browser/Dart transport tests wiring empty
    `{}` adapters were rejected `400 invalid_request`; fix adds
    fail-closed fixture adapters (`503 auth_unavailable` /
    `503 unavailable`, nothing mintable) and empty-adapter
    substitution in `listenLab`. Reproduce-first on pristine base.
  - **B, deployment layout** (integrator-derived report; no slice
    report supplied): root `Dockerfile`/`.dockerignore` isolated
    runtime replacing `services/network/Dockerfile`,
    `services/identity/errors.mjs` extraction, pinned
    `fixture_unavailable`, production lab/ceremony startup
    refusals, `openid-client` 6.9.1 pinned.
  - **C, privacy-schema:** `x-gates.mjs` introspection hardcoded
    `table_schema='public'`, blind on real PG disposable schemas
    (G01/G03/X01/X03); fixed to `current_schema()` +
    `lower(column_name)`; embedded fixture in-memory with 10 s
    `statement_timeout`.

Evidence: zero overlapping paths between A/B/C, superset
byte-check 20/20, overlay reproduces union byte-identical;
`node --check` clean on 14 overlay files; targeted **18/18**;
adjacent 34 files **193 pass / 0 fail / 2 skipped** (skips =
env-gated real-PG/Dart arms).

Not verified: the CI-fix union alone does **not** contain the
hardening round (combined merge owed to B76); browser (12) + Dart
suites not in union, not run; no real `docker build` (Docker
unavailable — layout test simulates isolated runtime); real-PG
arm not run (embedded `statement_timeout` is config parity only,
PGlite cannot interrupt a running statement); full suite not run;
no CI verdict — B74's failing runs
(52514239576 / 52514239556) have no green successor yet.

## B76 — reconciliation onto foundation `0de73441`

Backend B48–B75 reconciled onto the ChatGPT foundation
(`codex/adda-rev15-b47-p16-check` @ `0de73441`, 638 files, PR #21
five workflows green per brief). Classification of 809 paths:
258 backend-only port, 9 both-changed conflicts, 327
foundation-only preserve, 215 identical, 0 standalone deletions.
Deliverable is a **270-file overlay + 0 deletions** to apply onto
the foundation (expected combined tree ~816 files); the stage
`candidate/` (486 files) is only a test scaffold, not that tree.
All 9 conflicts resolved as strict supersets, notably:
`errors.mjs` as single canonical identity-helper implementation
with `provider-support.mjs` as re-export shim (one `Rejected`
class), and **keep both** Dockerfiles (root + foundation's
rewritten `services/network/Dockerfile`). Android P17–P24
(codex `9ba655e9` vs P16 `4fb71ac5`): manifest only — 9 files
take verbatim, 3 preserve, 0 both-modified, no content edited.

Evidence: overlay manifest 270/270, 0 symlinks, 0 `apps/mobile`
paths; `node --check` 220 overlay files, 0 failures; targeted on
candidate **33/33** (incl. merged deployment-layout 6/6 with
single-`Rejected`-class and both-Dockerfiles assertions, isolated
`npm ci`); B75 combined targeted 31/31 (B76-B); package-lock
regeneration byte-identical to foundation.

Not verified: full suite on the exact combined 816-file tree;
foundation 5 preserve tests + browser + Dart suites; Android
CI/emulator/APK/device; real Docker builds/compose; real-PG
rerun; workflow Docker-path check at push time. No push in this
stage; merge to main still needs owner + ChatGPT review.

## B77–B80 — identity hardening

Onto B76 candidate (486 → union489). B77-A OIDC PKCE/discovery/
key-rotation: discovery same-origin/shape validation before code
burn, `max_age=3600`, claims bounds (azp/sub/exp−iat ≤24 h/
auth_time/acr/amr/email/alias), token-response bounds (no
unrequested refresh_token, scope subset, at_hash/c_hash),
`timedFetch` no-redirect/1 MiB cap. B78-B device proof/approval:
approval binds EC P-256 key to JWK thumbprint (takeover closed),
5-attempt approval-code burn with timing-safe compare,
future-dated session/refresh/deadline fail-closed, exact-shape
register/authenticate/mutate. B79-C refresh/recovery/logout-all:
shape-invalid refresh junk refused before limiter, `logout_all`
op + cookie-clear, cap 5 families/device with silent eviction,
1000 refresh rows/family. Only slice overlap was
`services/identity/store.mjs`; 3-way merge audited as strict
superset, deduped to the stricter (no-skew) bounds.

Evidence: reproduce-first per slice (B77 1/9→10/10, B78 pre-fix
4/4 failing cases→8/8, B79 BC79-1..4 failing→8/8); integrator
found one root-cause class of adjacent fake breakage from the
key/thumbprint binding, fixed 5 test files without weakening
assertions (production code unchanged by integrator); targeted
**26/26**; adjacent 44 files **255/255**; overlay byte-verify
clean.

Not verified: full suite; real-PG concurrency; browser/device;
Android CI; Docker build; production IdP tenant behaviour
(same-origin endpoints, `auth_time`/`max_age`, id_token ≤24 h,
no unrequested refresh_token are assumptions to confirm).
Identity store/server remain lab-only, excluded from the
production image.

## B81–B84 — MLS evaluation, gate, negative hardening

Onto union489 → 493. B81-A evaluation: OpenMLS 0.10.0 primary
(MIT, MSRV 1.94, suites 0x0001/0x0002/0x0003), mls-rs fallback,
Dart prebuilt binaries rejected as-is; spike workflow hardened
(fail-closed pins, `|| true` silencers removed). B82-B
`mls-promotion-gate.mjs`: pure fail-closed gate over 8 evidence
kinds (library pin, vectors, interop, two physical phones,
keystore review, external crypto review, supply chain, owner
approval); complete evidence yields only
`eligibleForOwnerPromotion` — `promoted:false` and
`a05MayLeaveLab:false` always. B83-C negative hardening: 8
genuine gaps fixed (adapter identity spoofing, processWelcome
id-echo, decrypt-before-admission, key-package binding,
cross-room/epoch blob replay, stale credential claim,
fetchCommits ledger-gap, queueWelcome roster).

Evidence: B82 targeted 13/13; B83 reproduce-first 1/9→9/9;
integrator targeted **22/22**, adjacent **35/35**; overlay
byte-verify clean; flags byte-identical to base.

Not verified: **no Rust created or compiled** (no cargo here) —
the OpenMLS spike is a design/pin plan, CI-verified only when
owner/Muse 2 installs workflow + crate; SRLabs audit finding
disposition unverified (PDF not fetched, counting conflict
flagged); no real MLS library, vectors, interop, two-phone, or
external review; residuals recorded (adapter cross-room blob
replay pinned-fixture, mandatory binding integrator call).
Real messaging/E2EE remains blocked and disabled; no proprietary
crypto was written.

## B85–B88 — attachments / notifications

Onto union493 → 496. Attachments: streaming/resumable transport,
canonical 25 MiB cap, digest, grants/replay/revocation, orphan
sweep. Notifications: retry taxonomy, FCM error taxonomy,
content-free dedupKey, wakeup policy/coalesce, vault
rewrap/previous-key, 90-day target exclusion. Adversarial pass
fixed 6 defects (cross-provider token move, vault
maxRows+hash index, retry-after-unregister, fcm-only dedup burn,
bounded details/expired scans, sessions provider passthrough).

Evidence: targeted **34/34**; adjacent 81/83, then b38/b49 +
provider residuals **46/46** with identity deps present
(environment-dependent first run).

Not verified: synthetic object store only — real S3/provider is
owner-gated; FCM taxonomy tested with fake fetch, **no FCM/APNs
credentials or delivery**; no KMS; Android sync/token-refresh
owed (Muse 2); durable dispatch queue and session-TTL vs
long-upload interaction unresolved; full suite owed.

## B89–B92 — calls (signalling / TURN / arbitration)

Onto union496 → 500 (see count note above). B89 signalling: SDP
line/attribute allowlists (identity/ssrc cname/msid leaks
refused), section-aware proto/format/PT/rtpmap/fmtp binding,
candidate ufrag/component/EOC binding, cross-message rules
(answer requires offer, renegotiation/ICE-restart refused, exact
retry dedupes, nothing after EOC); hardening-off relay
byte-identical. B90 TURN: single ICE URL grammar (RFC 7064/65),
canonical dedup, mint-grammar parity, canonical expiry username,
secret hygiene, 30-mint cap no longer reset by moveDevice.
B91–B92 arbitration: answered-elsewhere read-only state,
mid-call block revalidation, idempotent invite retry and
reconnect desired-state. Call state is in-memory only — restart
loses live calls; documented and pinned, no durability faked.

Evidence: targeted **25/25** (pre-fix 1/9, 0/7, 3/9); adjacent
**51/51 + 51/51** on merged union.

Not verified: no media, NAT traversal, coturn deployment, or
device claim; DTLS-SRTP is transport encryption, **not verified
E2EE**; Android WebRTC media + SDP attribute-set confirmation
required before enabling `b37_webrtc_hardening`; TURN
provider/host+secret owner-gated; physical-device call
verification and durable call-state design owed; permissions/
audio-routing/PiP are Muse 2 P24/P35–36; full suite owed.

## B93–B95 — instrumentation / hot path / load harness

Onto B92 base → union508. B93 metrics: bounded fail-open
`metrics.mjs` (PII/secret labels collapse to `other`, series cap
4096) wired optionally into database/http/rpc/server; **no
`/metrics` HTTP route** — authenticated scrape endpoint is an
owner decision. B94 presence batching: `room_state` resolves
exact (account,device) pairs in one batched query, 40→9 queries
at 16 online+typing members, semantics preserved; other hot
paths audited and deliberately unchanged; `Retry-After` gap
recorded, not implemented (contract-visible). B95 load harness:
tiers 25/50/100/250/500 (hard cap 500, >100 needs explicit
allow-large), loopback-only, convergence check, JSON/MD reports,
real-PG mode implemented but never connected.

Evidence: targeted **29/29**; adjacent 26 pass + 1 skipped and
31 pass + 1 skipped, 0 fail; measured ≤50 clients only — clean
25c/50c 15 s runs, 716/1428 attempts, 0 errors, convergence
PASS, send p95 9.8/17.4 ms; burst run crossed the typing bucket
exactly (750 ok + 372×429, 0×503).

Not verified: **no capacity claim** — all numbers synthetic/
loopback/embedded PGlite on a shared VM, latencies not
comparable with MB20; real-PG tiers 25→500, uncontended
60–120 s baseline, and >10 min soak (needs refresh rotation)
all owed; full suite (250 test files) not run; union ships
without `node_modules` (pre-existing `openid-client` resolution
note).

## B96–B98 — deployment / security templates

Onto union508 → **515**. B96 Docker/compose: multi-stage
non-root Dockerfiles, read-only rootfs + tmpfs, cap_drop ALL,
no-new-privileges, resource/log limits, db on internal-only
network, loopback-only published ports, required `${VAR:?}`
secrets; bridge bind opt-in only with exact private literal +
ack + trusted-proxy constraints, wildcard/public/hostname
refused unconditionally. B97: `*_FILE` secret sources
fail-closed exact-shape, migration ledger sha256 checksums
re-verified under advisory lock (drift/gap refused, legacy NULL
TOFU-backfilled), Caddy template (TLS 1.2–1.3, 64 KiB cap, XFF
replace-not-append, HSTS without preload), DB TLS pinned
`verify-full` only, healthz/readyz exact bodies, drain tested.
B98: `backup-manifest.mjs` (retention planner dry-run only,
`--execute` refused), rollback runbook (flag-off → previous
image → compensating migration → dump restore + cutover),
offline lockfile audit (exact pins, registry-only, sha512, no
install scripts), secrets scan 0 unallowlisted findings.

Evidence: targeted b96+b97+b98 **39/39**; staging validator
**61/61**; adjacent **26/26**; deployment-layout **6/6** incl.
isolated `npm ci`; one merge conflict resolved to the stricter
form, both slices' markers verified present.

Not verified: **no Docker/Podman or Caddy binary in this VM** —
image/compose/proxy are statically pinned templates, not
verified runs; compose app profile is blocked precisely because
bridge DB requires `sslmode=verify-full` and no DB TLS certs/CA
are provisioned; base-image digest pinning not done (mutable
tags = recorded residual); `npm audit` 403 `policy_denied`,
advisory status unverified; no real-PG restore evidence; backup
scheduling/storage/encryption-at-rest undecided; full suite not
run; staging host/domain/signing/phones remain owner gates.

## B99–B100 — verification + reporting (in progress)

- **B99-B (this report + `MUSE1_LIVE_STATUS.md`):** documentation
  only, in `b99-b-work/docs/`. No code, no `apps/mobile`, no
  push, union515 untouched.
- **B99-A: pending.** No B99 test evidence was available to this
  slice. The following are explicitly **not claimed** until
  B99-A reports actual counts: full suite on exact union515,
  combined-tree (~816 files) tests, browser/Dart suites,
  real-PG rerun, Docker/compose/Caddy verification.
- **B100:** checkpoint packaging and any push decision remain
  open; push requires an owner-presence approval window and CI
  must judge the exact pushed tree. Merge to main additionally
  requires owner approval and ChatGPT final review.

## Honest bottom line

B75–B98 is a large body of reproduce-first, fail-closed backend
hardening with targeted/adjacent evidence at every stage, and it
is all still **local, flag-off, and unpromoted**: production
48/100, 0/56. The gap to production is not more local hardening;
it is (1) push + CI on the exact combined tree, (2) owner/
provider inputs (IdP tenant, object store, FCM/APNs, TURN, KMS,
staging host/domain, DB TLS, signing key), (3) real OpenMLS +
external crypto review + two-phone acceptance, and (4) device
verification with Muse 2's Android line. Until those land, no
feature flag turns on and no score moves.
