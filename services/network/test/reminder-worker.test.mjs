// A08 durable reminder claim/dedup.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { reminderWorker, reminderStillValid } from "../reminders.mjs";

test("enqueue dedupes, two workers claim once, settle once", async (t) => {
  const db = await testDatabase(t);
  const accountId = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [accountId, accountId]);
  });
  const now = Date.now();
  const plan = {
    id: "plan-1", revision: 1, startsAt: now + 35 * 60000,
    confirmed: true, cancelled: false,
  };
  const attendees = [{ accountId, going: true, muted: false }];
  const worker = reminderWorker(db, () => now);
  assert.deepEqual(await worker.enqueue(plan, attendees), { planned: 2, inserted: 2 });
  assert.deepEqual(await worker.enqueue(plan, attendees), { planned: 2, inserted: 0 });

  const dueAt = now + 6 * 60000; // 30m reminder due, 10m not yet
  const [w1, w2] = await Promise.all([worker.claimDue(dueAt), worker.claimDue(dueAt)]);
  assert.equal(w1.length + w2.length, 1);
  const job = [...w1, ...w2][0];
  assert.equal(job.offsetMinutes, 30);
  assert.equal(reminderStillValid(job, plan, attendees[0], dueAt), true);
  assert.deepEqual(await worker.claimDue(dueAt + 59_999), []);
  const [reclaimed] = await reminderWorker(db).claimDue(dueAt + 60_000);
  assert.equal(reclaimed.jobId, job.jobId);
  assert.equal(await worker.markSkipped(job), false);
  assert.equal(await worker.markSent(reclaimed), true);
  assert.equal(await worker.markSent(reclaimed), false);
  assert.deepEqual(await worker.claimDue(dueAt), []);
});
