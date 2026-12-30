// B18-B adversarial next: AN1-AN6 (see REPORT.md). Embedded
// PGlite / loopback stubs only; flags off, synthetic-labelled.
// No push/device/production claim; 0/56 production-promoted.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { createNetworkServer } from "../http.mjs";
import { parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { postgres } from "../database.mjs";
import { inbox } from "../inbox.mjs";
import { presenceService } from "../presence.mjs";
import { availabilityService } from "../availability.mjs";
import { delivery } from "../delivery.mjs";
import { listenLab } from "../../identity/server.mjs";

const YEAR = 365 * 86400_000;

test("AN1 readyz cache stamped by a stepped clock does not pin stale readiness", async (t) => {
  let ready = true, probes = 0;
  const session = { relationships: {}, delivery: {} };
  const flags = { opEnabled: () => false, enabled: () => false };
  const app = createNetworkServer(session, {
    flags, readiness: async () => { probes++; return { ready }; },
  });
  const addr = await app.listen();
  t.after(() => app.close());
  const realNow = Date.now;
  const base = realNow();
  try {
    Date.now = () => base + 10 * YEAR; // clock stepped forward
    let res = await fetch(`http://127.0.0.1:${addr.port}/readyz`);
    assert.equal(res.status, 200);
    await res.text();
    ready = false; // DB drops, clock corrected
    Date.now = () => base;
    res = await fetch(`http://127.0.0.1:${addr.port}/readyz`);
    // Pre-fix: Date.now()-at is hugely negative (<=5000), so the
    // stale ready:true was served for years without re-probing.
    assert.equal(res.status, 503);
    await res.text();
    assert.ok(probes >= 2);
    // Within-window caching still works after correction.
    const before = probes;
    res = await fetch(`http://127.0.0.1:${addr.port}/readyz`);
    assert.equal(res.status, 503);
    await res.text();
    assert.equal(probes, before);
  } finally { Date.now = realNow; }
});

test("AN2 flag parser never echoes the invalid token (secret-paste leak)", () => {
  const secret = "sk-live-EXAMPLESECRETVALUE1234567890";
  for (const bad of [`OIDC_CLIENT_SECRET=${secret}`, secret,
      `b05:on,${"x".repeat(5000)}`]) {
    assert.throws(() => parseFlags(bad), (e) => {
      assert.ok(!e.message.includes(secret), e.message);
      assert.ok(e.message.length < 200, e.message.length);
      return true;
    });
  }
  // loadConfig surfaces the same error at startup (logs): no echo.
  assert.throws(() => loadConfig({ ADDA_FLAGS: secret }), (e) => {
    assert.ok(!e.message.includes(secret));
    assert.ok(!(e.errors ?? []).join(" ").includes(secret));
    return true;
  });
  // Valid parsing unchanged.
  assert.equal(parseFlags("b05:on,privacy:off").get("b05"), true);
});

test("AN3 received blocks do not load unbounded into presence/availability/sync", async (t) => {
  const db = await testDatabase(t);
  const A = uuid(), B = uuid(), dA = uuid(), dB = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [id, d] of [[A, dA], [B, dB]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [id, id]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [d, id]);
    }
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,1)",
      [room, A]);
    for (const id of [A, B])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)", [A, B].sort());
    await c.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)", [B, A]);
    // 600 strangers each block A (each within their own issued
    // cap): A's received set is unbounded by AB2's issued cap.
    for (let i = 0; i < 600; i++) {
      const s = uuid();
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [s, s]);
      await c.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)", [s, A]);
    }
  });
  const ids = { A, B, dA, dB };
  const resolve = async (_db, access) =>
    ({ accountId: ids[access], deviceId: ids["d" + access] });
  let maxBlockRows = 0;
  const wrapped = {
    transaction: (work) => db.transaction((c) => work({
      query: async (sql, p) => {
        const r = await c.query(sql, p);
        if (String(sql).includes("orbit_blocks"))
          maxBlockRows = Math.max(maxBlockRows, r.rows.length);
        return r;
      },
    })),
  };
  const presence = presenceService(wrapped, resolve);
  const availability = availabilityService(wrapped, resolve);
  const del = delivery(wrapped, resolve);
  await presence.setPresence("B", { visible: true });
  await availability.set("B", { status: "available", ttlMinutes: 30 });
  const msg = await del.send("B",
    { room, rev: 1, clientId: uuid(), envelope: "aGVsbG8" });
  await del.heart("B", { room, rev: 1, clientId: uuid(),
    target: msg.event.id, active: true });

  maxBlockRows = 0;
  const state = await presence.roomState("A", { room });
  assert.ok(!state.online.includes(B), "blocked member still hidden");
  assert.ok(maxBlockRows <= 4,
    `presence loaded ${maxBlockRows} block rows (pre-fix 601)`);

  maxBlockRows = 0;
  const friends = await availability.friends("A");
  assert.ok(!friends.some((f) => f.id === B), "blocked friend still hidden");
  assert.ok(maxBlockRows <= 4,
    `availability loaded ${maxBlockRows} block rows (pre-fix 601)`);

  maxBlockRows = 0;
  const page = await del.sync("A", { room, after: 0, limit: 50 });
  assert.equal(page.events.at(-1).kind, "hidden",
    "blocked sender heart still hidden");
  assert.ok(maxBlockRows <= 4,
    `sync loaded ${maxBlockRows} block rows (pre-fix 601)`);

  maxBlockRows = 0;
  const hist = await del.history("A", { room, limit: 50 });
  assert.equal(hist.events[0].kind, "hidden");
  assert.ok(maxBlockRows <= 4,
    `history loaded ${maxBlockRows} block rows (pre-fix 601)`);
});

test("AN4 postgres() refuses empty/non-URL connection strings (ambient PG fallback)", async () => {
  for (const bad of ["", undefined, null, {}, [], 42,
      "http://127.0.0.1/adda", "host=127.0.0.1 dbname=adda"]) {
    assert.throws(() => postgres(bad), /connection/i, String(bad));
  }
  // A reviewed URL still constructs (no connect until query).
  const db = postgres("postgres://u:p@127.0.0.1:54329/adda_staging");
  await db.close();
});

test("AN5 syncAll long-poll cannot be pinned by a future start + backward step", async () => {
  const room = uuid();
  // Start stamped 60 s ahead (a stepped clock; a year-out start
  // would loop ~15M stub sleeps pre-fix, same defect).
  let now = Date.now() + 60_000;
  let sleeps = 0;
  const database = {
    transaction: async (work) => work({}),
  };
  const resolve = async () => ({ accountId: uuid(), deviceId: uuid() });
  const deliveryApi = { sync: async () => ({ events: [] }) };
  const box = inbox(database, resolve, deliveryApi,
    async (ms) => { sleeps++; now += ms; }, () => now);
  const poll = box.syncAll("tok",
    { cursors: { [room]: 0 }, limit: 10, waitMs: 5000 });
  // Clock corrected immediately after start.
  now = Date.now();
  await assert.rejects(poll, (e) => e.code === "unavailable");
  // Pre-fix: remaining = deadline-now was ~1 year, so it slept
  // (and re-synced) in 2 s steps toward a year-out deadline.
  assert.ok(sleeps <= 1, `sleeps=${sleeps}`);
  // A sane long-poll still waits and returns.
  let t0 = 1_000_000;
  const box2 = inbox(database, resolve, deliveryApi,
    async (ms) => { t0 += ms; }, () => t0);
  const done = await box2.syncAll("tok",
    { cursors: { [room]: 0 }, limit: 10, waitMs: 5000 });
  assert.equal(done.waitedMs, 5000);
});

test("AN6 identity lab rate/flow stamps from a stepped clock do not pin or immortalize", async (t) => {
  const realNow = Date.now;
  const base = realNow();
  let finishes = 0;
  const auth = {
    begin: async (redirect) => ({ url: redirect, proof: { s: 1 } }),
    finish: async () => {
      finishes++;
      return { issuer: "test", subject: "u1", alias: "U" };
    },
  };
  const { server, origin } = await listenLab({ fixture: true }, auth, {});
  t.after(() => new Promise((r) => server.close(r)));
  try {
    // Flow minted while the clock is stepped forward...
    Date.now = () => base + 10 * YEAR;
    const login = await fetch(origin + "/login", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(login.status, 200);
    await login.text();
    const cookie = (login.headers.getSetCookie?.() ?? [])
      .map((c) => c.split(";")[0]).join("; ");
    assert.ok(cookie.includes("flow="), cookie);
    // ...must not still be redeemable after correction (pre-fix:
    // until was +10y, finish ran and a session flow was minted).
    Date.now = () => base;
    const cb = await fetch(origin + "/callback", {
      headers: { cookie }, redirect: "manual",
    });
    await cb.text();
    assert.equal(cb.headers.get("location"), "/?failed");
    assert.equal(finishes, 0);

    // Rate bucket minted while stepped forward must not stay
    // exhausted after correction (pre-fix: until +10y never
    // pruned, ip bucket pinned at the cap).
    Date.now = () => base + 10 * YEAR;
    for (let i = 0; i < 450; i++) {
      const r = await fetch(origin + "/");
      await r.text();
      assert.equal(r.status, 200);
    }
    Date.now = () => base;
    const after = await fetch(origin + "/");
    await after.text();
    assert.equal(after.status, 200);
  } finally { Date.now = realNow; }
});
