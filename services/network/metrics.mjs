// B93-A instrumentation: bounded-cardinality, fail-open metrics.
//
// Design rules (mirroring rpc.mjs bounded counters + log-redaction
// allowlist discipline):
// - Series identity is a fixed metric name plus at most 4 labels.
//   Names/label keys must be snake_case tokens; label VALUES that
//   are not short snake_case tokens (UUIDs, bearer tokens, emails,
//   IPs, paths, free text -- anything PII/secret-shaped) collapse
//   into the single fixed value "other" and are never retained.
//   Callers must still pass only fixed enum labels (route class,
//   outcome, known op); the sanitizer is defence in depth, not a
//   licence to label by user/room/device.
// - Total distinct series are capped (default 4096: 355 RPC ops x
//   outcomes fit, attacker-chosen labels cannot grow memory past
//   the cap). New series past the cap are refused and counted in
//   snapshot().dropped; existing series keep recording.
// - Recording NEVER throws into the request/DB path: hostile
//   label objects, throwing getters/Proxies and bad values return
//   false and bump dropped. Only construction-time programmer
//   errors (invalid options) and time() with a non-function throw.
// - No export endpoint is defined here or in http.mjs: snapshots
//   are programmatic only, so instrumentation cannot become an
//   unauthenticated information leak. Wiring a scrape endpoint is
//   an owner/integrator decision behind auth.
// - These numbers describe this process only. They are not a
//   capacity claim; the 500-user target stays measured-or-unproven.
import { monitorEventLoopDelay, performance } from "node:perf_hooks";

export const DEFAULT_BUCKETS_MS = Object.freeze(
  [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000]);
// Observations past 10 min are clamped for sum/min/max so a single
// wedged operation cannot poison aggregates to Infinity; the
// +Inf bucket still records that it happened.
const MAX_OBSERVE_MS = 600000;
const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
const KEY_RE = /^[a-z][a-z0-9_]{0,31}$/;
const VALUE_RE = /^[a-z][a-z0-9_]{0,31}$/;
const MAX_LABELS = 4;

const invalid = () => new Error("invalid metrics options");

// Snapshot options exactly once (sibling-factory discipline):
// a throwing getter / shapeless options is the pinned refusal.
function readOptions(options, fields) {
  try {
    if (!options || typeof options !== "object" ||
        Array.isArray(options)) throw invalid();
    const out = {};
    for (const field of fields) out[field] = options[field];
    return out;
  } catch { throw invalid(); }
}

export function createMetrics(options = {}) {
  const opt = readOptions(options, ["maxSeries", "bucketsMs", "now"]);
  const maxSeries = opt.maxSeries === undefined ? 4096 : opt.maxSeries;
  const bucketsMs = opt.bucketsMs === undefined
    ? DEFAULT_BUCKETS_MS : opt.bucketsMs;
  const now = opt.now === undefined
    ? () => performance.now() : opt.now;
  if (!Number.isSafeInteger(maxSeries) ||
      maxSeries < 1 || maxSeries > 65536 ||
      typeof now !== "function" ||
      !Array.isArray(bucketsMs) || bucketsMs.length < 1 ||
      bucketsMs.length > 32 ||
      bucketsMs.some((b, i) => !Number.isFinite(b) || b <= 0 ||
        b > MAX_OBSERVE_MS || (i > 0 && b <= bucketsMs[i - 1])))
    throw invalid();
  const bounds = Object.freeze([...bucketsMs]);
  let startedAt;
  try { startedAt = now(); } catch { startedAt = Number.NaN; }

  const counters = new Map();   // key -> number
  const gauges = new Map();     // key -> number
  const histograms = new Map(); // key -> {count,sum,min,max,buckets[]}
  let dropped = 0;

  // Returns the canonical series key, or null (record dropped).
  // Label values failing VALUE_RE collapse to "other" so counts
  // survive without retaining the raw value.
  const seriesKey = (name, labels) => {
    if (typeof name !== "string" || !NAME_RE.test(name)) return null;
    if (labels === undefined || labels === null) return name;
    if (typeof labels !== "object" || Array.isArray(labels))
      return null;
    const keys = Object.keys(labels);
    if (keys.length > MAX_LABELS) return null;
    if (keys.length === 0) return name;
    const parts = [];
    for (const key of keys.sort()) {
      if (!KEY_RE.test(key)) return null;
      const value = labels[key]; // may throw: caller catches
      parts.push(key + "=" +
        (typeof value === "string" && VALUE_RE.test(value)
          ? value : "other"));
    }
    return name + "{" + parts.join(",") + "}";
  };
  const totalSeries = () =>
    counters.size + gauges.size + histograms.size;
  // Admit a new series only under the cap; existing always record.
  const admit = (map, key) =>
    map.has(key) || totalSeries() < maxSeries;

  const guard = (fn) => {
    try { return fn(); } catch { dropped++; return false; }
  };

  const inc = (name, labels, by = 1) => guard(() => {
    if (!Number.isFinite(by) || by <= 0 || by > 1e6) {
      dropped++; return false;
    }
    const key = seriesKey(name, labels);
    if (key === null || !admit(counters, key)) {
      dropped++; return false;
    }
    counters.set(key, (counters.get(key) ?? 0) + by);
    return true;
  });

  const observe = (name, labels, valueMs) => guard(() => {
    if (!Number.isFinite(valueMs) || valueMs < 0) {
      dropped++; return false;
    }
    const key = seriesKey(name, labels);
    if (key === null || !admit(histograms, key)) {
      dropped++; return false;
    }
    const value = Math.min(valueMs, MAX_OBSERVE_MS);
    let h = histograms.get(key);
    if (!h) {
      h = { count: 0, sum: 0, min: value, max: value,
        buckets: new Array(bounds.length + 1).fill(0) };
      histograms.set(key, h);
    }
    h.count++;
    h.sum += value;
    if (value < h.min) h.min = value;
    if (value > h.max) h.max = value;
    let i = bounds.findIndex((b) => value <= b);
    if (i === -1) i = bounds.length;
    h.buckets[i]++;
    return true;
  });

  const gauge = (name, labels, value) => guard(() => {
    if (!Number.isFinite(value) || Math.abs(value) > 1e15) {
      dropped++; return false;
    }
    const key = seriesKey(name, labels);
    if (key === null || !admit(gauges, key)) {
      dropped++; return false;
    }
    gauges.set(key, value);
    return true;
  });

  const gaugeAdd = (name, labels, delta) => guard(() => {
    if (!Number.isFinite(delta) || Math.abs(delta) > 1e6) {
      dropped++; return false;
    }
    const key = seriesKey(name, labels);
    if (key === null || !admit(gauges, key)) {
      dropped++; return false;
    }
    gauges.set(key, (gauges.get(key) ?? 0) + delta);
    return true;
  });

  // Time sync/async work; records name{...,outcome=ok|error}.
  // The work's result/error pass through untouched (identity
  // preserved); a broken clock or hostile labels only lose the
  // observation, never the work.
  const time = (name, labels, fn) => {
    if (typeof fn !== "function")
      throw new TypeError("metrics.time requires a function");
    let start;
    try { start = now(); } catch { start = Number.NaN; }
    const record = (outcome) => {
      try {
        const end = now();
        if (!Number.isFinite(start) || !Number.isFinite(end)) return;
        // Snapshot labels into a plain object first so a hostile
        // getter cannot fire twice / change outcome mid-record.
        const merged = {};
        if (labels && typeof labels === "object" &&
            !Array.isArray(labels))
          for (const k of Object.keys(labels)) merged[k] = labels[k];
        merged.outcome = outcome;
        observe(name, merged, Math.max(0, end - start));
      } catch { /* fail-open: observation lost, work unaffected */ }
    };
    let result;
    try {
      result = fn();
    } catch (error) {
      record("error");
      throw error;
    }
    if (result && typeof result.then === "function")
      return result.then(
        (value) => { record("ok"); return value; },
        (error) => { record("error"); throw error; });
    record("ok");
    return result;
  };

  const snapshot = () => {
    let uptimeMs = 0;
    try {
      const t = now();
      if (Number.isFinite(t) && Number.isFinite(startedAt))
        uptimeMs = Math.max(0, t - startedAt);
    } catch { /* uptime is best-effort */ }
    const hist = {};
    for (const [key, h] of histograms)
      hist[key] = Object.freeze({
        count: h.count,
        sumMs: h.sum,
        minMs: h.min,
        maxMs: h.max,
        meanMs: h.count ? h.sum / h.count : 0,
        buckets: Object.freeze(h.buckets.map((count, i) =>
          Object.freeze({
            le: i < bounds.length ? bounds[i] : "+Inf", count }))),
      });
    return Object.freeze({
      counters: Object.freeze(Object.fromEntries(counters)),
      gauges: Object.freeze(Object.fromEntries(gauges)),
      histograms: Object.freeze(hist),
      dropped,
      series: Object.freeze({
        counters: counters.size,
        gauges: gauges.size,
        histograms: histograms.size,
        total: totalSeries(),
        max: maxSeries,
      }),
      uptimeMs,
    });
  };

  const reset = () => {
    counters.clear();
    gauges.clear();
    histograms.clear();
    dropped = 0;
    try { startedAt = now(); } catch { startedAt = Number.NaN; }
    return true;
  };

  return Object.freeze(
    { inc, observe, gauge, gaugeAdd, time, snapshot, reset });
}

// Pin a caller-supplied metrics object's methods exactly once
// (intrinsic bind, sibling wiring discipline). Unusable wiring
// (null/shapeless/throwing getter/missing method) returns null:
// instrumentation is optional and must never block startup or
// retarget after wiring. Each pinned call is itself fail-open so
// an evil/throwing metrics implementation cannot break callers
// that forget their own guard.
export function pinMetrics(metrics) {
  try {
    if (!metrics || typeof metrics !== "object" ||
        Array.isArray(metrics)) return null;
    const pinned = {};
    for (const name of ["inc", "observe", "gauge", "gaugeAdd"]) {
      const fn = metrics[name];
      if (typeof fn !== "function") return null;
      const bound = Function.prototype.bind.call(fn, metrics);
      pinned[name] = (...args) => {
        try { return bound(...args) === true; } catch { return false; }
      };
    }
    const snap = metrics.snapshot;
    pinned.snapshot = typeof snap === "function"
      ? () => {
          try {
            return Function.prototype.bind.call(snap, metrics)();
          } catch { return null; }
        }
      : () => null;
    return Object.freeze(pinned);
  } catch { return null; }
}

// Wrap client.query with per-query count + latency (kind is a
// fixed enum: transaction|snapshot|control). Returns a restore
// function, or null when the client cannot be wrapped (frozen
// client, missing query, unusable metrics): work still runs,
// only query counts are lost. SQL/params are never labels.
// Restore before the client returns to a pool so the next
// checkout is not double-wrapped/double-counted.
export function instrumentClientQueries(client, metrics, kind) {
  const m = pinMetrics(metrics);
  if (!m) return null;
  try {
    if (!client || typeof client !== "object") return null;
    const original = client.query;
    if (typeof original !== "function") return null;
    const bound = Function.prototype.bind.call(original, client);
    client.query = async (...args) => {
      const start = performance.now();
      try {
        const result = await bound(...args);
        m.inc("db_queries_total", { kind, outcome: "ok" });
        m.observe("db_query_ms", { kind, outcome: "ok" },
          performance.now() - start);
        return result;
      } catch (error) {
        m.inc("db_queries_total", { kind, outcome: "error" });
        m.observe("db_query_ms", { kind, outcome: "error" },
          performance.now() - start);
        throw error;
      }
    };
    return () => {
      try { client.query = original; } catch { /* fail-open */ }
    };
  } catch { return null; }
}

// Wrap a {transaction, snapshot?, close} database (postgres() or
// the embedded/lab adapter) with transaction duration/outcome,
// per-query counts + latency. SQL text and params are NEVER
// labels. Errors pass through with identity preserved; metrics
// failures are swallowed. With no usable metrics the original
// object is returned untouched (zero behaviour change).
export function instrumentDatabase(database, metrics) {
  let tx, snap, close;
  try {
    if (!database || typeof database !== "object" ||
        Array.isArray(database)) throw new TypeError("invalid database");
    tx = database.transaction;
    snap = database.snapshot;
    close = database.close;
  } catch { throw new TypeError("invalid database"); }
  if (typeof tx !== "function")
    throw new TypeError("invalid database");
  const m = pinMetrics(metrics);
  if (!m) return database;
  const boundTx = Function.prototype.bind.call(tx, database);
  const boundSnap = typeof snap === "function"
    ? Function.prototype.bind.call(snap, database) : null;
  const boundClose = typeof close === "function"
    ? Function.prototype.bind.call(close, database) : null;

  const wrapQuery = (client, kind) =>
    instrumentClientQueries(client, m, kind);
  return Object.freeze({
    async transaction(work) {
      const start = performance.now();
      try {
        const result = await boundTx(async (client) => {
          const restore = wrapQuery(client, "transaction");
          try { return await work(client); }
          finally { restore?.(); }
        });
        m.inc("db_transactions_total", { outcome: "commit" });
        m.observe("db_transaction_ms", { outcome: "commit" },
          performance.now() - start);
        return result;
      } catch (error) {
        // postgres() records connect_error itself (pool wait
        // failed before a client existed); anything reaching
        // here had a client or an adapter-level failure, i.e.
        // the work did not commit.
        m.inc("db_transactions_total", { outcome: "rollback" });
        m.observe("db_transaction_ms", { outcome: "rollback" },
          performance.now() - start);
        throw error;
      }
    },
    ...(boundSnap ? {
      async snapshot(sql, params) {
        const start = performance.now();
        try {
          const result = await boundSnap(sql, params);
          m.inc("db_queries_total", { kind: "snapshot", outcome: "ok" });
          m.observe("db_query_ms", { kind: "snapshot", outcome: "ok" },
            performance.now() - start);
          return result;
        } catch (error) {
          m.inc("db_queries_total",
            { kind: "snapshot", outcome: "error" });
          m.observe("db_query_ms", { kind: "snapshot", outcome: "error" },
            performance.now() - start);
          throw error;
        }
      },
    } : {}),
    close: boundClose ?? (async () => {}),
  });
}

// Event-loop delay via perf_hooks. sample() returns ms stats
// since the last sample (and resets), or null after stop() / on
// any failure. The monitor does not keep the process alive on
// its own beyond Node's histogram timer; call stop() at shutdown.
export function createEventLoopMonitor(options = {}) {
  const opt = readOptions(options, ["resolutionMs"]);
  const resolutionMs = opt.resolutionMs === undefined
    ? 20 : opt.resolutionMs;
  if (!Number.isFinite(resolutionMs) ||
      resolutionMs < 1 || resolutionMs > 60000)
    throw invalid();
  let histogram = null;
  try {
    histogram = monitorEventLoopDelay({ resolution: resolutionMs });
    histogram.enable();
  } catch { histogram = null; }
  let stopped = histogram === null;
  return Object.freeze({
    sample() {
      if (stopped) return null;
      try {
        const ns = (v) => (Number.isFinite(v) ? v / 1e6 : 0);
        const out = {
          meanMs: ns(histogram.mean),
          p50Ms: ns(histogram.percentile(50)),
          p95Ms: ns(histogram.percentile(95)),
          p99Ms: ns(histogram.percentile(99)),
          maxMs: ns(histogram.max),
        };
        histogram.reset();
        return out;
      } catch { return null; }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      try { histogram.disable(); } catch { /* fail-open */ }
    },
  });
}

// Record process memory/CPU/uptime (+ event-loop delay when a
// monitor is supplied) as gauges. Returns false when metrics are
// unusable; never throws. Gauges only -- no labels beyond fixed
// kind/stat enums, no argv/env/hostname.
export function collectProcessMetrics(metrics, monitor) {
  const m = pinMetrics(metrics);
  if (!m) return false;
  try {
    const mem = process.memoryUsage();
    let recorded = false;
    const set = (...args) => { recorded = m.gauge(...args) || recorded; };
    set("process_memory_bytes", { kind: "rss" }, mem.rss);
    set("process_memory_bytes", { kind: "heap_used" },
      mem.heapUsed);
    set("process_memory_bytes", { kind: "heap_total" },
      mem.heapTotal);
    set("process_memory_bytes", { kind: "external" }, mem.external);
    const cpu = process.cpuUsage();
    set("process_cpu_microseconds", { kind: "user" }, cpu.user);
    set("process_cpu_microseconds", { kind: "system" }, cpu.system);
    set("process_uptime_seconds", null, process.uptime());
    if (monitor && typeof monitor.sample === "function") {
      const s = monitor.sample();
      if (s) {
        set("event_loop_delay_ms", { stat: "mean" }, s.meanMs);
        set("event_loop_delay_ms", { stat: "p50" }, s.p50Ms);
        set("event_loop_delay_ms", { stat: "p95" }, s.p95Ms);
        set("event_loop_delay_ms", { stat: "p99" }, s.p99Ms);
        set("event_loop_delay_ms", { stat: "max" }, s.maxMs);
      }
    }
    return recorded;
  } catch { return false; }
}
