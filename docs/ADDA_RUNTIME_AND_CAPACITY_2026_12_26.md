# ADDA independent runtime and capacity review — 2026-12-26

Base: `codex/adda-mb11-ma32-review` at `ba5a00be671a7023a614869b586ddb4d8750a8df` (Android rescue + REV06). Separate review branch; no deployment, no main merge.

## Runtime changes

- Replace the fixed-rate asynchronous worker interval with a single-flight, fixed-delay loop. Slow jobs no longer accumulate overlapping ticks in one process. Catch synchronous and asynchronous diagnostics failures. On SIGTERM/SIGINT, stop scheduling, close/drain the HTTP server and active worker, then close the database. A 30-second hard deadline exits nonzero on a wedged shutdown. This does not provide cross-process worker ownership; database claim/idempotency rules and a distributed deployment review remain necessary.
- Refresh rate limiter now checks the global budget before allocating token entries, uses SHA-256 fingerprints and monotonic time, caps resident key count at 12,000, prunes expired keys and does not evict live entries or let repeated per-token-denied requests exhaust the global budget. Existing 30/min per-token and 6000/min global admission remain. A trusted production edge must independently enforce per-source abuse protection; the in-process limiter is not a distributed DDoS solution.
- Add `scripts/load-soak-pg.mjs`, isolated disposable PostgreSQL fixture, explicit opt-in, loopback only, random schema cleanup, bounded clients/duration, response timeouts, per-operation latency distributions, per-client participation, error/rate-limit reporting. Synthetic content only.

## Tests actually executed

- Final local Node test suite on disposable native PostgreSQL 17.12: **146 total, 144 passed, 0 failed, 2 skipped** (Docker backup/restore and gated Dart runtime scenario). Eight new scheduler/limiter regression tests pass. `git diff --check` and syntax checks clean.
- Lab server started, health/readiness checked, SIGTERM exited 0 with the scheduler/shutdown patch. No deployed-mode claim.
- The candidate at the base SHA already has green GitHub PostgreSQL/embedded/browser/Dart tests. Candidate Android APK jobs remain separate from this review; CI must be rerun or verified for any final integrated commit.

## Real PostgreSQL load experiment

Isolated local PostgreSQL and Node limited to the same two CPU cores via taskset, not a 4 GB host memory cap. Synthetic lab sessions and small envelopes, loopback HTTP. Each cycle sends typing, message, sync, room-state RPC. Staggered clients, rooms of approximately 16. Baseline short experiments (earlier lab driver):

| Clients | Duration | Cycle | Successful / attempted | Send p95 | Send p99 | App peak RSS |
| --- | --- | --- | --- | --- | --- | --- |
| 25 | 15 s | 5 s | 300/300 | 21.5 ms | 43.5 ms | 114 MB |
| 100 | 20 s | 5 s | 1600/1600 | 38.4 ms | 66.8 ms | 239 MB |
| 250 | 25 s | 10 s | 2500/2500 | 54.9 ms | 181.9 ms | 241 MB |
| 500 | 30 s | 10 s | 6000/6000 | 482.7 ms | 579.1 ms | 261 MB |

Repeat using new driver, before refresh limiter change (no refresh calls in the workload): 500/500 clients exercised, minimum 3 cycles, 6052/6052 successful, zero reported errors or rate limits, 200.5 successful RPC/s, send p50 191.8 ms/p95 479.6 ms/p99 726.3 ms/max 1199.9 ms; sync p95 478.4 ms, application peak RSS 275 MB (does not include PostgreSQL memory). Exact repeat command:

```sh
ADDA_DISPOSABLE_LOAD_ACK=1 ORBIT_TEST_DATABASE_URL=postgresql://<disposable-local-user>@127.0.0.1:55432/postgres \
  taskset -c 0,1 node scripts/load-soak-pg.mjs --clients 500 --duration 30 --interval-ms 10000 --json report.json
```

These are not production capacity certification. Next: exact target host and memory cap, TLS, production identity, refreshed/revoked sessions, real attachment storage, worker activity, long-duration soak (including reconnects, bursts, restarts and DB memory), p95/p99 targets, independently tested backup/restore, provider costs and monitored staged pilot. No credentials/providers/host purchased or used.
