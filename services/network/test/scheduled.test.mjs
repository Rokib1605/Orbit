// B06 scheduled queue: schedule/reschedule/cancel, dedupe, stale
// membership failure, offline deadline + restart recovery.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

const env = (text) => Buffer.from(text).toString("base64url");

async function setup(t) {
  const db = await testDatabase(t);
  const people = [0, 1, 2].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const group = uuid();
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [group, people[0].accountId]);
    for (const p of people) {
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [group, p.accountId]);
    }
  });
  let now = Date.now();
  const s = sessions(db, () => now);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const tokens = await Promise.all(people.map(issue));
  return { db, people, group, s, tokens, now: () => now, advance: (ms) => { now += ms; } };
}

test("schedule, dedupe, reschedule, cancel, dispatch once", async (t) => {
  const { group, s, tokens, now, advance } = await setup(t);
  const [a, b] = tokens;
  const clientId = uuid();
  const job = await s.scheduled.schedule(a, {
    room: group, clientId, envelope: env("পরে পাঠাবো"),
    sendAt: new Date(now() + 60_000).toISOString(),
  });
  assert.equal(job.status, "pending");
  const dup = await s.scheduled.schedule(a, {
    room: group, clientId, envelope: env("পরে পাঠাবো"),
    sendAt: new Date(now() + 60_000).toISOString(),
  });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.id, job.id);

  const moved = await s.scheduled.reschedule(a, {
    id: job.id, sendAt: new Date(now() + 120_000).toISOString(),
  });
  assert.equal(moved.status, "pending");

  // Not due yet.
  assert.deepEqual(await s.scheduled.dispatchDue(() => a, now() + 61_000), []);

  // Due after offline period; dispatch sends exactly once.
  advance(121_000);
  const results = await s.scheduled.dispatchDue(() => a);
  assert.deepEqual(results.map((r) => r.status), ["sent"]);
  // Restart recovery: re-running dispatch does not resend.
  assert.deepEqual(await s.scheduled.dispatchDue(() => a), []);
  const page = await s.delivery.sync(b, { room: group, after: 0 });
  assert.equal(page.events.length, 1);

  // Cancel is idempotent and prevents dispatch.
  const job2 = await s.scheduled.schedule(a, {
    room: group, clientId: uuid(), envelope: env("cancel me"),
    sendAt: new Date(now() + 60_000).toISOString(),
  });
  assert.equal((await s.scheduled.cancel(a, { id: job2.id })).status, "cancelled");
  assert.equal((await s.scheduled.cancel(a, { id: job2.id })).status, "cancelled");
  advance(61_000);
  assert.deepEqual(await s.scheduled.dispatchDue(() => a), []);
});

test("stale membership revision fails instead of sending", async (t) => {
  const { db, people, group, s, tokens, now, advance } = await setup(t);
  const [a] = tokens;
  const job = await s.scheduled.schedule(a, {
    room: group, clientId: uuid(), envelope: env("stale"),
    sendAt: new Date(now() + 60_000).toISOString(),
  });
  // Roster changes before deadline (owner removes member 2).
  await s.delivery.remove(a, { room: group, rev: 1, member: people[2].accountId });
  advance(61_000);
  const results = await s.scheduled.dispatchDue(() => a);
  assert.equal(results[0].status, "failed");
  assert.ok(["roster_changed", "unavailable"].includes(results[0].failure));
  const listed = await s.scheduled.list(a);
  assert.equal(listed[0].status, "failed");
});

test("conflicting clientId retries rejected", async (t) => {
  const { group, s, tokens, now } = await setup(t);
  const [a] = tokens;
  const clientId = uuid();
  const at = new Date(now() + 60_000).toISOString();
  await s.scheduled.schedule(a, { room: group, clientId, envelope: env("x"), sendAt: at });
  await assert.rejects(s.scheduled.schedule(a,
    { room: group, clientId, envelope: env("y"), sendAt: at }),
    (e) => e.code === "id_conflict");
  await assert.rejects(s.scheduled.schedule(a,
    { room: group, clientId, envelope: env("x"),
      sendAt: new Date(now() + 61_000).toISOString() }),
    (e) => e.code === "id_conflict");
  await assert.rejects(s.scheduled.schedule(a,
    { room: group, clientId, envelope: env("x"), reply: uuid(), sendAt: at }),
    (e) => e.code === "id_conflict");
});

test("two workers deliver once; cancel race is consistent; restart recovers", async (t) => {
  const { db, group, s, tokens, now, advance } = await setup(t);
  const [a, b] = tokens;
  await s.scheduled.schedule(a, { room: group, clientId: uuid(),
    envelope: env("race"), sendAt: new Date(now() + 1000).toISOString() });
  advance(2000);
  const [r1, r2] = await Promise.all([
    s.scheduled.dispatchDue(() => a), s.scheduled.dispatchDue(() => a)]);
  assert.equal([...r1, ...r2].filter((r) => r.status === "sent").length, 1);
  assert.equal((await s.delivery.sync(b, { room: group, after: 0 })).events.length, 1);

  // Cancel vs dispatch: exactly one outcome, status matches delivery.
  const job = await s.scheduled.schedule(a, { room: group, clientId: uuid(),
    envelope: env("cancel-race"), sendAt: new Date(now() + 1000).toISOString() });
  advance(2000);
  const [cancelled] = await Promise.all([
    s.scheduled.cancel(a, { id: job.id }), s.scheduled.dispatchDue(() => a)]);
  const listed = (await s.scheduled.list(a)).find((j) => j.id === job.id);
  const events = (await s.delivery.sync(b, { room: group, after: 0 })).events.length;
  if (cancelled.status === "cancelled") {
    assert.equal(listed.status, "cancelled");
    assert.equal(events, 1);
  } else {
    assert.equal(listed.status, "sent");
    assert.equal(events, 2);
  }

  // Restart: fresh sessions instance over same DB dispatches pending.
  const job3 = await s.scheduled.schedule(a, { room: group, clientId: uuid(),
    envelope: env("restart"), sendAt: new Date(now() + 1000).toISOString() });
  advance(2000);
  const s2 = sessions(db, () => now());
  const res = await s2.scheduled.dispatchDue(() => a);
  assert.ok(res.some((r) => r.id === job3.id && r.status === "sent"));
});

test("revoked device and other-device session never send", async (t) => {
  const { db, people, group, s, tokens, now, advance } = await setup(t);
  const [a, b] = tokens;
  const job = await s.scheduled.schedule(a, { room: group, clientId: uuid(),
    envelope: env("mine"), sendAt: new Date(now() + 1000).toISOString() });
  advance(2000);
  // Another member's session cannot dispatch it.
  let res = await s.scheduled.dispatchDue(() => b);
  assert.deepEqual(res, [{ id: job.id, status: "failed", failure: "unavailable" }]);
  assert.equal((await s.delivery.sync(b, { room: group, after: 0 })).events.length, 0);

  const job2 = await s.scheduled.schedule(a, { room: group, clientId: uuid(),
    envelope: env("revoked"), sendAt: new Date(now() + 1000).toISOString() });
  await db.transaction(async (c) => { // A3: not last device
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [uuid(), people[0].accountId]);
  });
  await s.revokeDevice(a, people[0].deviceId);
  advance(2000);
  res = await s.scheduled.dispatchDue(() => a);
  assert.ok(res.some((r) => r.id === job2.id && r.status === "failed"));
  assert.equal((await s.delivery.sync(b, { room: group, after: 0 })).events.length, 0);
});

test("interruption before commit rolls back both delivery and status", async t => {
  const { db, group, s, tokens: [a,b], now, advance } = await setup(t);
  const job = await s.scheduled.schedule(a, { room: group, clientId: uuid(),
    envelope: env("atomic"), sendAt: new Date(now() + 1000).toISOString() });
  const interrupted = sessions({
    transaction: work => db.transaction(async c => {
      const result = await work(c);
      if (result?.status === "sent") throw Error("interrupted");
      return result;
    }),
  }, now);
  assert.deepEqual(await s.scheduled.dispatchDue(() => a, now() + 2000), []);
  advance(2000);
  assert.equal((await interrupted.scheduled.dispatchDue(() => a))[0].failure, "internal_error");
  assert.equal((await s.scheduled.list(a))[0].status, "pending");
  assert.equal((await s.delivery.sync(b, { room: group, after: 0 })).events.length, 0);
  await db.transaction(c => c.query("UPDATE orbit_scheduled SET status='sending' WHERE id=$1",[job.id]));
  assert.equal((await s.scheduled.dispatchDue(() => a))[0].status, "sent");
  await db.transaction(c => c.query("UPDATE orbit_scheduled SET failure='inflight' WHERE id=$1",[job.id]));
  assert.equal((await s.scheduled.dispatchDue(() => a))[0].duplicate, true);
  assert.equal((await s.delivery.sync(b, { room: group, after: 0 })).events.length, 1);
});
