// B95-C synthetic load harness: pure logic + fake transport.
// No server, no database, no network: these pin the numbers
// and guards the loopback soak (scripts/load-soak.mjs) reports,
// so a percentile/classification/guard regression cannot turn
// a synthetic run into a false capacity claim.
import test from "node:test";
import assert from "node:assert/strict";
import {
  CLIENT_TIERS, LIMITS, Refusal, parseArgs, stats, classify,
  createRecorder, executeLoad, collectConvergence,
  checkConvergence, validateDatabaseUrl, renderMarkdown,
} from "../../../scripts/load-harness-lib.mjs";

const refused = (argv, pattern) =>
  assert.throws(() => parseArgs(argv),
    (e) => e instanceof Refusal && pattern.test(e.message),
    argv.join(" "));

test("B95-C tiers and hard caps are the documented bounds", () => {
  assert.deepEqual(CLIENT_TIERS, [25, 50, 100, 250, 500]);
  assert.equal(LIMITS.maxClients, 500);
  assert.equal(LIMITS.maxDurationS, 3600);
  for (const tier of CLIENT_TIERS) {
    const extra = tier > 100 ? ["--allow-large", "yes"] : [];
    assert.equal(parseArgs(["--clients", String(tier), ...extra]).clients, tier);
  }
});

test("B95-C guards: large/long runs need explicit acknowledgement", () => {
  // REV-18 parity: 257 without acknowledgement still refuses,
  // 3601 is past the hard cap even with acknowledgement.
  refused(["--clients", "257"], /allow-large/);
  refused(["--clients", "501", "--allow-large", "yes"], /2\.\.500/);
  refused(["--clients", "250", "--allow-large", "no"], /allow-large/);
  refused(["--duration", "301"], /allow-long/);
  refused(["--duration", "3601", "--allow-long", "yes"], /5\.\.3600/);
  assert.equal(parseArgs(["--duration", "1800", "--allow-long", "yes"]).durationS, 1800);
  // Estimated-operation ceiling: 500 clients for an hour at the
  // default pacing is refused, not silently run.
  refused(["--clients", "500", "--allow-large", "yes",
    "--duration", "3600", "--allow-long", "yes"], /estimated operations/);
});

test("B95-C guards: strict flags, values, loopback only", () => {
  refused(["--clients=25"], /Refusing/);
  refused(["--clints", "25"], /Refusing/);
  refused(["--clients", "25", "--clients", "50"], /Refusing/);
  refused(["positional"], /Refusing/);
  refused(["--clients", "0x19"], /Refusing --clients/);
  refused(["--clients", "25.0"], /Refusing --clients/);
  refused(["--interval-ms", "249"], /250\.\.60000/);
  refused(["--host", "0.0.0.0"], /non-loopback/);
  refused(["--host", "192.168.1.10"], /non-loopback/);
  refused(["--host", "example.com"], /non-loopback/);
  refused(["--allow-large", "maybe"], /yes\|no/);
  refused(["--converge", "1"], /yes\|no/);
  refused(["--json", "x.json", "--md", "x.json"], /different paths/);
  refused(["--pool-max", "8"], /database-url-env/);
  refused(["--database-url-env", "lower_case"], /environment variable name/);
  refused(["--request-timeout-ms", "10"], /1000\.\.30000/);
  const cfg = parseArgs(["--host", "localhost", "--md", "r.md"]);
  assert.equal(cfg.bindHost, "127.0.0.1");
  assert.equal(cfg.intervalMs, 2100); // typing_set 30/min bucket
  assert.equal(cfg.converge, true);
});

test("B95-C database URL: loopback disposable only, never echoed", () => {
  assert.deepEqual(
    validateDatabaseUrl("postgres://u:p@127.0.0.1:5432/adda_load"),
    { hostname: "127.0.0.1" });
  assert.deepEqual(
    validateDatabaseUrl("postgresql://u:p@[::1]/adda_load"),
    { hostname: "[::1]" });
  for (const bad of [
    "postgres://u:p@db.example.com/adda_load",
    "postgres://u:p@127.0.0.1,db.example.com/adda_load",
    "postgres://u:p@127.0.0.1/adda_load?host=db.example.com",
    "postgres://u:p@127.0.0.1/adda_load?sslmode=require",
    "mysql://u:p@127.0.0.1/adda_load",
    "not a url",
  ]) {
    assert.throws(() => validateDatabaseUrl(bad),
      (e) => e instanceof Refusal && !e.message.includes("p@"), bad);
  }
});

test("B95-C percentiles: nearest-rank, exact on known samples", () => {
  const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.deepEqual(stats(hundred),
    { n: 100, min: 1, p50: 50, p95: 95, p99: 99, max: 100, mean: 50.5 });
  assert.deepEqual(stats([10]), { n: 1, min: 10, p50: 10, p95: 10, p99: 10, max: 10, mean: 10 });
  assert.deepEqual(stats([]), { n: 0 });
  // Input order must not matter and input must not be mutated.
  const shuffled = [30, 10, 20];
  assert.equal(stats(shuffled).p50, 20);
  assert.deepEqual(shuffled, [30, 10, 20]);
  assert.throws(() => stats([1, Number.NaN]), /finite/);
});

test("B95-C classification: 429 vs 503 vs other by status, not code", () => {
  // http.mjs inflight shedding is 503 with code "rate_limited";
  // rpc.mjs buckets are 429 with the same code. Status decides.
  assert.equal(classify(429, "rate_limited"), "rate_limited_429");
  assert.equal(classify(503, "rate_limited"), "unavailable_503");
  assert.equal(classify(503, "auth_unavailable"), "unavailable_503");
  assert.equal(classify(200, null), "ok");
  assert.equal(classify(200, "rate_limited"), "other");
  assert.equal(classify(401, "sign_in"), "other");
  assert.equal(classify(500, "internal_error"), "other");
  assert.equal(classify(null, "network"), "other");
});

test("B95-C recorder: per-op attempts, classes, success-only latency", () => {
  const r = createRecorder(["send", "sync"]);
  r.record("send", 10, "ok", null);
  r.record("send", 30, "ok", null);
  r.record("send", 2, "rate_limited_429", "rate_limited");
  r.record("send", 1, "unavailable_503", "rate_limited");
  r.record("sync", 5, "other", "sign_in");
  const s = r.summary();
  assert.equal(s.attempts, 5);
  assert.equal(s.successes, 2);
  assert.deepEqual(s.byClass,
    { ok: 2, rate_limited_429: 1, unavailable_503: 1, other: 1 });
  assert.equal(s.rateLimited, 1);
  assert.equal(s.unavailable503, 1);
  assert.equal(s.latencyMs.send.n, 2);
  assert.equal(s.latencyMs.send.p50, 10);
  assert.deepEqual(s.errors, {
    "send:rate_limited_429:rate_limited": 1,
    "send:unavailable_503:rate_limited": 1,
    "sync:other:sign_in": 1,
  });
  assert.equal(s.perOp.send.attempts, 4);
});

test("B95-C convergence check: contiguous, complete, reader-equal", () => {
  const ok = checkConvergence({
    expectedByRoom: [3, 0],
    readersByRoom: [[{ seqs: [1, 2, 3] }, { seqs: [1, 2, 3] }],
      [{ seqs: [] }, { seqs: [] }]],
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.roomsChecked, 2);
  const gap = checkConvergence({
    expectedByRoom: [3],
    readersByRoom: [[{ seqs: [1, 3] }, { seqs: [1, 2, 3] }]],
  });
  assert.equal(gap.ok, false);
  assert.match(gap.mismatches.join(" "), /room 0 reader 0/);
  const short = checkConvergence({
    expectedByRoom: [2], readersByRoom: [[{ seqs: [1] }]],
  });
  assert.equal(short.ok, false);
  // No readers is a failed check, never a vacuous pass.
  assert.equal(checkConvergence({
    expectedByRoom: [0], readersByRoom: [[]],
  }).ok, false);
});

test("B95-C fake transport: full loop, cursors, per-room sends", async () => {
  const seqByRoom = new Map();
  const seen = [];
  const transport = async (token, op, data) => {
    seen.push([token, op]);
    if (op === "send") {
      const seq = (seqByRoom.get(data.room) ?? 0) + 1;
      seqByRoom.set(data.room, seq);
      return { status: 200, body: { version: 1, result: { event: { seq } } } };
    }
    if (op === "sync")
      return { status: 200, body: { version: 1, result: {
        events: [], next: seqByRoom.get(data.room) ?? 0, more: false } } };
    return { status: 200, body: { version: 1, result: {} } };
  };
  const clients = [
    { token: "a", room: "r0", roomIndex: 0 },
    { token: "b", room: "r0", roomIndex: 0 },
    { token: "c", room: "r1", roomIndex: 1 },
  ];
  const out = await executeLoad({
    transport, clients, durationMs: 55, intervalMs: 20,
    envelope: "synthetic", newClientId: () => "cid",
  });
  assert.equal(out.summary.byClass.other, 0);
  assert.ok(out.cyclesPerClient.min >= 2, JSON.stringify(out.cyclesPerClient));
  assert.equal(out.sendsByRoom.reduce((a, b) => a + b, 0),
    out.summary.perOp.send.successes);
  assert.equal(out.sendsByRoom.length, 2);
  assert.ok(seen.every(([, op]) =>
    ["typing_set", "send", "sync", "room_state"].includes(op)));
});

test("B95-C fake transport: 429/503/network counted, loop survives", async () => {
  let call = 0;
  const transport = async () => {
    call++;
    if (call % 4 === 1)
      return { status: 429, body: { error: { code: "rate_limited" } } };
    if (call % 4 === 2)
      return { status: 503, body: { error: { code: "rate_limited" } } };
    if (call % 4 === 3) throw new Error("socket reset");
    return { status: 200, body: { version: 1, result: { next: 0 } } };
  };
  const out = await executeLoad({
    transport,
    clients: [{ token: "a", room: "r0", roomIndex: 0 }],
    durationMs: 45, intervalMs: 15,
    envelope: "synthetic", newClientId: () => "cid",
  });
  assert.ok(out.summary.byClass.rate_limited_429 >= 1);
  assert.ok(out.summary.byClass.unavailable_503 >= 1);
  assert.ok(out.summary.byClass.other >= 1);
  assert.ok(Object.keys(out.summary.errors)
    .some((k) => k.endsWith(":network")));
});

test("B95-C fake transport: convergence paging follows more/next", async () => {
  const events = Array.from({ length: 5 }, (_, i) => ({ seq: i + 1 }));
  const transport = async (token, op, data) => {
    assert.equal(op, "sync");
    const page = events.filter((e) => e.seq > data.after).slice(0, data.limit);
    const next = page.at(-1)?.seq ?? data.after;
    return { status: 200, body: { version: 1, result: {
      events: page, next, more: next < events.length } } };
  };
  const out = await collectConvergence({
    transport,
    readersByRoom: [[{ token: "a", room: "r0" }, { token: "b", room: "r0" }]],
    expectedByRoom: [5], limit: 2,
  });
  assert.equal(out.ok, true);
  assert.equal(out.readersByRoom[0][0].seqs.length, 5);
  assert.equal(out.readersByRoom[0][0].pages, 3);
  // A reader that errors is a failed check, never a silent pass.
  const bad = await collectConvergence({
    transport: async () => ({ status: 503, body: { error: { code: "rate_limited" } } }),
    readersByRoom: [[{ token: "a", room: "r0" }]],
    expectedByRoom: [5], limit: 2,
  });
  assert.equal(bad.ok, false);
  assert.match(bad.mismatches.join(" "), /503/);
});

test("B95-C markdown report carries honest labelling and numbers", () => {
  const md = renderMarkdown({
    synthetic: true, loopbackOnly: true, clients: 25, rooms: 2,
    durationS: 10, intervalMs: 2100, startedAt: "2026-12-29T00:00:00Z",
    database: { kind: "embedded-pglite" },
    environment: { node: "v24.0.0", platform: "linux", arch: "x64",
      cpus: 4, totalMemMb: 8192 },
    attempts: 100, successes: 98,
    byClass: { ok: 98, rate_limited_429: 1, unavailable_503: 1, other: 0 },
    latencyMs: { send: { n: 25, min: 1, p50: 2, p95: 3, p99: 4, max: 5, mean: 2.5 } },
    errors: {}, memory: [{ rssMb: 500 }, { rssMb: 550 }],
    convergence: { ok: true, roomsChecked: 2, mismatches: [] },
  });
  assert.match(md, /SYNTHETIC/);
  assert.match(md, /loopback/i);
  assert.match(md, /not.*capacity/i);
  assert.match(md, /\| send \| 25 \|/);
  assert.match(md, /429/);
  assert.match(md, /503/);
  assert.match(md, /embedded-pglite/);
});
