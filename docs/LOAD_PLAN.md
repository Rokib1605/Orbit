# Adda network core — load/soak plan

Synthetic only, loopback only. Companion scripts:
`scripts/load-soak.mjs` (fixture + run) and
`scripts/load-harness-lib.mjs` (guards, percentiles,
429-vs-503 classification, convergence, markdown; unit-tested
with a fake transport in
`services/network/test/b95-c-load-harness.test.mjs`).
Nothing here touches a real server, real accounts, or real
message content; envelopes are a fixed synthetic packet.
Measured runs are recorded in `docs/ADDA_PERFORMANCE_RESULTS.md`.

## What the script does

Boots the exact fixture the test suite uses:

1. Embedded PGlite (from `services/network/node_modules`) in a
   temp dir, or disposable loopback PostgreSQL with
   `--database-url-env <ENV_NAME>` (random `orbit_load_*`
   schema, dropped on exit; `--pool-max 1..32`, default 8).
   `migrate(db)` from `services/network/database.mjs` either way.
2. Seeds synthetic accounts/devices and group rooms of 16 members
   (group cap is 32) directly in SQL, like `test/delivery.test.mjs`.
3. `sessions(db)` + `session.issue({issuer:"test", subject, deviceId})`
   per client — synthetic sessions, no identity provider.
4. `createNetworkServer(session, {host, port:0})` from
   `services/network/http.mjs` — the server itself refuses
   non-loopback binds; the script additionally refuses any
   `--host` outside `127.0.0.1` / `::1` / `localhost` (exit 2).
   Lab feature flags are pinned explicitly (REV-20).
5. Each client loops until the deadline:
   `typing_set` → `send` (rev 1, fresh clientId) → `sync` (cursor
   advances) → `room_state`, all `POST /v1/rpc`
   `{version:1, op, data}` with `Authorization: Bearer <access>`,
   paced by `--interval-ms` (default 2100 ms, see below) with
   starts staggered across the interval.
6. Reader convergence (default `--converge yes`): after the load
   phase, two members per room page `sync` from seq 0 and must
   each see exactly the successful sends as contiguous
   seq `1..N`, identical across both readers. Any non-ok page
   (including a 429 from the sync bucket) is a failed check,
   never a silent pass.

Reports per-op latency `n/min/p50/p95/p99/max/mean` (ms,
nearest-rank, successful ops only — labelled as such),
attempts/successes, error counts by `op:class:code`, and RSS
samples every 5 s. `--json out.json` and `--md out.md` write
the same run as JSON and Markdown, both carrying the
synthetic/loopback/not-capacity labelling, database kind,
environment (node/platform/CPUs/RAM), setup/load/convergence
wall times, cycles per client, sends per room and cleanup
outcome.

Error classification is by HTTP status, never code alone:
`rpc.mjs` per-session buckets answer **429** `rate_limited`,
`http.mjs` inflight shedding (default cap 256 concurrent
handlers) answers **503** `rate_limited`, and auth fail-closed
answers **503** `auth_unavailable`. The pre-B95 harness
collapsed all three into one `rateLimited` count; that field
now means 429 only, with `unavailable503` separate.

Exit codes: 0 = no `other`-class errors, at least one success,
convergence passed or skipped. 429/503 alone do not fail the
run (limiter/shedding behaviour is a measured outcome) but are
always reported. 1 = a check above failed or cleanup failed.
2 = refused arguments.

## Safety caps (refused, never clamped)

- Clients 2..500; tiers 25/50/100/250/500. Above 100 needs
  `--allow-large yes`.
- Duration 5..3600 s; above 300 s needs `--allow-long yes`.
- Interval 250..60000 ms; request timeout 1000..30000 ms.
- Estimated operations (clients × cycles × 4 ops) capped at
  2,000,000 — 500 clients × 3600 s at default pacing refuses.
- Loopback only, twice (script + server). No remote-target
  mode exists. The database URL is read from a named
  environment variable (never the command line), must be
  loopback PostgreSQL, and query parameters refuse except
  `sslmode=disable` so `?host=` cannot redirect it.
- Strict flags (REV-18/19): documented flags only, each once,
  each with a value, decimal integers only.

## Rate-limit reality check

`rpc.mjs` fixed-window buckets per account+device per minute:
send 60, typing_set **30**, sync 60, room_state 60. Default
pacing (1 cycle / 2.1 s ≈ 28.6/min) stays under all four. The
old 1100 ms default (≈54/min) exceeded the typing bucket after
~33 s — earlier text here wrongly claimed it stayed under.
Lowering `--interval-ms` below ~2000 ms measures the limiter,
not the core. To load beyond the buckets, raise limits in a
throwaway branch or add clients (limits are per session), and
say so in the report. Note convergence readers share the sync
bucket with their load-phase syncs: a room needing >60 sync
pages (6000 events at limit 100) cannot converge-check within
one window.

Also note `http.mjs` admits at most 256 concurrent handlers
(`maxInflight`, hard max 256) and 512 sockets. A 500-client run
whose op latency exceeds its pacing will shed with 503s; that
is a real finding about this process shape, reported as
`unavailable_503`, not hidden inside `rateLimited`.

## Test matrix

| Run | Clients | Duration | Purpose |
|---|---|---|---|
| Smoke | 8 | 10 s | Script/fixture sanity |
| Tier | 25 | 60 s | Reference percentiles + convergence |
| Tier | 50 | 60 s | Embedded-DB serialization knee |
| Tier | 100 | 120 s | Multi-room contention |
| Tier | 250 | 300 s, `--allow-large yes` | Real-PG only (see below) |
| Tier | 500 | 300 s, `--allow-large yes` | Real-PG only; expect 503 shedding if latency > pacing |
| Soak | 32 | 1800 s, `--allow-long yes` | Memory growth (blocked on token refresh, below) |
| Burst | 25 | 10 s, interval 250 ms, `--converge no` | Limiter behaviour; expect 429 > 0, other = 0 |

Commands (from repo root; `npm ci` in `services/network` first):

```sh
node scripts/load-soak.mjs --clients 25 --duration 60 \
  --json load-25.json --md load-25.md
node scripts/load-soak.mjs --clients 50 --duration 60 \
  --json load-50.json --md load-50.md
node scripts/load-soak.mjs --clients 100 --duration 120 \
  --json load-100.json --md load-100.md
node scripts/load-soak.mjs --clients 25 --duration 10 \
  --interval-ms 250 --converge no --json burst.json --md burst.md
```

### Real-PostgreSQL 500-client run (exact command, not yet run)

Requires a disposable loopback PostgreSQL the operator owns
(e.g. a throwaway local cluster/container bound to 127.0.0.1).
The harness creates and drops its own schema; the named
database itself must be disposable. Record host CPU/RAM, PG
version, `max_connections` and pool size alongside the output,
and run tiers in order (25 → 50 → 100 → 250 → 500) on the same
host before quoting any of them:

```sh
export ORBIT_TEST_DATABASE_URL='postgres://<user>:<password>@127.0.0.1:5432/<disposable_db>'
node scripts/load-soak.mjs --clients 500 --allow-large yes \
  --duration 300 --interval-ms 2100 \
  --database-url-env ORBIT_TEST_DATABASE_URL --pool-max 8 \
  --json load-pg-500.json --md load-pg-500.md
```

Even a clean run of that command is synthetic loopback load
from one host process: it bounds this server shape, it does
not establish production capacity for 500 concurrent users
(no TLS, no network, no real devices, no attachments/calls/
push/encryption, one process, in-memory presence).

## Pass criteria (proposed, tune after baseline)

- Zero `other`-class errors and convergence PASS at tier pacing.
- send/sync p95 < 250 ms on embedded PGlite at 25 clients on an
  uncontended host (PGlite is single-process WASM Postgres —
  numbers are a regression reference, not production capacity).
- Soak RSS growth < 20% after warm-up; no monotonic climb.
- Burst run: only 429 rejections, `other` = 0, recovery after.

## Known limitations

- Embedded PGlite serializes transactions differently from real
  PostgreSQL with a connection pool; use the real-PG mode above
  before quoting capacity numbers. As of B95-C that mode is
  implemented and unit-tested at the guard level but has not
  been run against a real PostgreSQL in this VM (none present).
- HTTP `connection: close` per response (by design in http.mjs),
  so TCP/TLS costs of a real deployment are not represented.
- Access tokens live 10 minutes: runs >10 min will start
  failing `sign_in` unless refresh rotation is added to the
  loop (`POST /v1/session/refresh {refresh}`). Still open;
  `--allow-long` does not fix it, it only acknowledges it.
- Presence/typing/availability/calls are in-memory per process;
  this measures one process only.
- Latency percentiles cover successful ops only; shed/limited
  attempts appear in the class counts, not the percentiles.
- No attachments, calls media, push, or encryption in scope.

## Safety

- Loopback bind enforced twice (script + `createNetworkServer`).
- Synthetic accounts, synthetic envelope, temp DB / random
  schema deleted on exit, cleanup outcome in the report.
- Do not add a remote-target mode. If staging load testing is
  ever wanted, it needs its own reviewed plan after
  auth/encryption gates.

## Measured results (MB20, 2026-12-22, embedded PGlite, loopback)

Synthetic only. Embedded single-process PGlite serializes
transactions, so these numbers bound the test fixture, not a
PostgreSQL deployment. No 500-user capacity claim follows.
(Pre-B95 percentile method; see ADDA_PERFORMANCE_RESULTS.md
for B95-C runs and method notes.)

| Clients | Duration | send p50/p95/p99 ms | sync p50/p95/p99 ms | Errors | Rate-limited | RSS |
|---|---|---|---|---|---|---|
| 25 | 20 s | 14.1 / 56.4 / 82.4 | 15.3 / 63.3 / 87.5 | 0 | 0 | 475→563 MB |
| 50 | 20 s | 418.9 / 525.9 / 572.1 | 416.1 / 525.8 / 562.9 | 0 | 0 | 490→591 MB |

The 25→50 client latency jump is the embedded-database
serialization bottleneck (all ops degrade together, including
in-memory typing_set, because each RPC resolves the session in a
database transaction). Before any capacity statement, rerun
25/50/100/250 (and 500 if the host permits) against real
PostgreSQL in disposable staging with the same script shape,
recording CPU, DB connections (pool max 8 default), queue depth
(`workers.health()`) and reconnection behaviour. Registered
users, daily actives and simultaneous connections are different
numbers; 500 registered does not imply 500 concurrent.
