# Adda network core — load/soak plan

Synthetic only, loopback only. Companion script: `load-soak.mjs`
(same directory). Nothing here touches a real server, real accounts,
or real message content; envelopes are a fixed synthetic packet.

## What the script does

Boots the exact fixture the test suite uses:

1. Embedded PGlite (from `repo/services/network/node_modules`) in a
   temp dir, `migrate(db)` from `services/network/database.mjs`.
2. Seeds synthetic accounts/devices and group rooms of 16 members
   (group cap is 32) directly in SQL, like `test/delivery.test.mjs`.
3. `sessions(db)` + `session.issue({issuer:"test", subject, deviceId})`
   per client — synthetic sessions, no identity provider.
4. `createNetworkServer(session, {host, port:0})` from
   `services/network/http.mjs` — the server itself refuses
   non-loopback binds; the script additionally refuses any
   `--host` outside `127.0.0.1` / `::1` / `localhost` (exit 2).
5. Each client loops until the deadline:
   `typing_set` → `send` (rev 1, fresh clientId) → `sync` (cursor
   advances) → `room_state`, all `POST /v1/rpc`
   `{version:1, op, data}` with `Authorization: Bearer <access>`,
   paced by `--interval-ms` (default 1100 ms) with staggered starts.

Reports per-op latency `n/p50/p95/p99/max/mean` (ms), error counts
by `op:code`, `rate_limited` count separately, and RSS samples
every 5 s. Exit 1 if any non-rate-limit error occurred.
`--json out.json` writes the same report to a file.

## Rate-limit reality check

`rpc.mjs` token buckets per session: send 60/min, typing_set
30/min, room_state 60/min. Default pacing (1 cycle / 1.1 s) stays
under all three. Lowering `--interval-ms` below ~2000 ms will hit
the typing bucket first — that measures the limiter, not the core.
To load beyond the buckets, raise limits in a throwaway branch or
add clients (limits are per session), and say so in the report.

## Test matrix

| Run | Clients | Duration | Purpose |
|---|---|---|---|
| Smoke | 8 | 10 s | Script/fixture sanity (done: 0 errors) |
| Baseline | 16 | 60 s | One full room, reference percentiles |
| Multi-room | 64 | 120 s | 4 rooms, cross-room contention |
| Soak | 32 | 1800 s | Memory growth, cursor/sync behaviour over time |
| Burst | 64 | 60 s, interval 250 ms | Limiter behaviour; expect rate_limited > 0, errors = 0 |

Commands:

```sh
node load-soak.mjs --clients 16 --duration 60 --json baseline.json
node load-soak.mjs --clients 64 --duration 120 --json multiroom.json
node load-soak.mjs --clients 32 --duration 1800 --json soak.json
node load-soak.mjs --clients 64 --duration 60 --interval-ms 250
```

## Pass criteria (proposed, tune after baseline)

- Zero non-rate-limit errors at baseline/multi-room/soak pacing.
- send p95 < 250 ms, sync p95 < 250 ms on embedded PGlite
  (note: PGlite is single-process WASM Postgres — numbers are a
  regression reference, not production capacity).
- Soak RSS growth < 20% after warm-up; no monotonic climb.
- Burst run: only `rate_limited` rejections, recovery after.

## Known limitations

- Embedded PGlite serializes transactions differently from real
  PostgreSQL 17 with a connection pool; rerun against disposable
  loopback Postgres (`ORBIT_TEST_DATABASE_URL` pattern in
  `test/database-fixture.mjs`) before quoting capacity numbers.
  The script currently boots PGlite only — adding a real-PG mode
  is the first follow-up.
- HTTP `connection: close` per response (by design in http.mjs),
  so TCP/TLS costs of a real deployment are not represented.
- Access tokens live 10 minutes: soak runs >10 min will start
  failing `sign_in` unless refresh rotation is added to the loop
  (`POST /v1/session/refresh {refresh}`). Second follow-up.
- Presence/typing/availability/calls are in-memory per process;
  this measures one process only.
- No attachments, calls media, push, or encryption in scope.

## Safety

- Loopback bind enforced twice (script + `createNetworkServer`).
- Synthetic accounts, synthetic envelope, temp DB deleted on exit.
- Do not add a remote-target mode. If staging load testing is ever
  wanted, it needs its own reviewed plan after auth/encryption gates.

## Measured results (MB20, 2026-12-22, embedded PGlite, loopback)

Synthetic only. Embedded single-process PGlite serializes
transactions, so these numbers bound the test fixture, not a
PostgreSQL deployment. No 500-user capacity claim follows.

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
