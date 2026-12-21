// B03/B04 session-bound call signalling.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

test("invite/accept/hangup, busy, block, timeout, video consent", async (t) => {
  const db = await testDatabase(t);
  const people = [0, 1, 2].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const [a, b, c] = people;
  await db.transaction(async (conn) => {
    for (const p of people) {
      await conn.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await conn.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    const pair = (x, y) => x.accountId < y.accountId ? [x, y] : [y, x];
    for (const [x, y] of [pair(a, b), pair(a, c)]) {
      await conn.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
        [x.accountId, y.accountId]);
    }
  });
  let now = Date.now();
  const s = sessions(db, () => now);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const [ta, tb, tc] = await Promise.all(people.map(issue));

  const call = await s.calls.invite(ta, { callee: b.accountId });
  assert.equal(call.state, "ringing");
  assert.equal((await s.calls.incoming(tb)).call.id, call.id);
  assert.equal((await s.calls.incoming(tc)).call, null);
  assert.equal((await s.calls.incoming(ta)).call, null);
  await assert.rejects(s.calls.cancel(tb, { id: call.id }), {code: "unavailable"});
  await assert.rejects(s.calls.decline(ta, { id: call.id }), {code: "unavailable"});
  // Busy: A cannot start another; C cannot call busy A.
  await assert.rejects(s.calls.invite(ta, { callee: c.accountId }),
    (e) => e.code === "unavailable");
  await assert.rejects(s.calls.invite(tc, { callee: a.accountId }),
    (e) => e.code === "unavailable");
  // Caller cannot accept own call; callee can. Hangup idempotent.
  await assert.rejects(s.calls.accept(ta, { id: call.id }));
  assert.equal((await s.calls.accept(tb, { id: call.id })).state, "accepted");
  assert.equal((await s.calls.hangup(ta, { id: call.id })).state, "ended");
  assert.equal((await s.calls.hangup(tb, { id: call.id })).state, "ended");

  // Decline beats late accept.
  const call2 = await s.calls.invite(ta, { callee: b.accountId });
  await s.calls.decline(tb, { id: call2.id });
  await assert.rejects(s.calls.accept(tb, { id: call2.id }));

  // Ring timeout.
  const call3 = await s.calls.invite(ta, { callee: b.accountId });
  now += 46000;
  const replacement = await s.calls.invite(ta, { callee: b.accountId });
  assert.equal((await s.calls.incoming(tb)).call.id, replacement.id);
  await s.calls.cancel(ta, { id: replacement.id });
  const timed = await s.calls.state(tb, { id: call3.id });
  assert.equal(timed.state, "ended");
  assert.equal(timed.endReason, "timeout");

  // Video needs explicit camera consent.
  const call4 = await s.calls.invite(ta, { callee: b.accountId, video: true });
  await assert.rejects(s.calls.accept(tb, { id: call4.id }));
  assert.equal((await s.calls.accept(tb,
    { id: call4.id, cameraConsent: true })).state, "accepted");
  await s.calls.hangup(tb, { id: call4.id });

  const ringing = await s.calls.invite(ta, { callee: b.accountId });
  // Blocked friend cannot call.
  await db.transaction(async (conn) => {
    await conn.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
      [b.accountId, a.accountId]);
  });
  assert.equal((await s.calls.incoming(tb)).call, null);
  await assert.rejects(s.calls.accept(tb, { id: ringing.id }), { code: "unavailable" });
  await assert.rejects(s.calls.invite(ta, { callee: b.accountId }),
    (e) => e.code === "unavailable");
});
