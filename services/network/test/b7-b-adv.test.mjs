// B7-B adversarial next: AC1-AC6 (see REPORT.md). Embedded
// PGlite only; flags off, synthetic. No push/device/production
// claim.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { databaseCleanup } from "../cleanup.mjs";
import { mlsService } from "../mls.mjs";
import { notificationDispatcher } from "../notifications.mjs";
import { discoveryGuard } from "../../identity/discovery-guard.mjs";
import { memoryObjectStore } from "../transfer.mjs";
import { redactForLog, scrubString } from "../log-redaction.mjs";

async function fixture(t) {
  const db = await testDatabase(t);
  const A = uuid(), dA = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [A, A]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [dA, A]);
  });
  return { db, A, dA };
}

test("AC1 cleanup refuses a JS clock ahead of the database clock",
  async (t) => {
    const { db, A } = await fixture(t);
    await db.transaction(async (c) => {
      await c.query(
        "INSERT INTO orbit_invites(hash,issuer,expires_at) VALUES('live',$1,$2)",
        [A, new Date(Date.now() + 600_000)]);
      await c.query(
        "INSERT INTO orbit_invites(hash,issuer,expires_at) VALUES('dead',$1,$2)",
        [A, new Date(Date.now() - 600_000)]);
    });
    // Pre-fix: the +10y tick deleted the live invite (and would
    // reap live grants/key packages/welcomes the same way).
    await assert.rejects(
      databaseCleanup(db, () => Date.now() + 10 * 365 * 86400_000).runOnce(),
      /invalid clock/);
    const left = await db.transaction(async (c) =>
      (await c.query("SELECT hash FROM orbit_invites ORDER BY hash")).rows
        .map((r) => r.hash));
    assert.deepEqual(left, ["dead", "live"]); // nothing was reaped
    // A sane clock still reaps the expired invite only.
    const counts = await databaseCleanup(db).runOnce();
    assert.equal(counts.invites, 1);
    const after = await db.transaction(async (c) =>
      (await c.query("SELECT hash FROM orbit_invites")).rows.map((r) => r.hash));
    assert.deepEqual(after, ["live"]);
  });

test("AC2 claimWelcomes is bounded and unclaimed welcomes progress",
  async (t) => {
    const { db, A, dA } = await fixture(t);
    const ids = [];
    await db.transaction(async (c) => {
      for (let i = 0; i < 60; i++) {
        const room = uuid(), id = uuid();
        ids.push(id);
        await c.query(
          "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
          [room, A]);
        await c.query(
          "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
          [room, A]);
        await c.query(
          "INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash) VALUES($1,1,'h')",
          [room]);
        await c.query(
          `INSERT INTO orbit_mls_members(room_id,account_id,device_id,added_epoch)
           VALUES($1,$2,$3,1)`, [room, A, dA]);
        await c.query(
          `INSERT INTO orbit_mls_welcomes(id,room_id,device_id,epoch,welcome,expires_at)
           VALUES($1,$2,$3,1,'blob',$4)`,
          [id, room, dA, new Date(Date.now() + 86400_000)]);
      }
    });
    const mls = mlsService(db, async () => ({ accountId: A, deviceId: dA }));
    // Pre-fix: all 60 returned in one response.
    const first = await mls.claimWelcomes("x");
    assert.equal(first.length, 50);
    const second = await mls.claimWelcomes("x");
    assert.equal(second.length, 50); // 10 unclaimed + 40 grace redeliveries
    const union = new Set([...first, ...second].map((w) => w.id));
    assert.equal(union.size, 60); // every welcome reached the device
    assert.deepEqual([...union].sort(), [...ids].sort());
  });

test("AC3 malformed/duplicate/oversized notification targets are safe",
  async () => {
    const sentTo = [];
    const many = Array.from({ length: 40 }, (_, i) => ({
      deviceId: "dev" + i, provider: "fcm" }));
    const d = notificationDispatcher({
      pushTokens: { targets: async (account) => account === "many"
        ? many
        : [{ deviceId: "d1", provider: "fcm" }, null,
           { deviceId: "d2", provider: "fcm" },
           { deviceId: "d1", provider: "fcm" },
           { deviceId: "", provider: "fcm" },
           { deviceId: "d3", provider: "carrier-pigeon" }] },
      provider: { send: async (m) => {
        sentTo.push(m.deviceId); return { ok: true }; } },
    });
    // Pre-fix: TypeError mid-fan-out, d2 never sent, dedup burned.
    assert.deepEqual(await d.dispatch("acct", "k1", "message"),
      { sent: 2, expired: 0, targets: 2 });
    assert.deepEqual(sentTo, ["d1", "d2"]);
    // Cap: 40 valid targets fan out to at most 30.
    const capped = await d.dispatch("many", "k2", "message");
    assert.equal(capped.targets, 30);
    assert.equal(capped.sent, 30);
    // accountId is bounded like dedupKey.
    await assert.rejects(d.dispatch("x".repeat(129), "k3", "message"),
      (e) => e.code === "invalid_request");
  });

test("AC4 discovery breaker recovers after a broken/stepped clock",
  async () => {
    for (const brokenNow of [NaN, Date.now() + 10 * 365 * 86400_000]) {
      let now = brokenNow, calls = 0;
      const g = discoveryGuard({
        discover: async () => {
          calls++;
          if (calls === 1) throw new Error("down");
          return { ok: calls };
        },
        failureThreshold: 1, cooldownMs: 1000, maxCooldownMs: 1000,
        now: () => now, schedule: () => 0, cancel: () => {},
      });
      await assert.rejects(g.discover(),
        (e) => e.code === "discovery_unavailable");
      // Clock recovers. Pre-fix: openUntil was Infinity / +10y
      // and the breaker refused forever without re-probing.
      now = Date.now();
      await assert.rejects(g.discover(),
        (e) => e.code === "discovery_unavailable" &&
          e.retryAfterMs <= 1000);
      assert.equal(calls, 1); // restarted cooldown still honoured
      now += 1001;
      assert.deepEqual(await g.discover(), { ok: 2 });
      assert.equal(calls, 2);
    }
  });

test("AC5 future-dated transfer object does not hold quota forever",
  async () => {
    let now = Date.now() + 10 * 365 * 86400_000;
    const store = memoryObjectStore({ clock: () => now, maxObjectsPerOwner: 1 });
    const o = store.forOwner("owner1");
    const begun = o.begin({ sizeBytes: 10, ttlMs: 60_000 });
    now = Date.now(); // clock corrected
    // Pre-fix: status resolved, sweep removed 0, second begin
    // rate_limited for years.
    assert.throws(() => o.status(begun.id), (e) => e.code === "unavailable");
    assert.equal(store.sweep(), 1);
    const again = o.begin({ sizeBytes: 10 });
    assert.equal(again.chunks, 1);
    // A normal object at the corrected clock still completes.
    const body = Buffer.alloc(10, 7);
    o.putChunk(again.id, 0, body);
    const { createHash } = await import("node:crypto");
    const digest = createHash("sha256").update(body).digest("base64url");
    assert.equal(o.complete(again.id, digest).sizeBytes, 10);
    assert.equal(o.range(again.id, 0, 9).length, 10);
  });

test("AC6 credential/content log fields are redacted by key", () => {
  // Pre-fix: every short value below was emitted verbatim.
  assert.deepEqual(redactForLog({
    grant: "abc123", envelope: "hello-secret", apiKey: "short-key",
    credential: "cred-1", welcome: "wel-1", otp: "123456",
    payload: "p", commit: "c", blobRef: "b", count: 3, op: "send",
  }), {
    grant: "[redacted]", envelope: "[redacted]", apiKey: "[redacted]",
    credential: "[redacted]", welcome: "[redacted]", otp: "[redacted]",
    payload: "[redacted]", commit: "[redacted]", blobRef: "[redacted]",
    count: 3, op: "send",
  });
  assert.equal(scrubString("grant=abc123 envelope: hello otp=123456"),
    "grant=[redacted] envelope: [redacted] otp=[redacted]");
});

test("AC1 composition: workers tick defers cleanup on clock-ahead, " +
  "other cleanup errors still fail", async () => {
  const { workers } = await import("../workers.mjs");
  const base = {
    database: { transaction: async (fn) =>
      fn({ query: async () => ({ rows: [] }) }) },
    scheduled: { dispatchDue: async () => [] },
    reminders: { claimDue: async () => [] },
  };
  const deferred = await workers({ ...base, cleanup: {
    runOnce: async () => {
      throw new Error("invalid clock: ahead of database clock");
    } } }).runOnce({});
  assert.deepEqual(deferred.cleaned.skipped,
    ["cleanup:clock-ahead-of-database"]);
  await assert.rejects(workers({ ...base, cleanup: {
    runOnce: async () => { throw new Error("cleanup boom"); } } })
    .runOnce({}), (e) => e.message === "cleanup boom" &&
      e.workerFailed?.includes("cleanup"));
});
