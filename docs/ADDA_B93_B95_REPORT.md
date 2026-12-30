# B93–B95 instrumentation / hot-path / load harness (2026-12-29)

Union 508 (B92 base 501 + metrics, load-harness-lib, 3 tests,
ADDA_PERFORMANCE_RESULTS, this report). Flags OFF, 0/56
production-promoted, production 48. No `apps/mobile`, no push,
no capacity claim: all numbers synthetic/loopback/embedded
PGlite on a shared VM.

B93 metrics: new `services/network/metrics.mjs` (bounded,
fail-open, PII/secret labels collapse to `other`, series cap
4096, frozen snapshots) wired optionally into database (pool
wait, tx, query kind/outcome, pool gauges), http (in-flight,
route-class latency, admission/closing rejections,
`app.metrics()`), rpc (`rpc_operation_ms{op,outcome}`, unknown
op collapses; existing counters unchanged) and server (one
registry, process/event-loop gauges per worker tick). No
`/metrics` HTTP route — programmatic export only; an
authenticated scrape endpoint is an owner decision.

B94 presence query batch: `room_state` collected the exact
(account,device) pairs the old per-device loops checked and
resolves them in one batched query — 40 → 9 queries at 16
online+typing members (39 → 9 with 1 revoked), member-count
independent, semantics preserved (purge/hide/blocked/blind/
exact-pair, malformed rows fail closed). Other hot paths
audited and deliberately unchanged (inbox 3, sync 8, history 7,
presence_set 2, typing_set 5, admission 1). 429 vs 503
classification checked consistent; `Retry-After` gap recorded,
not implemented (contract-visible).

B95 load harness: `scripts/load-soak.mjs` rewritten on new
`scripts/load-harness-lib.mjs` — tiers 25/50/100/250/500
(>100 `--allow-large yes`, hard cap 500), loopback-only,
duration/interval/timeout/estimated-ops guards, nearest-rank
percentiles, status-based 429/503/other split, convergence
check (contiguous seq, reader-equal), `--json`/`--md` reports,
real-PostgreSQL mode via `--database-url-env` (loopback-only,
never echoed; never connected — no PG/Docker in this VM).
Default pacing 2100 ms (under typing bucket); latencies not
comparable with MB20. Measured ≤50 clients only: clean 25c/50c
15 s runs 716/1428 attempts, 0 errors, convergence PASS, send
p95 9.8/17.4 ms; contended pair kept in record; burst 25 s
crossed typing bucket exactly (750 ok + 372×429, 0×503).
Detail: `docs/ADDA_PERFORMANCE_RESULTS.md`, `docs/LOAD_PLAN.md`;
raw `load-results/` at checkpoint stage root.

Tests on merged union (deps via temporary symlink to repo
`node_modules`, removed after): targeted b93+b94+b95 29/29;
adjacent presence/presence-scheduled/inbox/http/http-lifecycle/
rpc-admission/sweeps-metrics/database-admission 26 pass +
1 skipped; delivery/flags/rev18-b/rev19-b/rev20-b 31 pass +
1 skipped; 0 fail. Environment note: union ships without
`node_modules`; without a `services/node_modules` link,
`services/identity/provider.mjs` cannot resolve
`openid-client` (pre-existing, unrelated to these slices).
Full suite (250 test files) not run.

Blockers/next: real-PostgreSQL tiers 25→500 with LOAD_PLAN
command, uncontended 60–120 s baseline, refresh rotation for
>10 min soak, authenticated metrics exporter decision,
Retry-After contract decision, inbox.syncAll batching design.
