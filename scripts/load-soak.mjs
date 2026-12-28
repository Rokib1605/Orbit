#!/usr/bin/env node
// Adda network core load/soak — SYNTHETIC ONLY, LOOPBACK ONLY.
//
// Boots the real loopback fixture exactly as the test suite does:
// embedded PGlite (repo node_modules) + migrate() + sessions() +
// createNetworkServer() from services/network/http.mjs, seeds
// synthetic accounts/devices/rooms directly in SQL, issues synthetic
// sessions via session.issue({issuer:"test",...}), then drives
// POST /v1/rpc {version:1,op,data} with Bearer access tokens.
//
// Refuses any non-loopback host. Never point this at a real server:
// there is no mode for that. Rate limits in rpc.mjs apply
// (send 60/min, typing_set 30/min, room_state 60/min per session),
// so per-client pacing defaults stay under them; rate_limited
// responses are counted separately, not as failures of the core.
//
// Usage:
//   node load-soak.mjs [--clients 16] [--duration 60]
//                      [--interval-ms 1100] [--host 127.0.0.1]
//                      [--json out.json]
import { randomUUID as uuid } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

const REPO = new URL("../services/network/", import.meta.url);
// REV-19 adversarial: REV-18 made the VALUES strict, but the
// flag NAMES were not — "--clients=2" (equals form), a typo'd
// "--clints 2", an unknown flag, a positional argument, or a
// duplicate flag (last-wins) were all silently ignored and the
// script booted the DEFAULT 16-client/60 s run instead of the
// run asked for (verified: none refused; had to be killed).
// Only the documented flags, each at most once, each with a
// value, and nothing else on the command line.
const KNOWN_ARGS = ["clients", "duration", "interval-ms",
  "host", "json"];
const args = {};
{
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    const name = v.startsWith("--") ? v.slice(2) : null;
    if (!name || !KNOWN_ARGS.includes(name) ||
        Object.hasOwn(args, name) ||
        argv[i + 1] === undefined || argv[i + 1].startsWith("--")) {
      console.error(name && KNOWN_ARGS.includes(name)
        ? `Refusing --${name}: expected one value, each flag once`
        : `Refusing argument ${JSON.stringify(v)}: ` +
          `expected --${KNOWN_ARGS.join("|--")} <value>, each once`);
      process.exit(2);
    }
    args[name] = argv[++i];
  }
}
// REV-18 adversarial: Number() coercion made --clients abc
// NaN, Math.min/max propagated it, and the script booted a
// zero-client fixture, ran zero seconds and exited 0 with a
// null-filled report (verified) — a false-success soak.
// "0x10"/"8.9"/"1e3" were likewise reinterpreted. Parse
// decimal integers strictly and refuse out-of-range values
// instead of clamping them into a different run than asked.
const intArg = (name, fallback, min, max) => {
  const raw = args[name];
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) {
    console.error(`Refusing --${name} ${JSON.stringify(raw)}: ` +
      `expected an integer ${min}..${max}`);
    process.exit(2);
  }
  return Number(raw);
};
const CLIENTS = intArg("clients", 16, 2, 256);
const DURATION_S = intArg("duration", 60, 5, 3600);
const INTERVAL_MS = intArg("interval-ms", 1100, 250, 60_000);
const HOST = args.host ?? "127.0.0.1";
if (!["127.0.0.1", "::1", "localhost"].includes(HOST)) {
  console.error(`Refusing non-loopback host: ${HOST}`);
  process.exit(2);
}
const bindHost = HOST === "localhost" ? "127.0.0.1" : HOST;

const { PGlite } = await import(
  new URL("node_modules/@electric-sql/pglite/dist/index.js", REPO).href
).catch(() => import("@electric-sql/pglite"));
const { migrate } = await import(new URL("database.mjs", REPO).href);
const { sessions } = await import(new URL("sessions.mjs", REPO).href);
const { createNetworkServer } = await import(new URL("http.mjs", REPO).href);
const { featureFlags } = await import(new URL("flags.mjs", REPO).href);

// --- boot fixture ---------------------------------------------------
const dir = await mkdtemp(join(tmpdir(), "adda-load-"));
const raw = new PGlite(dir);
const db = { transaction: (w) => raw.transaction(w), close: () => raw.close() };
await migrate(db);

const people = Array.from({ length: CLIENTS }, () => ({
  accountId: uuid(),
  deviceId: uuid(),
}));
// Group cap is 32 members (relationships.mjs); use rooms of 16.
const rooms = [];
for (let i = 0; i < CLIENTS; i += 16) {
  rooms.push({ id: uuid(), members: people.slice(i, i + 16) });
}
await db.transaction(async (c) => {
  for (const p of people) {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [
      p.accountId,
      p.accountId,
    ]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [
      p.deviceId,
      p.accountId,
    ]);
  }
  for (const room of rooms) {
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room.id, room.members[0].accountId],
    );
    for (const p of room.members) {
      await c.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room.id, p.accountId],
      );
    }
  }
});
const session = sessions(db);
const tokens = [];
for (const p of people) {
  const pair = await session.issue({
    issuer: "test",
    subject: p.accountId,
    deviceId: p.deviceId,
  });
  tokens.push(pair.access);
}
// REV-20 adversarial: omitting flags let rpc() re-derive them
// from the ambient environment, so an operator shell with
// ADDA_MODE=production (or ADDA_FLAGS=core:off) ran a soak in
// which every op was refused (verified: all samples n=0) —
// a different run than the synthetic lab fixture this script
// documents. Pin the lab flag set explicitly.
const server = createNetworkServer(session,
  { host: bindHost, port: 0, flags: featureFlags("", "lab", false) });
const address = await server.listen();
const base = `http://${bindHost === "::1" ? "[::1]" : bindHost}:${address.port}`;
console.log(
  `fixture up ${base} clients=${CLIENTS} rooms=${rooms.length} ` +
    `duration=${DURATION_S}s interval=${INTERVAL_MS}ms`,
);

// --- measurement ----------------------------------------------------
const samples = { send: [], sync: [], typing_set: [], room_state: [] };
const errors = {};
let rateLimited = 0;
async function rpc(access, op, data) {
  const started = performance.now();
  let res, body;
  try {
    // REV-20 adversarial: no per-request timeout, so one
    // stalled response held the client loop (and the whole
    // soak) past any --duration forever; the deadline is only
    // checked between cycles.
    res = await fetch(`${base}/v1/rpc`, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${access}`,
      },
      body: JSON.stringify({ version: 1, op, data }),
    });
    body = await res.json();
  } catch (error) {
    errors[`${op}:network`] = (errors[`${op}:network`] ?? 0) + 1;
    return null;
  }
  const ms = performance.now() - started;
  if (body?.error?.code === "rate_limited") {
    rateLimited++;
    return null;
  }
  if (!res.ok || body?.error) {
    const code = body?.error?.code ?? `http_${res.status}`;
    errors[`${op}:${code}`] = (errors[`${op}:${code}`] ?? 0) + 1;
    return null;
  }
  samples[op]?.push(ms);
  return body.result;
}

const envelope = Buffer.from("synthetic load packet").toString("base64url");
const deadline = Date.now() + DURATION_S * 1000;
const memory = [];
const memoryTimer = setInterval(() => {
  memory.push({
    at: new Date().toISOString(),
    rssMb: Math.round(process.memoryUsage().rss / 1048576),
  });
}, 5000);

async function clientLoop(index) {
  const room = rooms[Math.floor(index / 16)].id;
  const access = tokens[index];
  let cursor = 0;
  // Stagger starts to avoid a thundering herd at t=0.
  await new Promise((r) => setTimeout(r, (index % 16) * 60));
  while (Date.now() < deadline) {
    const cycleStart = Date.now();
    await rpc(access, "typing_set", { room });
    await rpc(access, "send", { room, rev: 1, clientId: uuid(), envelope });
    const page = await rpc(access, "sync", { room, after: cursor, limit: 50 });
    if (page && Number.isInteger(page.next)) cursor = page.next;
    await rpc(access, "room_state", { room });
    // REV-20 adversarial: the pacing sleep was not capped at
    // the deadline, so --duration 5 --interval-ms 60000 slept
    // ~60 s (verified: still running at 25 s) — the run was
    // not the duration asked for.
    const wait = Math.min(INTERVAL_MS - (Date.now() - cycleStart),
      deadline - Date.now());
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
}
await Promise.all(people.map((_, i) => clientLoop(i)));
clearInterval(memoryTimer);

function stats(values) {
  if (!values.length) return { n: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  const round = (v) => Math.round(v * 10) / 10;
  return {
    n: sorted.length,
    p50: round(at(0.5)),
    p95: round(at(0.95)),
    p99: round(at(0.99)),
    max: round(sorted.at(-1)),
    mean: round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
  };
}
const report = {
  synthetic: true,
  loopbackOnly: true,
  clients: CLIENTS,
  rooms: rooms.length,
  durationS: DURATION_S,
  intervalMs: INTERVAL_MS,
  latencyMs: Object.fromEntries(
    Object.entries(samples).map(([op, v]) => [op, stats(v)]),
  ),
  rateLimited,
  errors,
  memory,
};
console.log(JSON.stringify(report, null, 2));
if (args.json) await writeFile(args.json, JSON.stringify(report, null, 2));

await server.close();
await db.close();
await rm(dir, { recursive: true, force: true });
process.exit(Object.keys(errors).length ? 1 : 0);
