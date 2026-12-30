// Adda synthetic load harness — pure logic shared by
// scripts/load-soak.mjs (real loopback fixture) and its unit
// tests (fake transport). SYNTHETIC ONLY, LOOPBACK ONLY: there
// is deliberately no remote-target mode anywhere in this file.
//
// Why a library: percentiles, 429-vs-503 classification, safety
// guards and reader convergence decide what a run *means*. They
// are pinned by services/network/test/b95-c-load-harness.test.mjs
// so a reporting regression cannot turn a synthetic loopback
// run into a false capacity claim.
import { cpus, loadavg, totalmem } from "node:os";
import { performance } from "node:perf_hooks";

export const CLIENT_TIERS = [25, 50, 100, 250, 500];
export const LIMITS = Object.freeze({
  minClients: 2, maxClients: 500, largeClientsAbove: 100,
  minDurationS: 5, maxDurationS: 3600, longDurationAboveS: 300,
  minIntervalMs: 250, maxIntervalMs: 60_000,
  // clients x cycles x 4 ops. 500 clients x 1800 s at the
  // default 2100 ms pacing is ~1.71M; an hour of it refuses.
  maxEstimatedOps: 2_000_000,
  minTimeoutMs: 1000, maxTimeoutMs: 30_000,
  maxPool: 32,
});
export const OPS = ["typing_set", "send", "sync", "room_state"];

export class Refusal extends Error {}

const KNOWN_ARGS = ["clients", "duration", "interval-ms", "host",
  "json", "md", "allow-large", "allow-long", "converge",
  "database-url-env", "pool-max", "request-timeout-ms"];

// Strict flag parsing (REV-18/19 lessons preserved): only the
// documented flags, each at most once, each with a value, no
// equals form, no positionals, decimal integers only, refused
// rather than clamped into a different run than asked.
export function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    const name = typeof v === "string" && v.startsWith("--")
      ? v.slice(2) : null;
    if (!name || !KNOWN_ARGS.includes(name) ||
        Object.hasOwn(args, name) ||
        argv[i + 1] === undefined ||
        String(argv[i + 1]).startsWith("--")) {
      throw new Refusal(name && KNOWN_ARGS.includes(name)
        ? `Refusing --${name}: expected one value, each flag once`
        : `Refusing argument ${JSON.stringify(v)}: ` +
          `expected --${KNOWN_ARGS.join("|--")} <value>, each once`);
    }
    args[name] = argv[++i];
  }
  const intArg = (name, fallback, min, max) => {
    const raw = args[name];
    if (raw === undefined) return fallback;
    if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max)
      throw new Refusal(`Refusing --${name} ${JSON.stringify(raw)}: ` +
        `expected an integer ${min}..${max}`);
    return Number(raw);
  };
  const yesNo = (name, fallback) => {
    const raw = args[name];
    if (raw === undefined) return fallback;
    if (raw !== "yes" && raw !== "no")
      throw new Refusal(`Refusing --${name} ${JSON.stringify(raw)}: ` +
        `expected yes|no`);
    return raw === "yes";
  };
  const clients = intArg("clients", 16,
    LIMITS.minClients, LIMITS.maxClients);
  const durationS = intArg("duration", 60,
    LIMITS.minDurationS, LIMITS.maxDurationS);
  // Default pacing 2100 ms: typing_set bucket is 30/min per
  // session (rpc.mjs), so the old 1100 ms default (54/min)
  // measured the limiter after ~33 s, not the core.
  const intervalMs = intArg("interval-ms", 2100,
    LIMITS.minIntervalMs, LIMITS.maxIntervalMs);
  const allowLarge = yesNo("allow-large", false);
  const allowLong = yesNo("allow-long", false);
  if (clients > LIMITS.largeClientsAbove && !allowLarge)
    throw new Refusal(`Refusing --clients ${clients}: runs above ` +
      `${LIMITS.largeClientsAbove} clients need --allow-large yes ` +
      `(tiers ${CLIENT_TIERS.join("/")}; hard cap ${LIMITS.maxClients})`);
  if (durationS > LIMITS.longDurationAboveS && !allowLong)
    throw new Refusal(`Refusing --duration ${durationS}: runs above ` +
      `${LIMITS.longDurationAboveS}s need --allow-long yes ` +
      `(hard cap ${LIMITS.maxDurationS}s; access tokens live 10 min)`);
  const estimatedOps = clients * 4 *
    Math.ceil(durationS * 1000 / intervalMs);
  if (estimatedOps > LIMITS.maxEstimatedOps)
    throw new Refusal(`Refusing run: estimated operations ` +
      `${estimatedOps} exceeds cap ${LIMITS.maxEstimatedOps} ` +
      `(clients x cycles x 4 ops); shorten --duration or ` +
      `raise --interval-ms`);
  const host = args.host ?? "127.0.0.1";
  if (!["127.0.0.1", "::1", "localhost"].includes(host))
    throw new Refusal(`Refusing non-loopback host: ${host} ` +
      `(synthetic harness binds loopback only; no remote mode)`);
  const pathArg = (name) => {
    const raw = args[name];
    if (raw === undefined) return null;
    if (!raw || raw.includes("\0"))
      throw new Refusal(`Refusing --${name}: expected a file path`);
    return raw;
  };
  const jsonPath = pathArg("json");
  const mdPath = pathArg("md");
  if (jsonPath && mdPath && jsonPath === mdPath)
    throw new Refusal("Refusing --json/--md: expected different paths");
  const databaseUrlEnv = args["database-url-env"] ?? null;
  if (databaseUrlEnv !== null &&
      !/^[A-Z][A-Z0-9_]{0,63}$/.test(databaseUrlEnv))
    throw new Refusal(`Refusing --database-url-env ` +
      `${JSON.stringify(databaseUrlEnv)}: expected an environment ` +
      `variable name (the URL itself never goes on the command line)`);
  if (args["pool-max"] !== undefined && !databaseUrlEnv)
    throw new Refusal("Refusing --pool-max: only meaningful with " +
      "--database-url-env (embedded PGlite has no pool)");
  const poolMax = intArg("pool-max", 8, 1, LIMITS.maxPool);
  const requestTimeoutMs = intArg("request-timeout-ms", 10_000,
    LIMITS.minTimeoutMs, LIMITS.maxTimeoutMs);
  return {
    clients, durationS, intervalMs, host,
    bindHost: host === "localhost" ? "127.0.0.1" : host,
    jsonPath, mdPath, allowLarge, allowLong,
    converge: yesNo("converge", true),
    databaseUrlEnv, poolMax, requestTimeoutMs, estimatedOps,
  };
}

// Real-PostgreSQL mode is loopback-disposable only, same rule
// as test/database-fixture.mjs. The URL is never echoed: it
// carries a password. Query params refuse except sslmode=disable
// so ?host= cannot redirect the connection elsewhere.
export function validateDatabaseUrl(raw) {
  let url;
  try { url = new URL(raw); } catch {
    throw new Refusal("Refusing database URL: not a valid URL");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol))
    throw new Refusal("Refusing database URL: expected postgres://");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    throw new Refusal("Refusing database URL: non-loopback host " +
      "(disposable local PostgreSQL only)");
  for (const [key, value] of url.searchParams) {
    if (!(key === "sslmode" && value === "disable"))
      throw new Refusal(`Refusing database URL: query parameter ` +
        `${JSON.stringify(key)} not allowed (only sslmode=disable)`);
  }
  if (url.hash || url.pathname.length < 2)
    throw new Refusal("Refusing database URL: expected /<database>");
  return { hostname: url.hostname };
}

// Nearest-rank percentile: p95 of 1..100 is 95. (The pre-B95
// floor(q*n) index reported 96/51-style values and is gone.)
export function stats(values) {
  if (!values.length) return { n: 0 };
  for (const v of values)
    if (!Number.isFinite(v) || v < 0)
      throw new Error("stats: expected finite non-negative samples");
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q) => sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
  const round = (v) => Math.round(v * 10) / 10;
  return {
    n: sorted.length,
    min: round(sorted[0]),
    p50: round(at(0.5)), p95: round(at(0.95)), p99: round(at(0.99)),
    max: round(sorted.at(-1)),
    mean: round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
  };
}

// Classification is by HTTP status, never by error code alone:
// rpc.mjs per-session buckets answer 429 "rate_limited" while
// http.mjs inflight shedding answers 503 "rate_limited" and
// auth fail-closed answers 503 "auth_unavailable". The pre-B95
// harness collapsed all three into one rateLimited count.
export function classify(status, code) {
  if (status === 429) return "rate_limited_429";
  if (status === 503) return "unavailable_503";
  if (Number.isInteger(status) && status >= 200 && status < 300 && !code)
    return "ok";
  return "other";
}

export function createRecorder(ops = OPS) {
  const samples = Object.fromEntries(ops.map((op) => [op, []]));
  const perOp = Object.fromEntries(ops.map((op) => [op, {
    attempts: 0, successes: 0,
    byClass: { ok: 0, rate_limited_429: 0, unavailable_503: 0, other: 0 },
  }]));
  const errors = {};
  let attempts = 0;
  return {
    record(op, ms, cls, code) {
      if (!perOp[op]) throw new Error(`recorder: unknown op ${op}`);
      attempts++;
      perOp[op].attempts++;
      perOp[op].byClass[cls]++;
      if (cls === "ok") {
        perOp[op].successes++;
        samples[op].push(ms);
      } else {
        const key = `${op}:${cls}:${code ?? "unknown"}`;
        errors[key] = (errors[key] ?? 0) + 1;
      }
    },
    summary() {
      const byClass = { ok: 0, rate_limited_429: 0,
        unavailable_503: 0, other: 0 };
      for (const op of ops)
        for (const cls of Object.keys(byClass))
          byClass[cls] += perOp[op].byClass[cls];
      return {
        attempts, successes: byClass.ok, byClass,
        // Back-compatible field, narrowed: 429 only (was 429+503).
        rateLimited: byClass.rate_limited_429,
        unavailable503: byClass.unavailable_503,
        latencyMs: Object.fromEntries(
          ops.map((op) => [op, stats(samples[op])])),
        perOp, errors,
      };
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One measured RPC through an injected transport:
// transport(token, op, data) -> {status, body} (throws on
// network/timeout). Returns the result on ok, else null.
async function measured(recorder, transport, token, op, data) {
  const started = performance.now();
  let status = null, body = null, code = null;
  try {
    ({ status, body } = await transport(token, op, data));
    code = body?.error?.code ?? null;
    if (classify(status, code) === "ok" &&
        (!body || !Object.hasOwn(body, "result")))
      code = "invalid_response";
  } catch (error) {
    code = ["AbortError", "TimeoutError"].includes(error?.name)
      ? "timeout" : "network";
  }
  const ms = performance.now() - started;
  const cls = classify(status, code);
  recorder.record(op, ms, cls,
    code ?? (cls === "ok" ? null : `http_${status}`));
  return cls === "ok" ? body.result : null;
}

// The load loop. Each client: typing_set -> send -> sync
// (cursor advances) -> room_state, paced by intervalMs,
// staggered across min(interval, duration/2) so 500 clients do
// not thundering-herd at t=0 and a 2-client short run still
// starts both clients. Deadline caps every sleep (REV-20).
export async function executeLoad({ transport, clients, durationMs,
    intervalMs, envelope, newClientId }) {
  if (!Array.isArray(clients) || !clients.length ||
      !(durationMs > 0) || !(intervalMs > 0))
    throw new Error("executeLoad: expected clients, durationMs, intervalMs");
  const recorder = createRecorder();
  const roomCount = Math.max(...clients.map((c) => c.roomIndex)) + 1;
  const sendsByRoom = Array.from({ length: roomCount }, () => 0);
  const cycles = clients.map(() => 0);
  const deadline = Date.now() + durationMs;
  const spread = Math.min(intervalMs, durationMs / 2);
  await Promise.all(clients.map(async (client, index) => {
    let cursor = 0;
    const offset = Math.floor(index / clients.length * spread);
    if (offset > 0) await sleep(Math.min(offset, deadline - Date.now()));
    while (Date.now() < deadline) {
      const cycleStart = Date.now();
      cycles[index]++;
      await measured(recorder, transport, client.token,
        "typing_set", { room: client.room });
      const sent = await measured(recorder, transport, client.token,
        "send", { room: client.room, rev: 1,
          clientId: newClientId(), envelope });
      if (sent !== null) sendsByRoom[client.roomIndex]++;
      const page = await measured(recorder, transport, client.token,
        "sync", { room: client.room, after: cursor, limit: 50 });
      if (page && Number.isInteger(page.next)) cursor = page.next;
      await measured(recorder, transport, client.token,
        "room_state", { room: client.room });
      const wait = Math.min(intervalMs - (Date.now() - cycleStart),
        deadline - Date.now());
      if (wait > 0) await sleep(wait);
    }
  }));
  return {
    summary: recorder.summary(), sendsByRoom,
    cyclesPerClient: {
      min: Math.min(...cycles), max: Math.max(...cycles),
      total: cycles.reduce((a, b) => a + b, 0),
    },
    wallMs: durationMs,
  };
}

// Pure convergence verdict: every reader of a room must see
// exactly seq 1..expected (fresh synthetic rooms, one event per
// successful send, nothing else writes events), identical
// across readers. Mismatches are bounded, human-readable.
export function checkConvergence({ expectedByRoom, readersByRoom }) {
  const mismatches = [];
  readersByRoom.forEach((readers, room) => {
    const expected = expectedByRoom[room];
    if (!readers.length && mismatches.length < 20)
      mismatches.push(`room ${room}: no readers checked`);
    readers.forEach((reader, i) => {
      const seqs = reader.seqs ?? [];
      const contiguous = seqs.length === expected &&
        seqs.every((seq, j) => seq === j + 1);
      if (!contiguous && mismatches.length < 20)
        mismatches.push(`room ${room} reader ${i}: expected ` +
          `${expected} contiguous seqs 1..${expected}, got ` +
          `${seqs.length} seqs` +
          (seqs.length ? ` ${seqs[0]}..${seqs.at(-1)}` : ""));
      if (reader.error && mismatches.length < 20)
        mismatches.push(`room ${room} reader ${i}: ${reader.error}`);
    });
    const [first, ...rest] = readers;
    if (first && rest.some((r) =>
        JSON.stringify(r.seqs) !== JSON.stringify(first.seqs)) &&
        mismatches.length < 20)
      mismatches.push(`room ${room}: readers disagree`);
  });
  return { ok: mismatches.length === 0,
    roomsChecked: readersByRoom.length, mismatches };
}

// Reader convergence over the transport: page sync from 0
// (limit <= 100 per delivery.mjs) until more=false. Bounded
// pages so a broken more/next cannot loop forever; any
// non-ok page is a failed check, never a silent pass. Note
// sync bucket is 60/min per session: a room needing >60 pages
// (6000 events) will 429 here and report not-converged —
// raise limit is capped by the server, so split rooms instead.
export async function collectConvergence({ transport, readersByRoom,
    expectedByRoom, limit = 100 }) {
  const collected = [];
  for (const readers of readersByRoom) {
    const roomReaders = [];
    for (const reader of readers) {
      const seqs = [];
      let after = 0, pages = 0, error = null;
      const maxPages = Math.ceil((expectedByRoom[collected.length] ?? 0) /
        limit) + 2;
      while (pages < maxPages) {
        let status = null, body = null, code = null;
        try {
          ({ status, body } = await transport(reader.token, "sync",
            { room: reader.room, after, limit }));
          code = body?.error?.code ?? null;
        } catch { code = "network"; }
        pages++;
        if (classify(status, code) !== "ok") {
          error = `sync page ${pages} failed: status=${status} ` +
            `code=${code ?? "unknown"}`;
          break;
        }
        const page = body.result;
        if (!Array.isArray(page?.events) ||
            !Number.isInteger(page?.next)) {
          error = `sync page ${pages} malformed result`;
          break;
        }
        for (const event of page.events) seqs.push(event.seq);
        if (!page.more) break;
        if (page.next <= after) {
          error = `sync page ${pages} made no progress ` +
            `(after=${after} next=${page.next} more=true)`;
          break;
        }
        after = page.next;
        if (pages >= maxPages)
          error = `sync exceeded ${maxPages} pages`;
      }
      roomReaders.push({ seqs, pages, ...(error ? { error } : {}) });
    }
    collected.push(roomReaders);
  }
  return { ...checkConvergence({ expectedByRoom,
      readersByRoom: collected }),
    readersByRoom: collected.map((readers) => readers.map(
      ({ seqs, pages, error }) => ({ events: seqs.length, pages,
        ...(error ? { error } : {}), seqs }))) };
}

export function collectEnvironment() {
  return {
    node: process.version, platform: process.platform,
    arch: process.arch, cpus: cpus().length,
    totalMemMb: Math.round(totalmem() / 1048576),
    // Host contention context: a run sharing its CPU with other
    // work must not be read as a clean-host number.
    loadAvg1m: Math.round(loadavg()[0] * 100) / 100,
  };
}

export function renderMarkdown(report) {
  const ms = (v) => v === undefined || v === null ? "—" : v;
  const lines = [
    "# Adda synthetic load run — SYNTHETIC, loopback only",
    "",
    "> Synthetic clients, synthetic envelope, loopback bind. " +
      "These numbers describe this fixture on this hardware; " +
      "they are **not** production capacity and do not support " +
      "a 500-user (or any concurrent-user) capacity claim.",
    "",
    `- Started: ${report.startedAt}`,
    `- Clients: ${report.clients} in ${report.rooms} room(s), ` +
      `duration ${report.durationS}s, interval ${report.intervalMs}ms`,
    `- Database: ${report.database?.kind ?? "unknown"}` +
      (report.database?.poolMax
        ? ` (pool max ${report.database.poolMax})` : ""),
    `- Environment: node ${report.environment?.node}, ` +
      `${report.environment?.platform}/${report.environment?.arch}, ` +
      `${report.environment?.cpus} CPUs, ` +
      `${report.environment?.totalMemMb} MB RAM` +
      (report.environment?.loadAvg1m !== undefined
        ? `, load avg 1m ${report.environment.loadAvg1m} at report time`
        : ""),
    `- Attempts: ${report.attempts}, successes: ${report.successes}`,
    `- By class: ok=${report.byClass.ok}, ` +
      `429 rate_limited=${report.byClass.rate_limited_429}, ` +
      `503 unavailable=${report.byClass.unavailable_503}, ` +
      `other=${report.byClass.other}`,
    "",
    "## Per-op latency (successful ops only, ms, nearest-rank)",
    "",
    "| op | n | min | p50 | p95 | p99 | max | mean |",
    "|---|---:|---:|---:|---:|---:|---:|---:|",
    ...Object.entries(report.latencyMs).map(([op, s]) =>
      `| ${op} | ${s.n} | ${ms(s.min)} | ${ms(s.p50)} | ` +
      `${ms(s.p95)} | ${ms(s.p99)} | ${ms(s.max)} | ${ms(s.mean)} |`),
    "",
    "## Errors by op:class:code",
    "",
    ...(Object.keys(report.errors).length
      ? Object.entries(report.errors).map(([k, v]) => `- ${k}: ${v}`)
      : ["- none"]),
    "",
    "## Reader convergence",
    "",
    report.convergence
      ? `- ${report.convergence.ok ? "PASS" : "FAIL"}: ` +
        `${report.convergence.roomsChecked} room(s) checked` +
        (report.convergence.mismatches?.length
          ? `\n${report.convergence.mismatches
              .map((m) => `- ${m}`).join("\n")}` : "")
      : "- skipped (--converge no)",
    "",
    "## Memory (RSS, whole harness process incl. fixture)",
    "",
    report.memory?.length
      ? `- ${report.memory[0].rssMb} MB → ` +
        `${report.memory.at(-1).rssMb} MB ` +
        `(${report.memory.length} samples)`
      : "- no samples",
    "",
  ];
  return lines.join("\n");
}
