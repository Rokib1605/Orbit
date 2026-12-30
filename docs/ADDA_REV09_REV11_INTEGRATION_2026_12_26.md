# Independent ADDA review integration — 2026-12-26

Base: `codex/adda-mb11-ma32-review` at `93e80194c81f0c93e38f2488f83fb78a91f72cf7`. Integration candidate only, no merge to main, force-push to any branch, deployment or purchase. Muse branches remain separate. Scope register: [full product acceptance](ADDA_FULL_PRODUCT_ACCEPTANCE_2026_12_26.md); Alpha 1+2 is not the full original 56-feature product.

## Independent review fixes

| Batch | Review head | CI evidence | Fixes |
|---|---|---|---|
| REV09 | `4311ff9ed628945e3177c2408d38a76154e5aff6` | [PR 13](https://github.com/Rokib1605/Orbit/pull/13), [run 51983836735](https://github.com/Rokib1605/Orbit/actions/runs/51983836735), PG + embedded green | Enrollment admission reserved before asynchronous operations; source/key caps remain effective under concurrent bursts. |
| REV10 | `db8b5281f4e3f65a4fccf4069614f4dc39f0054e` | [PR 14](https://github.com/Rokib1605/Orbit/pull/14), [run 51984594134](https://github.com/Rokib1605/Orbit/actions/runs/51984594134), PG + embedded green | Readiness single-flight and fail closed; keep HTTP admission slot until actual handler completion even if client disconnects; drain before closing; reserve device approval account capacity across audit-commit/publication gap. |
| REV11 | `44761917b54da496ab8dedc2f389092640cdbda7` | [PR 15](https://github.com/Rokib1605/Orbit/pull/15), [run 51985175685](https://github.com/Rokib1605/Orbit/actions/runs/51985175685), PG + embedded green | Separate production OIDC helper from legacy SQLite/fixture module; pin network runtime dependencies; allowlisted container files and strict loopback deployment topology; isolated production module-import check; exact accessible RSVP emulator selector (no app code change). |

Combined native PostgreSQL 17.12 suite: **160 tests, 158 pass, 0 fail, 2 skip**, 35.1 seconds. Skips: Docker backup/restore requiring actual Docker, externally gated Dart scenario. All three review heads independently green on GitHub (separate from combined candidate). Final combined candidate CI must run. Docker/Caddy unavailable locally; actual image build and compose/up/TLS/backup rehearsal not claimed. Offline npm dry-run passed; local clean install lacked one cached package (xtend), GitHub dependency install/test jobs passed.

Previous candidate (93e80194): network-lab APK and emulator [run 51983599975](https://github.com/Rokib1605/Orbit/actions/runs/51983599975) green; USB alpha [run 51983599967](https://github.com/Rokib1605/Orbit/actions/runs/51983599967) built APK and passed formerly failing heart assertion and actual peer response before stale RSVP label selector failed. REV11 replaces obsolete visual label with app's existing accessibility label, preserves real server vote assertion; rerun required. 1454 Flutter tests passed, 37 skipped on earlier reviewed candidate. No physical-phone or actual real-provider acceptance claim.

## Mixed load (real disposable PostgreSQL)

Updated `scripts/load-soak-pg.mjs` retains original synthetic loopback workload and supports optional active refresh rotation and actual scheduled-dispatch worker. Every refresh pair must rotate successfully; no ambiguous refresh replay. Report counts all rate limits; a nonzero rate limit or failed operation fails the experiment. Scheduled rows are verified sent after worker drains.

Prior pure messaging run: 500 clients, 120s, 10s cycle, 24,072/24,072 RPC, 200.3 RPC/s, send p50 13.3 ms/p95 492.9/p99 588.4 ms, application RSS 278 MB. No real provider/worker/refresh load. New mixed stress run: both app and database restricted to same two CPU cores, 500 clients, 60s, 10s cycle, refresh every 2 cycles, worker every 5s. **Failed**: 10,114/10,700 messaging RPC succeeded, 586 messaging admission denials; refresh attempts 1,370, success 1,305 (65 rate-limit denials, only 435 clients rotated); 651 total denials. Successful message send p50 660.6/p95 1794.6/p99 2643.9 ms; app RSS 304 MB, DB excluded; 7 worker ticks, 0 worker errors, 32/32 seeded scheduled rows sent. This reveals admission saturation under this mixed profile; no change to security/admission cap to obtain a pass. All tenants/data synthetic.

Reproduce (disposable loopback DB only; do not use real credentials or production database):
```sh
ADDA_DISPOSABLE_LOAD_ACK=1 ORBIT_TEST_DATABASE_URL=postgresql://<lab-user>@127.0.0.1:55432/postgres \
  taskset -c 0,1 node scripts/load-soak-pg.mjs --clients 500 --duration 60 --interval-ms 10000 \
  --refresh-every 2 --worker-ms 5000 --json mixed-report.json
```

Follow-up moderate mixed workload: same two-core constraint, 500 clients in 32 rooms, 90s, 20s cycle, refresh every second cycle and worker every 10s. **Passed** (exit 0): 9,004/9,004 messaging RPC, 100 RPC/s; 1,000/1,000 successful rotations, all 500 clients rotated at least twice; 32/32 scheduled jobs sent, 8 ticks, 0 errors/rate limits, all clients completed at least 4 cycles. Send p50 11.5/p95 58.8/p99 155.6 ms; sync p95 45.1 ms; refresh p95 34.1 ms; app RSS 281 MB, DB excluded. This is a measured operating point, not a fix for the high-intensity failure or production capacity certification. Reproduce with `--duration 90 --interval-ms 20000 --refresh-every 2 --worker-ms 10000` on the same script.

Next: profile the database pool and transaction/worker contention under the observed profile; benchmark staggered recovery/backpressure with actual Android client, and longer soak including reconnect and sustained worker/attachment/push/media providers on the chosen memory-constrained host. No capacity or availability SLA implied.

## Release blockers

Real IdP/physical Keystore enrollment/recovery, independently reviewed MLS and encrypted local store, vault/provider-based push and object transfer, real call media/TURN, production image/compose/TLS and restore verification, two-phone and five-friend acceptance, dependency/security review, full roadmap implementation, signed release and owner authorization. Keep real conversation gate closed until CP02 and privacy acceptance. The release register requires every core and F01–F56 feature to be audited; do not treat Alpha scores as product completion.
