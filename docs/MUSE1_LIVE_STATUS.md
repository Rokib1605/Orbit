# Muse 1 live status — Adda (B99–B100)

As of **2026-12-29 22:20 Asia/Dhaka (16:20 UTC)**. Written by the
B99-B documentation slice. Sources: the B99 brief's known facts plus
the stage reports in `b75-ci-stage/`, `b76-stage/RECONCILIATION.md`,
`b80-stage/REPORT.md`, `b84-stage/REPORT.md`, and
`b96-stage/union/docs/ADDA_B85_B88_REPORT.md` …
`ADDA_B96_B98_REPORT.md`. Anything not in those sources is marked
pending/unverified below — no pass is claimed without evidence.

## Scores (unchanged, evidence-held)

- **Production: 48/100. Features production-promoted: 0/56.**
- All production feature flags **OFF** (`a05` lab-only,
  `b37_mls_adapter` OFF, `b37_webrtc_hardening` not enabled).
- B75–B98 work is hardening/verification groundwork behind closed
  gates; none of it raises the production score until it is pushed,
  CI-green on the exact tree, and owner/provider/device gates pass.

## Branches and heads

| Line | Ref | State |
|---|---|---|
| Backend (Muse 1, pushed) | `muse/adda-backend-b34-checkpoint` @ `e2ea9afb` | B74 pushed. This is the last pushed backend head known to this slice. |
| Backend (Muse 1, local only) | `b96-stage/union` — **union520 (B99-B100: 515 + 4 new docs + this report; 3 fixture fixes, 2 docs updated)** (515 files) | B75–B98 local-only. **Not pushed, no CI run on this tree.** Base for B99–B100. |
| ChatGPT candidate | `codex/adda-rev15-b47-p16-check` @ `0de73441` | PR #21, five workflows green (per brief; not re-read by this slice). Foundation for the B76 reconciliation (638 files). |
| Android (Muse 2 / codex) | codex @ `9ba655e9` | P21–P24 landed on that line, 1516 Flutter tests (per brief / B76-C). Not merged into union520 (B99-B100: 515 + 4 new docs + this report; 3 fixture fixes, 2 docs updated); B76-C manifest says 9 files take verbatim, 3 preserve, 0 both-modified. |

CI references from the brief (URLs constructed from the repo
`Rokib1605/Orbit` named in `b76-stage/RECONCILIATION.md`; run
outcomes are as stated in the brief, not independently re-read here):

- B74 failure runs:
  <https://github.com/Rokib1605/Orbit/actions/runs/52514239576> and
  <https://github.com/Rokib1605/Orbit/actions/runs/52514239556>
- ChatGPT candidate PR:
  <https://github.com/Rokib1605/Orbit/pull/21>

## Current milestone: B99–B100 (verification + reporting)

- **B99-B (this slice):** live-status + B75–B100 marathon report
  docs, written in `b99-b-work/docs/` only. No code change, no
  `apps/mobile`, no push, union520 (B99-B100: 515 + 4 new docs + this report; 3 fixture fixes, 2 docs updated) untouched.
- **B99-A: DONE.** Full suite, 253 test files, 10 serial shards,
  Node v24.22.1: first pass 1474 tests 1463/8/3; after env
  single-copy fix + 3 stale-fixture fixes (rules untouched,
  reproduce-first): **1471 pass / 0 fail / 3 skipped** (skips:
  real-PostgreSQL x2 + Dart loopback, env-gated). Staging
  validator 61/61, deployment-layout 6/6, `node --check` 373/373.
  Embedded PGlite only; borrowed node_modules, clean `npm ci`
  on integrated tree still owed. Detail:
  `docs/ADDA_B99_B100_REPORT.md`.
  - Combined-tree (~816 files) build/test: _not run_.
  - Browser (12) + Dart suites on combined candidate: _not run_.
  - Real PostgreSQL rerun: _not run_ (no PG/Docker in this VM).
  - Docker build / compose smoke / `caddy validate`: _not run_.
- **B100:** checkpoint packaging/push decision — not done by this
  slice; push needs an owner-presence approval window (see blockers).

## Completed since B74 (all local-only, flags OFF)

Detail and per-section evidence: `docs/MUSE1_B75_B100_REPORT.md`.

- **B75** CI-fix round (auth-fixture, deployment layout,
  privacy-schema introspection) + earlier B75 hardening round;
  both rounds combined in B76-B (union482, targeted 31/31).
- **B76** reconciliation of backend B48–B75 onto foundation
  `0de73441`: 270-file overlay, 9 conflicts resolved as strict
  supersets, Android P17–P24 manifest; candidate targeted 33/33.
- **B77–B80** identity hardening (OIDC PKCE/discovery, device
  proof/approval, refresh/recovery/logout-all); union489,
  targeted 26/26, adjacent 255/255.
- **B81–B84** MLS evaluation + promotion gate + negative hardening;
  union493, targeted 22/22, adjacent 35/35. No real MLS library
  integrated; gate always returns `promoted:false`.
- **B85–B88** attachments/notifications hardening; union496,
  targeted 34/34. Synthetic store / fake FCM fetch only.
- **B89–B92** call signalling/TURN/arbitration hardening;
  union500 (B93 report calls the B92 base 501 — count discrepancy
  in source reports, unresolved), targeted 25/25, adjacent
  51/51 + 51/51. No media/NAT/device claim.
- **B93–B95** metrics, presence query batching (40→9 queries),
  load harness; union508, targeted 29/29. Synthetic/loopback/
  embedded numbers only, ≤50 clients measured, no capacity claim.
- **B96–B98** deployment/security templates (Docker/compose,
  `*_FILE` secrets, migration checksums, Caddy template,
  backup-manifest, rollback runbook); union520 (B99-B100: 515 + 4 new docs + this report; 3 fixture fixes, 2 docs updated), targeted 39/39,
  staging validator 61/61. Statically pinned templates, not
  verified runs.

## Muse 2 status

- Owns Android only (`apps/mobile`); this Muse does not touch it.
- Latest known head: codex @ `9ba655e9`, P21–P24 (picker / FCM /
  permissions / WebRTC support, flags off), 1516 Flutter tests.
- Still owed on that line (per B76-C / B89–B92 reports): CI status
  of `9ba655e9` itself was not read in B76-C; Kotlin compile proof
  (CI emulator), APK readback, owner device smoke
  (voice/picker/permissions/notifications/PiP/call-audio),
  RECORD_AUDIO/CAMERA/POST_NOTIFICATIONS declaration review,
  WebRTC media + SDP attribute-set confirmation before
  `b37_webrtc_hardening` can be enabled, Android sync/token-refresh
  for attachments/notifications.
- FCM/MLS/WebRTC gates stay closed on Android
  (`provider_unconfigured` etc.).

## Blockers

Owner/provider/device gates (unchanged; consolidated, not new):

1. **Push + CI:** B75–B98 (union520 (B99-B100: 515 + 4 new docs + this report; 3 fixture fixes, 2 docs updated)) is local-only. Pushing needs
   an owner-presence approval window; CI on the exact pushed tree
   (incl. browser + Dart suites, foundation preserve tests) is
   still owed. B74's pushed head had failing runs (links above);
   B75 was written to fix those classes but has no CI verdict yet.
2. **Identity:** production IdP tenant confirmation (Zitadel
   primary per gate decisions) — same-origin endpoints,
   `auth_time`/`max_age`, id_token ≤24 h, no unrequested
   refresh_token. Identity store/server remain lab-only.
3. **MLS/E2EE:** real OpenMLS integration (no cargo/Rust here),
   test vectors, interop, two physical phones, keystore review,
   external crypto review. Promotion gate is fail-closed until
   then; real messaging stays disabled.
4. **Providers:** object-store (S3) credentials, FCM/APNs
   credentials, KMS, TURN provider/host + secret.
5. **Deployment:** staging host/domain, DB TLS certs/CA
   (`sslmode=verify-full` blocks the compose app profile until
   provisioned), base-image digest pinning, real Docker/Caddy
   verification, backup scheduling/storage/encryption decision,
   signing key.
6. **Verification environment:** no Docker/Podman/Caddy/cargo in
   this VM; `npm audit` returns 403 `policy_denied` (advisory
   status unverified); no real PostgreSQL. Full suite on the
   exact union520 (B99-B100: 515 + 4 new docs + this report; 3 fixture fixes, 2 docs updated)/combined tree still owed (B99-A).

## Next 3 tasks

1. **B99-A verification run:** full backend suite + targeted/
   adjacent re-run on the exact union520 (B99-B100: 515 + 4 new docs + this report; 3 fixture fixes, 2 docs updated) tree, `node --check`,
   overlay byte-verify; fill the evidence placeholders above with
   real counts (pass/fail/skip) and log paths. No score change
   from local results alone.
2. **Combined-tree assembly + push checkpoint:** apply the B76
   270-file overlay and the Android P17–P24 manifest onto
   foundation `0de73441` (expected ~816 files), run foundation
   preserve tests + browser/Dart suites locally where possible,
   package a recoverable checkpoint ZIP, and push to a dedicated
   `muse/` branch in the next owner-presence window so CI gives a
   verdict on the exact tree. No merge to main without owner +
   ChatGPT review.
3. **Owner-gate packet:** one consolidated ask covering staging
   host/domain, DB TLS certs/CA, IdP tenant, object-store/FCM/
   TURN credentials, signing key, and two-phone acceptance —
   everything that blocks flags from ever turning on — so each
   gate can be unlocked in dependency order (identity → MLS →
   messaging → attachments/push → calls).
