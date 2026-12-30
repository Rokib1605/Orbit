# ADDA ordered delivery under synthetic load

Run against REV14 b44b1d2d with the REV15 driver, Node 24.24.0 and
PostgreSQL 17.12 on the same host. The [raw metrics](ADDA_REV15_LOAD.json)
contain counts and timings only.

Use an empty disposable PostgreSQL instance on loopback. Install the locked
network dependencies first. The driver creates and cleans up a random schema.

```sh
ADDA_DISPOSABLE_LOAD_ACK=1 \
ORBIT_TEST_DATABASE_URL=postgresql://adda_review@127.0.0.1:55432/postgres \
node scripts/load-soak-pg.mjs --clients 500 --duration 35 --interval-ms 8000 \
  --refresh-every 2 --worker-ms 2000 --json /tmp/adda-load.json
```

500 accounts in 32 fixed rooms ran staggered eight-second cycles for 35 seconds.
All 8,776 timed RPCs succeeded with zero rate limits. All 2,194 direct sends
returned through sender sync. Each client rotated tokens twice. The worker
sent all 32 scheduled messages. Each reader accumulated an ordered digest of
room, sequence, event ID, sender, client ID and envelope across pages.

After writes stopped, 299 additional sync probes over 741 ms brought all 500
readers up to the expected counts. Within each room all digests agreed. The
timed RPC throughput of 248.1/s excludes these probes and the 1,000 refreshes.
Send latency was 25.6 ms median and 247.6 ms at the 95th percentile.
Sync latency was 18.0 ms median and 214.3 ms at the 95th percentile.

This short local test exercises synthetic sessions, HTTP, workers and durable
ordering. It does not establish sustained production capacity, encrypted device
interoperability, mobile latency, media throughput or external provider delivery.

## Two-minute repeat

The [120-second repeat](ADDA_REV15_LOAD_120S.json) used the same driver
and settings with `--duration 120`. All 30,056 timed RPCs succeeded without
rate limiting. All 7,514 direct sends returned through sync. All 3,514 token
rotations and 32 scheduled messages succeeded. Every reader completed at
least 15 cycles. After 405 final probes, all 500 readers agreed within their
32 rooms. Send p95 was 172.5 ms and sync p95 was 151.3 ms on loopback.
