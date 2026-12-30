# Adda performance results — DRAFT (B95-C, 2026-12-29)

> **Synthetic, loopback, embedded database, shared VM.**
> Every number below comes from `scripts/load-soak.mjs` driving
> synthetic clients against a synthetic fixture bound to
> 127.0.0.1 on one shared development VM. These numbers are a
> regression reference for the fixture. They are **not**
> production capacity, **not** a 500-concurrent-user result,
> and must not be quoted as either. No 100/250/500-client run
> and no real-PostgreSQL run has been performed yet; the exact
> command for the latter is in `docs/LOAD_PLAN.md`.

## Method (B95-C harness)

- Fixture: embedded PGlite (single-process WASM PostgreSQL,
  disk temp dir), `migrate()` + `sessions()` +
  `createNetworkServer()` with pinned lab flags, synthetic
  accounts/devices, rooms of 16, synthetic sessions.
- Load: per client `typing_set → send → sync → room_state`
  over `POST /v1/rpc`, paced by `--interval-ms`, starts
  staggered evenly across `min(interval, duration/2)`.
  **This stagger differs from the pre-B95 harness** (which
  clustered starts at `(index % 16) * 60 ms`): arrivals are
  smoothed, so B95-C latencies are **not comparable** with
  MB20 (2026-12-22) numbers, which also used 1100 ms pacing
  that exceeds the 30/min `typing_set` bucket. Default pacing
  is now 2100 ms (≈28.6 cycles/min, under all buckets).
- Latency: successful ops only, nearest-rank percentiles
  (pre-B95 used a `floor(q·n)` index). Failed/limited attempts
  are in the class counts, not the percentiles.
- Errors classified by HTTP status: 429 `rate_limited_429`
  (per-session buckets) vs 503 `unavailable_503` (inflight
  shedding / auth fail-closed) vs `other`. Pre-B95 collapsed
  429 and 503 into one count because both use code
  `rate_limited`.
- Convergence: after load, two readers per room page `sync`
  from seq 0; each must see exactly the successful sends as
  contiguous seq `1..N`, identical across readers.
- Hardware/environment: shared Linux x64 VM, Node v24.22.1,
  4 vCPUs visible / ~8 GB RAM, **not dedicated** — sibling
  work was running during these runs (1-minute load average
  recorded per run where available). RSS is the whole harness
  process including the embedded database and load clients,
  not the server alone.

Raw JSON+Markdown per run: `load-results/b95c-*.json/.md`.

## Runs

### Tier pacing (interval 2100 ms, convergence on)

| Run | Clients | Dur | Attempts | ok | 429 | 503 | other | Conv | send p50/p95/p99 ms | sync p50/p95/p99 ms | RSS MB | Load avg 1m |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|
| r2 | 25 | 15 s | 716 | 716 | 0 | 0 | 0 | PASS (2 rooms) | 6.2 / 9.8 / 14.8 | 6.7 / 9.8 / 16.1 | 476→550 | 1.45 |
| r2 | 50 | 15 s | 1428 | 1428 | 0 | 0 | 0 | PASS (4 rooms) | 5.6 / 17.4 / 37.2 | 6.2 / 17.0 / 39.6 | 517→636 | 1.39 |
| contended | 25 | 15 s | 356 | 356 | 0 | 0 | 0 | PASS (2 rooms) | 170.7 / 6981.5 / 8191.2 | 172.9 / 7836.1 / 8102.5 | 533→517 | n/a (host load ≈5.7 observed) |
| contended | 50 | 15 s | 420 | 420 | 0 | 0 | 0 | PASS (4 rooms) | 2025.5 / 2977.1 / 3507.4 | 1975.5 / 3001.9 / 3792.8 | 504→504 | n/a |

The contended pair ran while sibling test suites saturated
the shared VM; cycles per client fell to 2–4 (vs 7–8) and p95
rose by ~3 orders of magnitude, with zero errors and
convergence still passing. They are kept in the record
deliberately: on this class of host, co-tenant load dominates
the result, which is exactly why none of these numbers can be
read as capacity. The r2 pair is the cleaner reference, still
on a shared host at load ≈1.4.

At smoothed 2100 ms pacing, 25→50 clients roughly doubled
p95 (send 9.8→17.4 ms) with no errors; per-op n was 179 (25c)
and 357 (50c), so p99 is a handful of samples. Setup
(migrate + seed + issue sessions) took 5.2–5.5 s in the r2
runs and is excluded from latencies.

### Burst pacing (25 clients, interval 250 ms, convergence off)

Convergence is off here because burst readers would share the
60/min sync bucket with their load-phase syncs.

| Dur | Attempts | ok | 429 | 503 | other | send p50/p95/p99 ms | typing p50/p95/p99 ms | RSS MB |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 15 s | 2616 | 2616 | 0 | 0 | 0 | 139.2 / 177.6 / 195.0 | 138.4 / 173.5 / 199.4 | 477→606 |
| 25 s | 4488 | 4116 | 372 | 0 | 0 | 134.7 / 169.8 / 194.7 | 139.7 / 177.5 / 200.6 | 538→658 |

At 250 ms pacing the cycle itself takes ~560 ms (4 ops
queueing in embedded PGlite, p50 ≈140 ms each), so clients
complete ~1.8 cycles/s. The 25 s run crosses the 30/min
`typing_set` bucket: exactly 750 typing successes
(25 × 30) and 372 `typing_set:rate_limited_429:rate_limited`,
zero 503, zero other — live proof the 429/503 split works.
No 503 shedding was observed at ≤50 clients; the 256-handler
inflight cap is not reachable at this scale/pacing and its
classification is covered by unit tests, not by a live run.

## What is NOT established

- **500-client anything.** The harness now accepts the
  25/50/100/250/500 tiers (above 100 needs `--allow-large
  yes`, hard cap 500), but only 25/50 have been run, embedded
  and loopback. 100/250/500 remain unrun.
- **Real-PostgreSQL behaviour.** `--database-url-env` mode
  (loopback-only, random schema dropped on exit, `--pool-max`)
  is implemented and guard-tested, but this VM has no
  PostgreSQL and no Docker, so it has never connected. Exact
  500-client command: `docs/LOAD_PLAN.md`.
- **Production capacity** in any form: no TLS/network/devices,
  one process, in-memory presence/typing, no attachments,
  calls media, push or encryption in the load mix, smoothed
  synthetic arrivals, shared host.
- **Soak/memory behaviour**: longest run 25 s. Runs over
  10 minutes additionally need refresh-token rotation in the
  loop (access tokens expire; still open).
- **Synchronized-burst behaviour** (all clients at once): the
  smoothed stagger deliberately avoids it; burst pacing above
  is the closest probe and still staggers starts.

## Next measurements, in order

1. Same tiers (25/50/100) on an uncontended host, 60–120 s,
   to get a stable embedded regression baseline.
2. Real-PostgreSQL tiers 25→50→100→250→500 on one host with
   the `LOAD_PLAN.md` command, recording PG version,
   `max_connections`, pool size, CPU/RAM and 503 counts
   (expect shedding at 500 if op latency exceeds pacing,
   given the 256-handler inflight cap).
3. Refresh rotation, then a ≥30 min soak for RSS/cursor
   behaviour.

## Integrator update (B93–B95 union, 2026-12-29)

This document was integrated unchanged from slice C except for
this note; the integrator ran no new load tiers. Raw artifacts
(`load-results/b95c-*.json/.md`, 12 files) ship at the B95
checkpoint stage root / in the checkpoint ZIP, not inside the
union tree. Context from the sibling slices, same limits as
above: B93 adds in-process metrics (programmatic snapshot only,
no scrape endpoint) so future runs can record DB pool/query,
HTTP and RPC latency from inside the server; B94 cut
`room_state` from 40 to 9 queries at 16 online+typing members
(embedded PGlite query count, member-count independent). Neither
changes the not-established list: no 100/250/500-client run, no
real-PostgreSQL run, no production capacity claim.

---

## B100-C update — B93–B95 + REV15/REV18 comparison (2026-12-29)

> **No capacity claim.** Everything below is synthetic, loopback,
> embedded or otherwise non-production. Production remains 48,
> 0/56 promoted, flags OFF. Do not quote any figure here as
> 500-user, 500-concurrent, or production capacity.

### B93–B95 (already detailed above; summary for comparison)

- B93: in-process metrics only (bounded, fail-open, programmatic
  snapshot, no scrape endpoint) — instrumentation for future runs,
  not a performance result.
- B94: `room_state` 40 → 9 queries at 16 online+typing members
  (39 → 9 with 1 revoked), member-count independent, embedded
  PGlite query count, semantics preserved. Query-count reduction,
  not a latency or capacity measurement.
- B95 clean runs (shared VM, loopback, embedded PGlite, smoothed
  2100 ms pacing, 15 s): 25 clients / 716 attempts / 0 errors /
  convergence PASS / send p95 9.8 ms; 50 clients / 1428 attempts /
  0 errors / convergence PASS / send p95 17.4 ms. Contended pair
  and burst/429 runs are in the table above and are part of the
  record. **≤50 clients only; 100/250/500 unrun; real PostgreSQL
  never connected in this VM.**

### REV15 / REV18 (earlier baselines, as reported to B100-C)

These predate the B95 harness. Method, pacing, percentile and
error-classification differences (see Method section) mean they
are **not directly comparable** with B95 numbers, and internal
inconsistencies noted below are unresolved — they are recorded,
not averaged away.

| Baseline | Reported shape | Reported result | Caveat |
|---|---|---|---|
| REV15 | 500 clients / 32 rooms / 30,056 requests / 120 s / 8 s intervals | 3,514 rotations, 7,514 echoes, converged, 0 errors | 5 s-interval heavier variant was inconsistent, with 503s; the clean 8 s result does not establish headroom at tighter pacing. Synthetic/loopback class of run; not production capacity, not real devices/TLS/PostgreSQL evidence for a 500-concurrent claim. |
| REV18 | Presence query reduction | 36 → 5 queries | Reported as inconsistent/mixed across runs. Superseded in direction by B94's member-count-independent 40 → 9 for `room_state`, but the two counts measure different code paths/shapes and must not be chained into a single "36→5→9" claim. |
| B95 (for contrast) | 25/50 clients, 15 s, 2100 ms smoothed pacing, embedded PGlite | 716/1428 attempts, 0 errors, send p95 9.8/17.4 ms, convergence PASS | Deliberately smaller and cleaner; proves harness + fixture regression behaviour at ≤50, nothing about 500. |

### Reading the three together — what is and is not established

- Established: the fixture/harness can run cleanly at small scale
  (B95 ≤50) and, in the REV15 shape, a large synthetic client
  count at loose 8 s pacing converged with 0 errors; presence/
  `room_state` query counts have been reduced (REV18 direction,
  B94 pinned).
- Not established: behaviour at 5 s or tighter pacing at 500
  (REV15 variant shed 503s inconsistently), a consistent REV18
  presence figure, any 100/250/500 B95-harness tier, real-
  PostgreSQL behaviour, TLS/network/device costs, attachments/
  calls/push/encryption in the mix, soak/memory beyond 25 s, or
  production capacity in any form. The 256-handler inflight cap
  (`LOAD_PLAN.md`) predicts 503 shedding at 500 if op latency
  exceeds pacing; that is a hypothesis to measure, not a result.
- Next, in order (unchanged from above): uncontended 25/50/100
  embedded baseline 60–120 s; real-PostgreSQL 25→50→100→250→500
  via the exact `LOAD_PLAN.md` command recording PG version,
  `max_connections`, pool, CPU/RAM and 503 counts; refresh
  rotation then ≥30 min soak. Until then the honest headline is:
  **clean synthetic ≤50 (B95), one clean loose-pacing synthetic
  500 shape with an inconsistent heavier variant (REV15), mixed
  presence counts (REV18) — no capacity claim.**
