// CP3 worker lifecycle: scheduled + reminders in one tick.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

const env = (text) => Buffer.from(text).toString("base64url");

test("runOnce dispatches scheduled, sends valid reminder, skips invalid", async (t) => {
  const db = await testDatabase(t);
  const people = Array.from({ length: 2 }, () => ({ accountId: uuid(), deviceId: uuid() }));
  const [a, b] = people;
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    const [x, y] = a.accountId < b.accountId ? [a, b] : [b, a];
    await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)", [x.accountId, y.accountId]);
  });
  let now = Date.now();
  const s = sessions(db, () => now);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const [ta, tb] = await Promise.all([issue(a), issue(b)]);
  const room = (await s.relationships.create(ta, { room: uuid(), members: [b.accountId] })).room;

  await s.scheduled.schedule(ta, {
    room, clientId: uuid(), envelope: env("later"),
    sendAt: new Date(now + 1000).toISOString(),
  });
  const plan = { id: "plan-9", revision: 1, startsAt: now + 35 * 60000, confirmed: true, cancelled: false };
  await s.reminders.enqueue(plan, [{ accountId: a.accountId, going: true, muted: false }]);
  now += 6 * 60000; // scheduled due + 30m reminder due; reissue tokens
  const ta2 = await issue(a);
  const notified = [];
  await assert.rejects(s.workers.runOnce({notify:async()=>{throw new Error("must not dispatch");}}),/requires current plan/);
  const result = await s.workers.runOnce({
    credentialsFor: () => ta2,
    validateReminder: () => true,
    notify: async (job) => { notified.push(job.jobId); },
  });
  assert.equal(result.scheduled[0].status, "sent");
  assert.equal(result.remindersSent, 1);
  assert.equal(notified.length, 1);
  const page = await s.delivery.sync(tb, { room, after: 0 });
  assert.equal(page.events.length, 1);

  // Retry-exhausted jobs fail permanently without dispatch.
  await db.transaction(async (c) => {
    await c.query(
      `INSERT INTO orbit_scheduled(id,account_id,device_id,room_id,revision,
         client_id,envelope,send_at,attempts)
       VALUES($1,$2,$3,$4,1,$5,$6,clock_timestamp(),5)`,
      [uuid(), a.accountId, a.deviceId, room, uuid(), env("exhausted")]);
  });
  const swept = await s.workers.runOnce({});
  assert.equal(swept.exhausted, 1);
  const retry=await s.scheduled.schedule(ta2,{room,clientId:uuid(),envelope:env("retry"),sendAt:new Date(now+1000).toISOString()});
  now+=2000;
  for(let count=1;count<=5;count++){
    // B3-B: internal-error retries back off (30 s doubling via
    // next_attempt_at); advance past the deferral each tick.
    now+=16*60000;
    await s.workers.runOnce({credentialsFor:()=>{throw new Error("temporary provider failure");}});
    const row=(await s.scheduled.list(await issue(a))).find(r=>r.id===retry.id);
    assert.equal(row.attempts,count);
    assert.equal(row.status,count===5?"failed":"pending");
  }
  assert.equal((await s.workers.runOnce({credentialsFor:async()=>issue(a)})).scheduled.length,0);
  assert.equal((await s.delivery.sync(await issue(b),{room,after:0})).events.length,1);
});
