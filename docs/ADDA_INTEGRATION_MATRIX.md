# B76 reconciliation — backend B48–B75 onto foundation `0de73441`

Date: 2026-12-29 (Asia/Dhaka). Integrator stage `b76-stage/`.
**No push. No `apps/mobile` content edited** (manifest only, §6).
Flags OFF, **0/56 promoted**, production **48** unchanged.
This file also lands in the repo as `docs/ADDA_INTEGRATION_MATRIX.md`
via the overlay.

## 1. Inputs (verified by slices A/B/C)

| Input | Content |
|---|---|
| b76-a classification | 809 paths: **258 backend-only port, 9 both-changed conflict, 327 foundation-only preserve, 215 identical, 0 standalone deletion**; foundation = GitHub `Rokib1605/Orbit` @ `0de734413fcdcc217425d14ef6ab0609e6988a87` (638 files, B47 `5fa2cc97` ancestor + REV14–17 + P13–P16 + workflows); 12 foundation copies blob-verified in `b76-a/foundation-files/` |
| b76-b union | **482 files** = B74 union474 + both B75 rounds (CI overlay 20+1del, hardening 8; overlap only `provider.mjs`, clean 3-way, strict superset); targeted B75 **31/31** |
| b76-c Android | P17–P24 codex `9ba655e9` vs P16 base `4fb71ac5`: **9 files take verbatim, 3 combined-only preserve, 0 both-modified** (§6) |

Ancestor for every 3-way merge below: local `b47-stage/union` (311).

## 2. Deliverable shape

`overlay-merged/` (**270 files**) + `overlay-manifest.txt` (270 paths)
+ `overlay-deletions.txt` (**0 deletions**) is the reconciled backend
overlay to apply onto foundation `0de73441`:

- **258 port** files from b76-b union482 (171 new + 87 modified vs B47;
  253 `services/`, root `Dockerfile` + `.dockerignore`,
  `docs/promotion-evidence-manifest.template.json`,
  `scripts/promotion-evidence-check.mjs`,
  `staging/staging-checklist.mjs`). 256 byte-identical to b76-b;
  root `Dockerfile`/`.dockerignore` harmonized (§4).
- **9 conflict** resolutions (§3), all strict supersets.
- **2 harmonization** files forced by the resolutions:
  `services/identity/provider-support.mjs` (re-export shim, §3.1),
  `services/network/Dockerfile.dockerignore` (+`errors.mjs` allowlist).
- **1 integrator doc**: `docs/ADDA_INTEGRATION_MATRIX.md` (this file).

Expected combined tree: 638 foundation + 171 backend-new + 6 Android-new
(§6, separate apply) + 1 matrix doc = **816 files**, before any
owner/ChatGPT changes. `candidate/` in this stage is **not** that tree:
it is b76-b union482 + overlay + the 3 foundation backend-scope files
available locally (`provider-support.mjs`, `services/network/Dockerfile`,
`Dockerfile.dockerignore`; Caddyfile already in union at B47 version,
replaced by foundation copy) = 486 files, built only to run targeted
tests. Foundation `apps/mobile` (237), workflows (5), `apps/web`,
`packages/`, `tests/`, tracker/reviews etc. are absent from `candidate/`
and untouched by the overlay.

## 3. The 9 conflicts — resolution per file

### 3.1 Identity helper extraction (3 files + shim)
Foundation extracted `secret/digest/Rejected/check` from `store.mjs`
into new `provider-support.mjs`; backend B75-B independently extracted
the same helpers into `errors.mjs` with a **hardened `digest()`**
(rejects non-string/non-Uint8Array with pinned `invalid_request`
instead of raw `createHash` TypeError). Keeping both definitions
would create two `Rejected` classes and break `instanceof` across
the boundary. Resolution: **`errors.mjs` is the single canonical
implementation; `provider-support.mjs` becomes a re-export shim**
(`export { secret, digest, Rejected, check } from "./errors.mjs"`),
and the three foundation import lines are preserved verbatim:

- `services/identity/provider.mjs` — backend hardened body (108,185 B)
  with foundation line `import { check } from "./provider-support.mjs";`
  (supersedes backend `./errors.mjs` line; same class via shim).
- `services/identity/fixture.mjs` — backend B48-C hardened body with
  foundation line `import { check, secret, digest } from "./provider-support.mjs";`
- `services/identity/store.mjs` — backend hardened body/signature
  (`store(path, clock, options)`, snapshot/clock pinning) with
  foundation import/export lines from `./provider-support.mjs`.
  Foundation's old `store(path, now, {alpha1})` signature line is the
  B47 original, superseded by the backend superset — not a loss.
- Regression pinned in merged deployment-layout test: both paths
  export the identical `Rejected`/`check`, `digest(null)` via shim
  throws that class with `invalid_request`.

### 3.2 `services/network/Dockerfile` — delete vs rewrite: **KEEP BOTH**
B75-ci deleted it because the B47 file was network-context and could
not see `services/identity` / `openid-client`. Foundation REV14
**rewrote** it as a root-context isolated runtime
(`docker build -f services/network/Dockerfile .`), so the deletion's
premise no longer holds, and foundation docs/compose reference that
path (workflows may too — preserve list flags this). Decision:
**deletion rejected; both Dockerfiles kept and harmonized** to copy
the same five identity runtime files (`provider`, `provider-support`,
`discovery-guard`, `idp-fetch`, `errors`), same pinned
`npm ci --ignore-scripts --omit=dev`, non-root, `NODE_ENV=production`,
healthcheck, enrollment-lab excluded. Root `Dockerfile` remains the
multi-stage variant; `services/network/Dockerfile` the single-stage
foundation variant. Drift risk is pinned by the merged
deployment-layout test asserting both describe the same runtime set.
`overlay-deletions.txt` is therefore empty (0 deletions).

### 3.3 `services/network/test/deployment-layout.test.mjs` — add/add merge
Foundation (87 lines, 2 tests) and B75-ci (195 lines, 4 tests)
independently added this file. Merged file = **all 6 tests**, neither
suite dropped: backend pinned-deps / import-graph / Dockerfiles /
isolated-install tests + foundation isolated-runtime / strict-config
tests (titles prefixed `foundation:`). Adaptations, each documented
in-file: identity runtime 4→5 files; deletion assertion replaced by
both-Dockerfiles assertion (§3.2); provider import regex
`errors.mjs`→`provider-support.mjs` (§3.1) plus single-class/digest
assertions; foundation probe expectation raw `ERR_MODULE_NOT_FOUND`
→ pinned `fixture_unavailable` (B75 behaviour, strictly stronger).

### 3.4 `services/network/test/database-fixture.mjs`
Both sides independently moved PGlite disk-dir → in-memory. Merged:
backend in-memory + `SET LOCAL statement_timeout='10s'` transaction
wrapper + foundation comment (delivery restart harness keeps its
separate disk-backed dir) + foundation `cleanup?.()` in `t.after`.
Foundation's plain `transaction:work=>raw.transaction(work)` line is
superseded by the timeout wrapper (superset).

### 3.5 `services/network/package-lock.json` — regenerated
`package.json` already converged (both sides added `openid-client`
6.9.1 pin; identical blob). Lock regenerated from converged manifest
(`npm install --package-lock-only --ignore-scripts --prefer-offline`,
from scratch and from foundation lock): result **byte-identical to
foundation lock** (7,363 B), which differs from backend lock only by
jose `funding` metadata. Overlay ships foundation/regenerated lock.
See `logs/package-lock-regen.txt`. No new dependency beyond the
already-pinned `openid-client` 6.9.1 (+ transitive `oauth4webapi`).

### 3.6 `docs/ADDA_STAGING.md`
3-way merge: foundation staging-script hunk clean (OIDC env ordering,
`up -d --wait db`, `ADDA_SYNTHETIC_DATA=1 PORT=4184`, host Node +
health/ready curl, `down` preserving data); image paragraph unioned —
both build commands, isolated-runtime detail, five identity files,
Compose-DB-only/native startup, app-profile blocked, bridge/TLS
warnings, no host-networking/TLS-bypass.

### 3.7 `docs/staging/docker-compose.yml`
Both build commands in comment + foundation template-only/native
loopback warning. No service/env/port change.

## 4. Harmonization deltas vs b76-b (complete list)

Overlay vs b76-b union482 differs on exactly **14 of 270** manifest
paths; other 256 byte-identical (`logs/overlay-vs-b76b.txt`):
root `Dockerfile`, `.dockerignore` (+provider-support), the 9
conflicts, `provider-support.mjs` (new vs b76-b),
`Dockerfile.dockerignore` (new), `ADDA_INTEGRATION_MATRIX.md` (new).
Superset line-check with documented superseded lines:
`logs/superset-check.txt`.

## 5. Foundation preserve (327) — untouched by overlay

`apps/mobile/` 237, `.github/workflows/` 5, `apps/web/` 11,
`packages/` 25, `tests/` 15, `experiments/` 5, root 8, `docs/` 12
(incl. tracker `ADDA_MASTER_PROGRESS.md`, Caddyfile loopback-Host
version), `scripts/` 2, `services/` 7 (5 foundation tests —
device-approval-admission, load-soak-checks, mobile-recovery,
refresh-limiter, worker-loop — must be kept and run on combined tree;
`provider-support.mjs` + `Dockerfile.dockerignore` are the two
harmonized exceptions in §2). Identical 215 paths need no action
(incl. converged `services/network/package.json`).

## 6. Android P17–P24 (b76-c) — manifest only, no content edit

Take 9 codex `9ba655e9` blobs verbatim onto combined, keep 3
combined-only files; 0 both-modified, predicted conflict-free.
Machine list: `mobile-p17-p24-manifest.txt` in this stage
(9 take + 3 keep with blob SHAs). Files 5–9 must land together
(p21_p24 test reads Kotlin/prepare.sh from disk). No new Dart/native
dependency. Owed after apply: Kotlin compile proof (CI emulator),
`flutter analyze`/`flutter test`, `tool/check_recovery.dart`,
prepare.sh postconditions, APK readback, owner device smoke
(voice/picker/permissions/notifications/PiP/call-audio);
RECORD_AUDIO/CAMERA/POST_NOTIFICATIONS declaration review.
FCM/MLS/WebRTC gates stay closed (`provider_unconfigured` etc.).

## 7. Verification (this stage)

- Overlay manifest 270/270 files present, 0 symlinks, 0 `apps/mobile`
  paths in overlay/candidate; overlay applied to candidate reproduces
  candidate byte-identical (`logs/overlay-verify.txt`).
- `node --check` on overlay `.mjs` files (`logs/node-check.log`).
- Targeted tests on `candidate/` (serial, borrowed node_modules farm,
  removed after, 0 symlinks final): **33/33 pass** — adversarial 6 +
  auth-fixture 5 + promotion/provider 6 + auth/MLS 6 (23, part 1;
  280 s wrapper timeout interrupted the remaining files in that run,
  not a test failure) and merged deployment-layout **6/6** (4 backend
  + 2 foundation, incl. single-`Rejected`-class and both-Dockerfiles
  assertions, isolated `npm ci` runtime, foundation isolated runtime
  and strict-config tests) + privacy-embedded 4/4 (10/10, exit 0,
  part 2). Logs: `logs/targeted-part1.log`,
  `logs/targeted-deployment-privacy.log`, `logs/SUMMARY.txt`.
  `node --check`: 220 overlay `.mjs` files, 0 failures.
- Package-lock regeneration byte-identical to foundation (§3.5).

## 8. Still owed / not claimed

Full suite on exact combined 816 tree; foundation 5 preserve tests +
browser (12) + Dart suites; Android CI/emulator/APK/device (§6);
real `docker build` (both Dockerfiles) + compose smoke (Docker
unavailable here; deployment-layout simulates isolated runtime only);
real PostgreSQL rerun under `ORBIT_TEST_DATABASE_URL`; workflow
Docker-path check at push time; ChatGPT/owner review before merge to
main. Embedded/localhost only; no IdP/CI/device/APK evidence.
Flags OFF, 0/56, production 48. No push in this stage.

---

## 9. B100-C update — B75–B98 rows/status (2026-12-29)

Base for this update: union515 at `b96-stage/union` (B98).
**Flags OFF, 0/56 production-promoted, production 48 unchanged.**
No `apps/mobile` edit, no push in this slice. Rows below summarise
only what the cited reports establish; where a batch has no report
in the read set, that is stated rather than reconstructed.

| Batch | Union | Status / evidence | Still owed / gate |
|---|---:|---|---|
| B75 (CI overlay + hardening) | 482 (with B74) | Both rounds merged, overlap only `provider.mjs`, clean 3-way strict superset; targeted 31/31 (matrix §1). Hardened `digest()` in `errors.mjs`; CI overlay deleted network-context Dockerfile (later superseded, §3.2). | Real CI run on combined tree; workflow files owner-gated. |
| B76 reconciliation | overlay 270 / candidate 486 | Backend B48–B75 onto foundation `0de73441`; 9 conflicts resolved as strict supersets (§3); expected combined 816; targeted 33/33 on candidate; `node --check` 220/220. Android P17–P24 manifest-only (9 take verbatim, 3 keep, 0 both-modified). | Full suite on exact combined 816 tree; foundation preserve/browser/Dart suites; Android CI/emulator/APK/device; real `docker build`; real PostgreSQL; ChatGPT/owner review before main. |
| B77–B80 | — | No batch report for B77–B80 in the B100-C read set; status not reconstructed here. Next grounded count is B84 = 493. | Integrator to backfill rows from B77–B80 stage reports before quoting. |
| B81 OpenMLS evaluation | — | Evaluation/spike design only (`ADDA_OPENMLS_EVALUATION_B81.md`): OpenMLS primary, mls-rs fallback, MLS++ interop reference; no library integrated, no Rust compiled (no cargo), `a05` OFF. Exit bar: pinned source + `Cargo.lock` in Adda CI, official vectors for ciphersuite `0x0001`, add/remove/rejoin + offline commit fetch in lab, two-phone acceptance, keystore review, external crypto review, supply-chain pinning. | All exit criteria; owner/CI workflow commit; audit. |
| B82 MLS promotion gate | — | Promotion gate recorded (grep-verified heading in union docs); `a05` remains lab-only, real messaging disabled, no plaintext fallback. | Same B81 exit bar; no promotion on coordination ops alone. |
| B83–B84 | 493 at B84 | No batch report for B83–B84 in read set; B84 count grounded only as B85 report's base. | Backfill from stage reports. |
| B85–B88 attachments/notifications | 496 (report also cites B88 = 497 as next base — 1-file discrepancy unresolved in reports) | Streaming/resumable attachment transport, canonical 25 MiB cap, digest, grants/replay/revocation, orphan sweep — synthetic store only. Notification retry + FCM error taxonomy (fake fetch), content-free dedupKey, wakeup/coalesce, vault rewrap/previous-key, 90-day target exclusion. 6 adversarial defects fixed. Targeted 34/34; adjacent 81/83 then residuals 46/46 with identity deps. | Real S3/object-store + creds, FCM/APNs creds, KMS, Android sync/token-refresh, durable dispatch queue, session TTL vs long uploads; full suite. |
| B89–B92 calls | 500 (B93 report cites B92 base 501 — same 1-file discrepancy) | Signalling SDP/ICE allowlists + cross-message hardening (answer-requires-offer, renegotiation/ICE-restart refused, ufrag binding, nothing after EOC); hardening-off relay byte-identical. TURN ICE URL grammar, mint parity, secret hygiene, 30-mint cap preserved on moveDevice. Arbitration: answered-elsewhere, block revalidated on invite, idempotent invite/reconnect. Call state in-memory only; restart loses live calls (pinned, not faked durable). Targeted 25/25; adjacent 51/51 + 51/51. DTLS-SRTP ≠ verified E2EE. | Android WebRTC media + SDP attribute-set confirmation before `b37_webrtc_hardening`; TURN provider/host+secret; physical-device verification; durable call-state design; Muse 2 P24/P35–P36 permissions/audio/PiP; full suite. |
| B93–B95 metrics/hot-path/load | 508 | B93 bounded fail-open metrics, programmatic snapshot only, no `/metrics` route. B94 `room_state` 40→9 queries at 16 online+typing (39→9 with 1 revoked), member-count independent. B95 load harness tiers 25–500 guarded, loopback-only, 429/503 split, convergence; measured ≤50 clients only (see performance doc). Targeted 29/29; adjacent 26+1 skip, 31+1 skip. | Real-PostgreSQL tiers, uncontended baseline, refresh rotation for soak, metrics exporter + `Retry-After` contract decisions. No capacity claim. |
| B96–B98 deployment/security | 515 | Both Dockerfiles multi-stage/non-root/harmonised; compose read-only/cap-drop/internal DB network/loopback ports, app profile kept; bridge bind opt-in with private-literal + ack + trusted-proxy checks. `*_FILE` secrets fail-closed; migration ledger checksums; Caddy TLS template; DB TLS `verify-full` only. Backup manifest + dry-run retention, rollback runbook, offline lockfile audit, secrets scan 0 unallowlisted. Targeted 39/39; staging validator 61/61; deployment-layout 6/6. `npm audit` 403 — unverified. | Docker host build/compose run, DB TLS certs/CA (app profile blocked on this), base-image digest pinning, `caddy validate`, real `npm audit`, real-PG restore, backup scheduling/storage/encryption decision, staging/domain/signing/phones. |
| B99–B100 (this cycle) | 515 base | Docs/matrix/blockers/performance/Muse 2 assignment only in this slice (B100-C). No code, flag, score or promotion change. | Integration of sibling B99/B100 slices by integrator; full suite on resulting union. |

### Cross-cutting status at union515

- **Production 48/100, 0/56 promoted, all production flags OFF.**
  Nothing in B75–B98 changes that: every batch is lab/embedded/
  synthetic or template-only where a provider/host/device is needed.
- Union growth 482 (B75) → 493 (B84) → 496/497 (B88) → 500/501
  (B92) → 508 (B95) → 515 (B98); the two 1-file base discrepancies
  (B88, B92) are recorded above, not silently reconciled.
- Full suite has repeatedly been deferred ("owed next batch" in
  B85–B88 and B89–B92; not run in B93–B95 or B96–B98). Targeted +
  adjacent counts above must not be quoted as full-suite green.
- Android P17–P24 remains manifest/apply + CI/emulator/APK/device
  owed (§6); next Android work is `docs/MUSE2_NEXT_ASSIGNMENT.md`
  (P25–P40), contract-first, no backend edits.
- Owner gates consolidated in `docs/ADDA_PRODUCTION_BLOCKERS.md`.
