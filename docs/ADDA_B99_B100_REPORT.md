# B99–B100 verification / reporting (2026-12-29)

Union 520 (B98 515 + 4 new docs + this report; 3 stale-fixture
fixes, integration-matrix + performance-results updated).
Flags OFF, 0/56 production-promoted, production 48. No
`apps/mobile`, no push. Local-only beyond backend B74 pushed
@`e2ea9afb`; Android P21–P24 @`9ba655e9`; ChatGPT candidate
@`0de73441` PR #21 (per brief).

## B99 full sharded suite

All 253 `*.test.mjs` (all under `services/network/test/`),
10 serial shards, Node v24.22.1, ~58 min, embedded PGlite.
First pass: 1474 tests — 1463 pass / 8 fail / 3 skipped.
After classification + reruns: **1471 pass / 0 fail /
3 skipped** (skips env-gated: real-PostgreSQL ×2, Dart
loopback). No real product defect found.

Shard files/tests/pass/fail/skip: 0:25/135/135/0/0 ·
1:26/135/133/1/1 · 2:26/139/136/1/2 · 3:26/168/168/0/0 ·
4:25/148/146/2/0 · 5:25/155/155/0/0 · 6:25/150/148/2/0 ·
7:25/149/149/0/0 · 8:25/147/146/1/0 · 9:25/148/147/1/0.

8 first-pass fails classified: 5 environment setup (two
node_modules copies → distinct openid-client instances;
missing @simplewebauthn/server) — fixed to single-copy
`services/node_modules`, not a union defect. 3 stale fixtures
vs later stricter rules, fixture-only fixes, rules untouched,
each reproduced first: b36-c BF1 (B94 batched devices query),
adversarial-rev03 REV-03 (B83 credential-thumbprint binding),
b11-b AG2 (B83 commit replay-hash). Rerun 19/19.

Also: staging validator 61/61, deployment-layout 6/6,
`node --check` 373/373 `.mjs` clean.

Limits: embedded PGlite only — no real-PG/CI/browser/Dart/
APK/device/provider claim. Borrowed node_modules ≠ lockfile
install; clean `npm ci` + CI on exact integrated tree owed.
Combined-tree (~816 files) build/test not run.

## B100 reporting docs

- `docs/MUSE1_LIVE_STATUS.md` — branches/SHAs, scores,
  evidence, blockers, Muse 2 status, next 3 tasks.
- `docs/MUSE1_B75_B100_REPORT.md` — per-milestone evidence
  vs not-verified. Source discrepancies flagged, not hidden
  (B88 union 496 vs 497; B92 500 vs 501).
- `docs/ADDA_INTEGRATION_MATRIX.md` — §9 B75–B98 rows added,
  prior content preserved verbatim.
- `docs/ADDA_PRODUCTION_BLOCKERS.md` — 13 owner gates with
  evidence needed / unblock owner / parallel work.
- `docs/ADDA_PERFORMANCE_RESULTS.md` — B93–B95 local ≤50c
  synthetic vs REV15 500c baseline vs REV18; no capacity claim.
- `docs/MUSE2_NEXT_ASSIGNMENT.md` — P25–P40 derived sequence
  (contract-first, Android-only); integrator to confirm order
  before sending.

## Next

1. Owner-presence window: push union520 checkpoint branch,
   verify SHA, CI on exact tree (PG/browser/Dart/embedded).
2. Combined-tree assembly (foundation + overlay + Android
   P17–P24 manifest) + draft PR; never merge PR #18 raw.
3. Owner-gate packet: Zitadel/domain/App Links, OpenMLS
   audit, FCM/KMS/object-store/TURN, staging/signing/phones,
   Docker/DB-TLS, workflow files. Clearing one gate promotes
   nothing; production stays 48 until evidence lands.
