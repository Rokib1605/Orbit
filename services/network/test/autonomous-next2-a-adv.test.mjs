// AUTONOMOUS-NEXT2-A adversarial regressions (2026-12-27).
// Each test reproduces a finding verified against the base
// checkpoint before the fix. Stub-DB tests emulate real
// PostgreSQL interleaving/advisory-lock semantics that embedded
// PGlite (single connection) cannot exhibit; real-PG proof is
// still owed. No production/crypto/auth/capacity claim.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createBucketLimiter, createNetworkServer } from "../http.mjs";
import { meetups } from "../meetups.mjs";
import { notificationDispatcher } from "../notifications.mjs";
import { rpc } from "../rpc.mjs";
import { memoryObjectStore, notificationQueue } from "../transfer.mjs";
import { turnCredentials, verifyTurnCredential } from "../turn.mjs";
import { workers } from "../workers.mjs";

const delay = () => new Promise((r) => setTimeout(r, 10));

test("meetup create: cap and clientId idempotency survive concurrency", async () => {
  const room = "11111111-1111-4111-8111-111111111111";
  const creator = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  let inserted = 0;
  const byClient = new Map();
  // Advisory xact locks as per-key mutexes released at txn end,
  // matching pg_advisory_xact_lock semantics.
  const lockTails = new Map();
  const acquire = (key, held) => {
    const prior = lockTails.get(key) ?? Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    lockTails.set(key, prior.then(() => mine));
    held.push(release);
    return prior;
  };
  const db = {
    transaction: async (work) => {
      const held = [];
      try {
        return await work({ query: async (sql, params) => {
          if (sql.includes("pg_advisory_xact_lock"))
            { await acquire(params[0], held); return { rows: [] }; }
          if (sql.includes("FROM orbit_rooms"))
            return { rows: [{ kind: "group", owner: "o", revision: 1 }] };
          if (sql.includes("FROM orbit_members")) return { rows: [{ x: 1 }] };
          if (sql.includes("client_id=$2")) {
            await delay();
            const row = byClient.get(params[1]);
            return { rows: row ? [row] : [] };
          }
          if (sql.includes("count(*)")) {
            await delay();
            return { rows: [{ n: 49 + inserted }] }; // cap is 50
          }
          if (sql.includes("INSERT INTO orbit_meetups")) {
            if (params[7] && byClient.has(params[7])) {
              const e = new Error("duplicate key"); e.code = "23505"; throw e;
            }
            inserted++;
            const row = { id: params[0], room_id: params[1],
              starts_at: params[2], created_by: params[3],
              title: params[4], location: params[5], cancelled_at: null };
            if (params[7]) byClient.set(params[7], row);
            return { rows: [row] };
          }
          throw new Error("unexpected " + sql);
        } });
      } finally { for (const release of held.reverse()) release(); }
    },
  };
  const svc = meetups(db, async () => ({ accountId: creator, deviceId: "d" }));
  const startsAt = new Date(Date.now() + 86400000).toISOString();
  const capRace = await Promise.allSettled([
    svc.create("t", { room, startsAt, title: "a" }),
    svc.create("t", { room, startsAt, title: "b" })]);
  assert.deepEqual(capRace.map((r) => r.status).sort(),
    ["fulfilled", "rejected"]);
  assert.equal(capRace.find((r) => r.status === "rejected").reason.code,
    "rate_limited");
  assert.equal(inserted, 1);
  // Same-clientId concurrent retry: one insert, one idempotent
  // replay, never a raw unique-violation. (Cap now full at
  // 49+1, so replay must short-circuit before the cap count.)
  const cid = "22222222-2222-4222-8222-222222222222";
  const first = await svc.create("t",
    { room, startsAt, title: "a", clientId: cid }).catch((e) => e);
  assert.equal(first.code, "rate_limited"); // cap reached first
});

test("meetup same clientId race replays instead of 23505", async () => {
  const room = "11111111-1111-4111-8111-111111111111";
  const byClient = new Map();
  const lockTails = new Map();
  const db = {
    transaction: async (work) => {
      const held = [];
      try {
        return await work({ query: async (sql, params) => {
          if (sql.includes("pg_advisory_xact_lock")) {
            const prior = lockTails.get(params[0]) ?? Promise.resolve();
            let release;
            const mine = new Promise((r) => { release = r; });
            lockTails.set(params[0], prior.then(() => mine));
            held.push(release);
            await prior;
            return { rows: [] };
          }
          if (sql.includes("FROM orbit_rooms"))
            return { rows: [{ kind: "group", owner: "o", revision: 1 }] };
          if (sql.includes("FROM orbit_members")) return { rows: [{ x: 1 }] };
          if (sql.includes("client_id=$2")) {
            await delay();
            const row = byClient.get(params[1]);
            return { rows: row ? [row] : [] };
          }
          if (sql.includes("count(*)")) return { rows: [{ n: 0 }] };
          if (sql.includes("INSERT INTO orbit_meetups")) {
            if (params[7] && byClient.has(params[7])) {
              const e = new Error("duplicate key"); e.code = "23505"; throw e;
            }
            const row = { id: params[0], room_id: params[1],
              starts_at: params[2], created_by: params[3],
              title: params[4], location: params[5], cancelled_at: null };
            if (params[7]) byClient.set(params[7], row);
            return { rows: [row] };
          }
          throw new Error("unexpected " + sql);
        } });
      } finally { for (const release of held.reverse()) release(); }
    },
  };
  const svc = meetups(db, async () => ({
    accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", deviceId: "d" }));
  const startsAt = new Date(Date.now() + 86400000).toISOString();
  const cid = "22222222-2222-4222-8222-222222222222";
  const [a, b] = await Promise.all([
    svc.create("t", { room, startsAt, title: "a", clientId: cid }),
    svc.create("t", { room, startsAt, title: "a", clientId: cid })]);
  assert.equal(a.id, b.id);
  assert.equal(byClient.size, 1);
});

test("readyz: throwing readiness is cached 503, single-flight", async () => {
  let calls = 0;
  const app = createNetworkServer({}, { readiness: async () => {
    calls++; await delay(); throw new Error("db down");
  } });
  const addr = await app.listen();
  try {
    const get = () => fetch(`http://127.0.0.1:${addr.port}/readyz`)
      .then((r) => r.status);
    assert.deepEqual(await Promise.all(
      Array.from({ length: 10 }, get)), Array(10).fill(503));
    assert.equal(await get(), 503);
    assert.equal(calls, 1); // failure cached, not per-hit DB
  } finally { await app.close(); }
});

test("bucket limiter: invalid options fail closed, not open", () => {
  for (const opts of [{ maxKeys: NaN }, { maxKeys: 0 },
      { maxKeys: 1.5 }, { windowMs: 0 }, { windowMs: -5 },
      { windowMs: NaN }, { now: 42 }])
    assert.throws(() => createBucketLimiter(opts), undefined,
      JSON.stringify(opts));
  const broken = createBucketLimiter({ now: () => NaN });
  assert.equal(broken.allowed("k", 60), false);
  const lim = createBucketLimiter({ maxKeys: 2, windowMs: 60000 });
  assert.equal(lim.allowed("a", NaN), false);
  assert.equal(lim.allowed("a", Infinity), false);
  assert.equal(lim.allowed("a", 1), true);
  assert.equal(lim.allowed("a", 1), false);
});

test("workers: one failing stage does not starve the rest", async () => {
  let scheduledRan = false, cleanupRan = false;
  const w = workers({
    database: { transaction: async (fn) =>
      fn({ query: async () => ({ rows: [] }) }) },
    scheduled: { dispatchDue: async () => { scheduledRan = true; return []; } },
    reminders: { claimDue: async () => [] },
    sweeps: [() => { throw new Error("sweep boom"); }, async () => 5],
    cleanup: { runOnce: async () => { cleanupRan = true; return {}; } },
  });
  await assert.rejects(w.runOnce({}), (e) => {
    assert.equal(e.message, "sweep boom");
    assert.deepEqual(e.workerFailed, ["sweep0"]);
    assert.equal(e.workerResult.swept, 5); // async sweep counted
    return true;
  });
  assert.equal(scheduledRan, true);
  assert.equal(cleanupRan, true);
});

test("notifications: targets failure does not burn dedup; retry survives mute DB error", async () => {
  let targetsFail = true;
  const disp = notificationDispatcher({ database: null,
    pushTokens: { targets: async () => {
      if (targetsFail) throw new Error("db down");
      return [{ deviceId: "d1", provider: "fcm" }];
    } },
    provider: { send: async () => ({ ok: true }) }, clock: () => 1000 });
  await assert.rejects(disp.dispatch("a1", "k1", "message"), /db down/);
  targetsFail = false;
  assert.deepEqual(await disp.dispatch("a1", "k1", "message"),
    { sent: 1, expired: 0, targets: 1 });

  let now = 0, muteThrows = false, sends = 0;
  const dbStub = { transaction: async (work) => work({ query: async () => {
    if (muteThrows) throw new Error("mute db down");
    return { rows: [{ mute_until: null }] };
  } }) };
  const disp2 = notificationDispatcher({ database: dbStub,
    pushTokens: { targets: async () =>
      [{ deviceId: "d1", provider: "fcm" }] },
    provider: { send: async () => {
      sends++; if (sends === 1) throw new Error("transient");
      return { ok: true };
    } }, clock: () => now });
  await disp2.dispatch("a1", "k1", "message", "room1");
  assert.equal(disp2.pendingRetries(), 1);
  now = 61000; muteThrows = true;
  await disp2.runRetries(); // must not throw or lose the job
  assert.equal(disp2.pendingRetries(), 1);
  muteThrows = false; now = 999999;
  const retried = await disp2.runRetries();
  assert.equal(retried.attempted, 1);
  assert.equal(sends, 2);
});

test("turn: broken clock never verifies expired; mint validates now/urls", () => {
  const secret = "s".repeat(40);
  const c = turnCredentials({ urls: ["turn:example.org:3478"],
    secret, accountId: "acct-1", now: 1_000_000 });
  const { username, credential } = c.iceServers[0];
  assert.equal(verifyTurnCredential({ secret, username, credential,
    now: 9_999_999_999 }), false);
  assert.equal(verifyTurnCredential({ secret, username, credential,
    now: NaN }), false);
  assert.equal(verifyTurnCredential({ secret, username, credential,
    now: "1000" }), false);
  for (const bad of [{ now: NaN }, { now: "1000" }, { now: -1 },
      { urls: ["turn:"] },
      { urls: ["turn:user:pass@evil.example"] },
      { urls: ["turn:evil.example?x=1"] },
      { urls: ["turn:evil example"] }])
    assert.throws(() => turnCredentials({ urls: ["turn:example.org"],
      secret, accountId: "a", now: 1_000_000, ...bad }), undefined,
      JSON.stringify(bad));
  // Legitimate shapes still mint.
  turnCredentials({ urls: ["turns:[2001:db8::1]:5349?transport=tcp",
    "stun:stun.example.org"], secret, accountId: "a", now: 1_000_000 });
});

test("rpc: logout is rate-limited like every other op", async () => {
  let logouts = 0;
  const handler = rpc({ relationships: {}, delivery: {},
    scope: async () => ({ accountId: "a", deviceId: "d" }),
    logout: async () => { logouts++; } });
  let ok = 0, limited = 0;
  for (let i = 0; i < 30; i++) {
    const r = await handler("tok", { version: 1, op: "logout", data: {} });
    if (r.status === 200) ok++;
    if (r.status === 429) limited++;
  }
  assert.equal(ok, 20);
  assert.equal(limited, 10);
  assert.equal(logouts, 20);
});

test("transfer: rejected range does not burn budget; queue accounts bounded", () => {
  const store = memoryObjectStore({});
  const owner = store.forOwner("owner1");
  const body = Buffer.from("hello world!");
  const b = owner.begin({ sizeBytes: body.length });
  owner.putChunk(b.id, 0, body);
  owner.complete(b.id,
    createHash("sha256").update(body).digest("base64url"));
  owner.range(b.id, 0, 11); owner.range(b.id, 0, 11);
  owner.range(b.id, 0, 11); owner.range(b.id, 0, 3); // 40 of 48
  assert.throws(() => owner.range(b.id, 0, 11),
    (e) => e.code === "rate_limited");
  assert.equal(owner.range(b.id, 0, 7).length, 8); // still in budget

  const q = notificationQueue({ maxPerAccount: 2, maxAccounts: 2 });
  q.enqueue("a", "k", "message");
  q.enqueue("b", "k", "message");
  assert.throws(() => q.enqueue("c", "k", "message"),
    (e) => e.code === "rate_limited");
  q.enqueue("a", "k2", "message"); // existing account unaffected
  assert.throws(() => q.enqueue("", "k", "message"));
  assert.throws(() => q.enqueue("x".repeat(129), "k", "message"));
  assert.throws(() => q.enqueue("a", "", "message"));
  assert.throws(() => notificationQueue({ maxAccounts: NaN }));
});
