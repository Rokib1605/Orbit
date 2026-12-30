// B93-A instrumentation: bounded, fail-open metrics (counters,
// histograms, gauges), DB pool/tx/query + HTTP in-flight/latency +
// per-RPC-op latency wiring. No PII/secrets in labels, no new HTTP
// endpoint, flags/gates untouched. Simulated/local only; these
// numbers prove instrumentation shape, never capacity.
import assert from "node:assert/strict";
import test from "node:test";
import {
  createMetrics, pinMetrics, instrumentDatabase,
  collectProcessMetrics, createEventLoopMonitor,
} from "../metrics.mjs";
import { postgres } from "../database.mjs";
import { createNetworkServer } from "../http.mjs";
import { rpc } from "../rpc.mjs";

const evilMetrics = () => ({
  inc() { throw new Error("boom"); },
  observe() { throw new Error("boom"); },
  gauge() { throw new Error("boom"); },
  gaugeAdd() { throw new Error("boom"); },
  time() { throw new Error("boom"); },
  snapshot() { throw new Error("boom"); },
});

test("counters, gauges, histograms: basic recording + snapshot shape", () => {
  const m = createMetrics({ bucketsMs: [10, 100] });
  assert.equal(m.inc("http_requests_total",
    { route: "rpc", outcome: "s2xx" }), true);
  assert.equal(m.inc("http_requests_total",
    { route: "rpc", outcome: "s2xx" }, 2), true);
  assert.equal(m.gauge("http_inflight_requests", null, 3), true);
  assert.equal(m.gaugeAdd("http_inflight_requests", null, -1), true);
  for (const v of [5, 10, 50, 5000])
    assert.equal(m.observe("http_request_ms", { route: "rpc" }, v), true);
  const s = m.snapshot();
  assert.equal(s.counters["http_requests_total{outcome=s2xx,route=rpc}"], 3);
  assert.equal(s.gauges["http_inflight_requests"], 2);
  const h = s.histograms["http_request_ms{route=rpc}"];
  assert.equal(h.count, 4);
  assert.equal(h.sumMs, 5065);
  assert.equal(h.minMs, 5);
  assert.equal(h.maxMs, 5000);
  assert.equal(h.meanMs, 5065 / 4);
  assert.deepEqual(h.buckets, [
    { le: 10, count: 2 }, { le: 100, count: 1 },
    { le: "+Inf", count: 1 }]);
  assert.equal(s.dropped, 0);
  assert.ok(Number.isFinite(s.uptimeMs) && s.uptimeMs >= 0);
});

test("invalid names/values dropped or collapsed; no PII in labels", () => {
  const m = createMetrics();
  // Attacker/PII-shaped label values collapse to "other"; the raw
  // value never appears in the snapshot.
  const pii = ["user@example.com",
    "550e8400-e29b-41d4-a716-446655440000", // uuid
    "A".repeat(43), // bearer-token shape
    "127.0.0.1", "/v1/rpc?token=secret", "John Doe",
    "x".repeat(100), 42, null, true, {}];
  for (const v of pii)
    m.inc("http_requests_total", { route: v });
  const s = m.snapshot();
  assert.equal(
    s.counters["http_requests_total{route=other}"], pii.length);
  const text = JSON.stringify(s);
  for (const v of pii)
    if (typeof v === "string" && v.length > 3)
      assert.ok(!text.includes(v), `leaked label value ${v}`);
  // Invalid metric names / label keys / excess labels: dropped.
  const before = m.snapshot().dropped;
  assert.equal(m.inc("Bad Name", null), false);
  assert.equal(m.inc("x".repeat(100), null), false);
  assert.equal(m.inc(42, null), false);
  assert.equal(m.inc("ok_total", { "bad key": "rpc" }), false);
  assert.equal(m.inc("ok_total",
    { a: "x", b: "x", c: "x", d: "x", e: "x" }), false);
  assert.equal(m.inc("ok_total", ["rpc"]), false);
  assert.equal(m.inc("ok_total", null, -1), false);
  assert.equal(m.inc("ok_total", null, Number.NaN), false);
  assert.equal(m.observe("ok_ms", null, -5), false);
  assert.equal(m.observe("ok_ms", null, Number.POSITIVE_INFINITY), false);
  assert.equal(m.gauge("ok_gauge", null, Number.NaN), false);
  assert.ok(m.snapshot().dropped > before);
  // Huge finite observation is clamped, sum stays finite/JSON-safe.
  assert.equal(m.observe("ok_ms", null, 1e308), true);
  const h = m.snapshot().histograms["ok_ms"];
  assert.ok(Number.isFinite(h.sumMs) && h.maxMs <= 600000);
  assert.doesNotThrow(() => JSON.stringify(m.snapshot()));
});

test("bounded cardinality: series cap, existing series keep updating", () => {
  const m = createMetrics({ maxSeries: 3 });
  assert.equal(m.inc("a_total", { k: "one" }), true);
  assert.equal(m.inc("a_total", { k: "two" }), true);
  assert.equal(m.gauge("b_gauge", null, 1), true);
  // Cap reached: new series refused + counted as dropped...
  assert.equal(m.inc("a_total", { k: "three" }), false);
  assert.equal(m.observe("c_ms", null, 1), false);
  // ...but existing series still record.
  assert.equal(m.inc("a_total", { k: "one" }), true);
  assert.equal(m.gauge("b_gauge", null, 2), true);
  const s = m.snapshot();
  assert.equal(s.counters["a_total{k=one}"], 2);
  assert.equal(s.dropped, 2);
  assert.equal(s.series.total, 3);
});

test("fail-open: hostile labels/options never throw into caller", () => {
  const m = createMetrics();
  const hostile = new Proxy({}, {
    ownKeys() { throw new Error("boom"); },
    get() { throw new Error("boom"); },
  });
  assert.equal(m.inc("ok_total", hostile), false);
  assert.equal(m.observe("ok_ms", hostile, 1), false);
  assert.equal(m.gauge("ok_gauge", hostile, 1), false);
  const throwingGetter = {};
  Object.defineProperty(throwingGetter, "route",
    { enumerable: true, get() { throw new Error("boom"); } });
  assert.equal(m.inc("ok_total", throwingGetter), false);
  // Construction-time programmer errors still refuse pinned.
  for (const bad of [null, [], { maxSeries: 0 }, { maxSeries: 1.5 },
    { bucketsMs: [] }, { bucketsMs: [10, 10] }, { bucketsMs: [-1] },
    { now: 42 }])
    assert.throws(() => createMetrics(bad), /invalid metrics options/);
  const getterOpts = {};
  Object.defineProperty(getterOpts, "maxSeries",
    { get() { throw new Error("boom"); } });
  assert.throws(() => createMetrics(getterOpts),
    /invalid metrics options/);
});

test("snapshot is an immutable copy; reset clears series + dropped", () => {
  const m = createMetrics();
  m.inc("a_total", null);
  m.observe("a_ms", null, 7);
  const s1 = m.snapshot();
  assert.throws(() => { s1.counters["a_total"] = 99; }, TypeError);
  assert.throws(() => { s1.histograms["a_ms"].count = 99; }, TypeError);
  m.inc("a_total", null);
  assert.equal(s1.counters["a_total"], 1); // earlier snapshot frozen
  assert.equal(m.snapshot().counters["a_total"], 2);
  m.inc("Bad", null);
  assert.equal(m.reset(), true);
  const s2 = m.snapshot();
  assert.deepEqual(s2.counters, {});
  assert.deepEqual(s2.histograms, {});
  assert.equal(s2.dropped, 0);
  assert.equal(s2.series.total, 0);
});

test("time(): sync/async/throw, outcome label, broken clock fail-open",
  async () => {
    let t = 1000;
    const m = createMetrics({ now: () => t });
    assert.equal(m.time("op_ms", { op: "friends" },
      () => { t += 30; return "done"; }), "done");
    assert.equal(await m.time("op_ms", { op: "friends" },
      async () => { t += 10; return 7; }), 7);
    const failure = new Error("nope");
    await assert.rejects(
      m.time("op_ms", { op: "friends" },
        async () => { t += 5; throw failure; }),
      (e) => e === failure); // original error identity preserved
    const s = m.snapshot();
    assert.equal(s.histograms["op_ms{op=friends,outcome=ok}"].count, 2);
    assert.equal(s.histograms["op_ms{op=friends,outcome=ok}"].sumMs, 40);
    assert.equal(
      s.histograms["op_ms{op=friends,outcome=error}"].count, 1);
    // Broken clock: work still runs, duration simply not recorded.
    const broken = createMetrics({ now: () => { throw new Error("x"); } });
    assert.equal(broken.time("op_ms", null, () => "ran"), "ran");
    assert.deepEqual(broken.snapshot().histograms, {});
    assert.throws(() => m.time("op_ms", null, null), TypeError);
  });

test("pinMetrics: pins once, unusable wiring is null (fail-open)", () => {
  const m = createMetrics();
  const pinned = pinMetrics(m);
  pinned.inc("a_total", null);
  assert.equal(m.snapshot().counters["a_total"], 1);
  assert.equal(pinMetrics(null), null);
  assert.equal(pinMetrics(undefined), null);
  assert.equal(pinMetrics({}), null);
  assert.equal(pinMetrics([]), null);
  const hostile = {};
  Object.defineProperty(hostile, "inc",
    { get() { throw new Error("boom"); } });
  assert.equal(pinMetrics(hostile), null);
  // Swapping methods after pinning cannot retarget recording.
  const backing = createMetrics();
  const real = {
    inc: (...a) => backing.inc(...a),
    observe: (...a) => backing.observe(...a),
    gauge: (...a) => backing.gauge(...a),
    gaugeAdd: (...a) => backing.gaugeAdd(...a),
    snapshot: () => backing.snapshot(),
  };
  const p2 = pinMetrics(real);
  real.inc = () => { throw new Error("swapped"); };
  assert.equal(p2.inc("b_total", null), true);
  assert.equal(backing.snapshot().counters["b_total"], 1);
});

test("process + event-loop gauges collect without PII", async () => {
  const m = createMetrics();
  const monitor = createEventLoopMonitor({ resolutionMs: 5 });
  await new Promise((r) => setTimeout(r, 30));
  const sample = monitor.sample();
  assert.ok(sample && Number.isFinite(sample.meanMs) &&
    Number.isFinite(sample.p99Ms) && sample.maxMs >= sample.meanMs);
  assert.equal(collectProcessMetrics(m, monitor), true);
  const s = m.snapshot();
  assert.ok(s.gauges["process_memory_bytes{kind=rss}"] > 0);
  assert.ok(s.gauges["process_memory_bytes{kind=heap_used}"] > 0);
  assert.ok(s.gauges["process_cpu_microseconds{kind=user}"] >= 0);
  assert.ok(s.gauges["process_uptime_seconds"] >= 0);
  assert.ok(Number.isFinite(
    s.gauges["event_loop_delay_ms{stat=p99}"]));
  monitor.stop();
  monitor.stop(); // idempotent
  assert.equal(monitor.sample(), null);
  assert.equal(collectProcessMetrics(null), false);
  assert.equal(collectProcessMetrics(evilMetrics()), false);
  assert.throws(() => createEventLoopMonitor({ resolutionMs: 0 }),
    /invalid metrics options/);
});

test("instrumentDatabase: tx duration, query counts, error identity",
  async () => {
    const m = createMetrics();
    const client = {
      query: async (sql) => ({ rows: [], sql }),
    };
    const raw = {
      transaction: async (work) => work(client),
      snapshot: async () => ({ rows: [1] }),
      close: async () => "closed",
    };
    const db = instrumentDatabase(raw, m);
    const out = await db.transaction(async (c) => {
      await c.query("SELECT 1");
      await c.query("SELECT 2", []);
      return "result";
    });
    assert.equal(out, "result");
    // Client query restored after the transaction (no double-wrap
    // when a pooled client is checked out again).
    assert.equal(client.query.length >= 0, true);
    const original = client.query;
    await db.transaction(async (c) => { await c.query("SELECT 3"); });
    assert.equal(client.query, original);
    const failure = new Error("tx failed");
    await assert.rejects(db.transaction(async (c) => {
      await c.query("SELECT boom");
      throw failure;
    }), (e) => e === failure);
    assert.deepEqual(await db.snapshot("SELECT 1"), { rows: [1] });
    assert.equal(await db.close(), "closed");
    const s = m.snapshot();
    assert.equal(s.counters[
      "db_queries_total{kind=transaction,outcome=ok}"], 4);
    assert.equal(s.counters[
      "db_transactions_total{outcome=commit}"], 2);
    assert.equal(s.counters[
      "db_transactions_total{outcome=rollback}"], 1);
    assert.equal(s.counters[
      "db_queries_total{kind=snapshot,outcome=ok}"], 1);
    assert.equal(s.histograms[
      "db_transaction_ms{outcome=commit}"].count, 2);
    assert.equal(s.histograms[
      "db_query_ms{kind=transaction,outcome=ok}"].count, 4);
    // SQL text / params never become labels.
    assert.ok(!JSON.stringify(s).includes("SELECT"));
    // No metrics / unusable metrics: original db returned untouched.
    assert.equal(instrumentDatabase(raw, null), raw);
    assert.equal(instrumentDatabase(raw, {}), raw);
    // Shapeless database refuses at construction.
    assert.throws(() => instrumentDatabase(null, m),
      /invalid database/);
    assert.throws(() => instrumentDatabase({}, m), /invalid database/);
  });

test("instrumentDatabase: evil metrics never break the tx path",
  async () => {
    const client = { query: async () => ({ rows: [] }) };
    const raw = {
      transaction: async (work) => work(client),
      snapshot: async () => ({ rows: [] }),
      close: async () => {},
    };
    const db = instrumentDatabase(raw, evilMetrics());
    assert.equal(await db.transaction(async (c) => {
      await c.query("SELECT 1");
      return "ok";
    }), "ok");
    assert.deepEqual(await db.snapshot("SELECT 1"), { rows: [] });
    // Frozen client (query not wrappable): tx still runs.
    const frozen = Object.freeze({ query: async () => ({ rows: [] }) });
    const db2 = instrumentDatabase(
      { transaction: async (w) => w(frozen), close: async () => {} },
      createMetrics());
    assert.equal(await db2.transaction(
      async (c) => (await c.query("SELECT 1")).rows.length), 0);
  });

test("postgres(): pool-wait + connect/snapshot errors recorded, " +
  "evil metrics fail-open", async () => {
  const m = createMetrics();
  // Nothing listens on 127.0.0.1:1: connect refused fast, no server.
  const db = postgres("postgres://u:p@127.0.0.1:1/adda", { metrics: m });
  await assert.rejects(db.transaction(async () => "never"));
  await assert.rejects(db.snapshot("SELECT 1"));
  await db.close();
  const s = m.snapshot();
  assert.equal(s.histograms["db_pool_wait_ms{outcome=error}"].count, 1);
  assert.equal(s.counters[
    "db_transactions_total{outcome=connect_error}"], 1);
  assert.equal(s.counters[
    "db_queries_total{kind=snapshot,outcome=error}"], 1);
  assert.ok("db_pool_clients{state=total}" in s.gauges);
  const evil = postgres("postgres://u:p@127.0.0.1:1/adda",
    { metrics: evilMetrics() });
  await assert.rejects(evil.transaction(async () => "never"),
    (e) => !/boom/.test(String(e?.message)));
  await evil.close();
  // Invalid metrics option shape is ignored, not a construction
  // crash (instrumentation must never block startup wiring).
  const plain = postgres("postgres://u:p@127.0.0.1:1/adda",
    { metrics: 42 });
  await plain.close();
  const throwingGetter = {};
  Object.defineProperty(throwingGetter, "metrics",
    { get() { throw new Error("boom"); } });
  const survived = postgres("postgres://u:p@127.0.0.1:1/adda",
    throwingGetter);
  await survived.close();
});

async function httpHarness(t, options = {}) {
  const app = createNetworkServer({}, options);
  const address = await app.listen();
  t.after(() => app.close());
  return { app, base: `http://127.0.0.1:${address.port}` };
}

test("http: in-flight gauge, route/outcome latency, no metrics route",
  async (t) => {
    const m = createMetrics();
    const { app, base } = await httpHarness(t, { metrics: m });
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
    assert.equal((await fetch(`${base}/nope`)).status, 404);
    assert.equal((await fetch(`${base}/metrics`)).status, 404);
    const rpcRes = await fetch(`${base}/v1/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: 1, op: "friends", data: {} }),
    });
    assert.equal(rpcRes.status, 401); // no bearer
    const s = app.metrics();
    assert.deepEqual(s.counters, m.snapshot().counters);
    assert.equal(s.counters[
      "http_requests_total{outcome=s2xx,route=healthz}"], 1);
    assert.equal(s.counters[
      "http_requests_total{outcome=s4xx,route=unknown}"], 2);
    assert.equal(s.counters[
      "http_requests_total{outcome=s4xx,route=rpc}"], 1);
    assert.equal(s.histograms[
      "http_request_ms{outcome=s2xx,route=healthz}"].count, 1);
    assert.equal(s.gauges["http_inflight_requests"], 0);
    assert.ok(!JSON.stringify(s).includes("/v1/rpc"));
  });

test("http: admission rejection counted; evil metrics fail-open",
  async (t) => {
    const m = createMetrics();
    let release;
    const gate = new Promise((r) => { release = r; });
    const { base } = await httpHarness(t, {
      metrics: m, maxInflight: 1,
      readiness: async () => { await gate; return { ready: true }; },
    });
    const slow = fetch(`${base}/readyz`);
    // Wait until the slow request holds the only admission slot.
    for (let i = 0; i < 100 &&
      m.snapshot().gauges["http_inflight_requests"] !== 1; i++)
      await new Promise((r) => setTimeout(r, 5));
    assert.equal(m.snapshot().gauges["http_inflight_requests"], 1);
    assert.equal((await fetch(`${base}/healthz`)).status, 503);
    release();
    assert.equal((await slow).status, 200);
    const s = m.snapshot();
    assert.equal(s.counters[
      "http_requests_rejected_total{reason=admission}"], 1);
    assert.equal(s.gauges["http_inflight_requests"], 0);

    const evil = await httpHarness(t, { metrics: evilMetrics() });
    assert.equal((await fetch(`${evil.base}/healthz`)).status, 200);
    assert.equal(evil.app.metrics(), null); // snapshot fail-open
    const plain = await httpHarness(t, {});
    assert.equal((await fetch(`${plain.base}/healthz`)).status, 200);
    assert.equal(plain.app.metrics(), null);
  });

test("rpc: per-operation latency, unknown op collapses, evil metrics",
  async () => {
    const m = createMetrics();
    const flags = { opEnabled: () => true, enabled: () => true };
    const handler = rpc({}, flags, m);
    const unknown = await handler("tok",
      { version: 1, op: "evil_op_xyz", data: {} });
    assert.equal(unknown.status, 400);
    const known = await handler("tok",
      { version: 1, op: "friends", data: {} });
    assert.notEqual(known.status, 200); // no facade wired: unavailable
    const s = m.snapshot();
    assert.equal(s.histograms[
      "rpc_operation_ms{op=unknown,outcome=unsupported_operation}"]
      .count, 1);
    const knownKey = Object.keys(s.histograms)
      .find((k) => k.includes("op=friends"));
    assert.ok(knownKey, JSON.stringify(s.histograms));
    assert.ok(!JSON.stringify(s).includes("evil_op_xyz"));
    // Existing bounded counters unchanged.
    assert.equal(handler.metrics()["unknown:unsupported_operation"], 1);
    const evilHandler = rpc({}, flags, evilMetrics());
    const res = await evilHandler("tok",
      { version: 1, op: "evil_op_xyz", data: {} });
    assert.equal(res.status, 400);
  });
