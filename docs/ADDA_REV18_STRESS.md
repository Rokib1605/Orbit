# REV18 experimental room status lookup

Keep this experiment separate from the release candidate. The local tests
establish a reduction in database calls. Mixed workload results do not
establish a capacity improvement.

## Focused measurement

A 16-member synthetic room had one active device per member, all typing and
visible. Each of six blocks exercised 250 room status reads, rotating the
viewer, checking the exact online and typing lists and keeping the test
clock fixed. PostgreSQL 17.12 was local. The resolver returned a synthetic
principal. Counts exclude authentication and transaction setup.

| Version | Queries per read | Median per block (ms) | p95 per block (ms) |
|---|---:|---|---|
| Candidate 0de73441 | 36 | 7.27, 7.95, 8.75 | 11.35, 13.62, 21.77 |
| Batched | 5 | 2.14, 2.06, 1.91 | 5.09, 4.80, 4.37 |

Each read now fetches device ownership and revocation in a single query.
No cross-request cache. A new device observed while waiting for the query
must wait until the next read. Existing membership and block checks remain.

## Mixed workload

[Raw local results](ADDA_REV18_STRESS.json) use the REV15 workload with
500 synthetic clients in 32 rooms at 5,000 ms intervals, token refresh every
two cycles and a worker tick every 2,000 ms. Use the invocation in
[REV15](ADDA_REV15_LOAD.md) with the indicated interval and duration.

| Seconds | Version | Successful timed RPCs | Limited requests including refresh |
|---:|---|---:|---:|
| 90 | Candidate | 26,474 | 482 |
| 90 | Candidate repeat | 36,016 | 0 |
| 90 | Batched | 30,684 | 1,362 |
| 36 | Batched | 9,063 | 892 |
| 36 | Candidate | 12,118 | 479 |
| 36 | Candidate | 12,878 | 315 |
| 36 | Batched | 14,389 | 11 |

The first run predates HTTP status instrumentation. Every instrumented
rejection was HTTP 503. The driver stops an individual client after an
unsuccessful refresh, so totals vary. Reader convergence covers accepted
writes only. Every run with rejections failed the load gate. The generator,
server and database shared a single machine. Repeat on separate hosts with
server CPU, pool wait and in-flight metrics before changing admission limits.
