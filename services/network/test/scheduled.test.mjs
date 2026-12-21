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
  const { people, group, s, tokens, now, advance } = await setup(t);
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
