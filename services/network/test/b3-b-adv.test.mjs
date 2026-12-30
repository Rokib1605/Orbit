// B3-B adversarial next: Y1-Y6 (see REPORT.md). Embedded
// PGlite/stub only; flags off, synthetic. No push/device/
// production claim. Y1 uses concurrent stub transactions
// (real pg pool shape; PGlite serializes and masks the race).
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { callService } from "../calls.mjs";
import { presence, presenceService } from "../presence.mjs";
import { inbox } from "../inbox.mjs";
import { workers } from "../workers.mjs";

test("Y1 concurrent accepts/hangup cannot double-accept or resurrect", async () => {
  const a = uuid(), b = uuid(), da = uuid(), db1 = uuid(), db2 = uuid();
  const principals = { A: { accountId: a, deviceId: da },
    B1: { accountId: b, deviceId: db1 }, B2: { accountId: b, deviceId: db2 } };
  const client = { query: async () => ({ rows: [{ ok: 1 }] }) };
  const calls = callService({ transaction: async (w) => w(client) },
    async (_db, access) => principals[access]);
  const call = await calls.invite("A", { callee: b });
  const acc = await Promise.allSettled([
    calls.accept("B1", { id: call.id }), calls.accept("B2", { id: call.id })]);
  assert.equal(acc.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(acc.filter((x) => x.status === "rejected").length, 1);
  // Only the winning callee device may signal.
  const sig = await Promise.allSettled(["B1", "B2"].map((n) =>
    calls.signal(n, { id: call.id, kind: "ice", payload: "abc" })));
  assert.equal(sig.filter((x) => x.status === "fulfilled").length, 1);
  await calls.hangup("A", { id: call.id });
  const call2 = await calls.invite("A", { callee: b });
  const race = await Promise.allSettled([
    calls.hangup("A", { id: call2.id }), calls.accept("B1", { id: call2.id })]);
  assert.equal(race[0].status, "fulfilled");
  assert.equal(race[1].status, "rejected");
  assert.equal((await calls.state("A", { id: call2.id })).state, "ended");
});

test("Y6 busy invites do not burn the invite rate allowance", async () => {
  const a = uuid(), b = uuid(), c = uuid(), da = uuid();
  const principals = { A: { accountId: a, deviceId: da } };
  const client = { query: async () => ({ rows: [{ ok: 1 }] }) };
  const calls = callService({ transaction: async (w) => w(client) },
    async (_db, access) => principals[access]);
  const call = await calls.invite("A", { callee: b });
  for (let i = 0; i < 10; i++)
    await assert.rejects(calls.invite("A", { callee: c }),
      (e) => e.code === "unavailable"); // busy, never rate_limited
  await calls.hangup("A", { id: call.id });
  assert.equal((await calls.invite("A", { callee: c })).state, "ringing");
});

test("Y3 presence future/NaN stamps fail closed (pure + service)", async (t) => {
  const pure = presence();
  const now = Date.now();
  pure.setVisible("x", true, now + 10 * 365 * 86400_000);
  assert.equal(pure.isOnline("x", now), false);
  pure.setVisible("y", true, NaN);
  assert.equal(pure.isOnline("y", now), false);
  pure.setTyping("r", "x", now + 10 * 365 * 86400_000);
  assert.deepEqual(pure.typingIn("r", now), []);

  const db = await testDatabase(t);
  const a = uuid(), b = uuid(), da = uuid(), dbd = uuid(), room = uuid();
  await db.transaction(async (q) => {
    for (const [id, dev] of [[a, da], [b, dbd]]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [id, id]);
      await q.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [dev, id]);
    }
    await q.query("INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,1)", [room, a]);
    for (const id of [a, b])
      await q.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, id]);
  });
  let pnow = now + 10 * 365 * 86400_000;
  const ps = presenceService(db, async () => ({ accountId: b, deviceId: dbd }),
    () => pnow);
  await ps.setPresence("x", { visible: true });
  await ps.setTyping("x", { room });
  pnow = now; // clock corrected: stamps must not survive
  assert.deepEqual(await ps.roomState("x", { room }), { typing: [], online: [] });
  pnow = NaN;
  await assert.rejects(ps.setPresence("x", { visible: true }),
    (e) => e.code === "unavailable");
  await assert.rejects(ps.setTyping("x", { room }),
    (e) => e.code === "unavailable");
  // Normal presence still works.
  pnow = now;
  await ps.setPresence("x", { visible: true });
  assert.deepEqual((await ps.roomState("x", { room })).online, [b]);
});

test("Y4 inbox syncAll non-finite clock fails closed, no busy loop", async () => {
  const room = uuid();
  let sleeps = 0;
  const ib = inbox({ transaction: async (w) => w({}) },
    async () => ({ accountId: uuid(), deviceId: uuid() }),
    { sync: async () => ({ events: [] }) },
    async () => { sleeps++; }, () => NaN);
  await assert.rejects(ib.syncAll("x", { cursors: { [room]: 0 }, waitMs: 1000 }),
    (e) => e.code === "unavailable");
  assert.equal(sleeps, 0);
});

async function fixture(t) {
  const db = await testDatabase(t);
  const a = uuid(), b = uuid(), da = uuid(), dbd = uuid(), room = uuid();
  await db.transaction(async (q) => {
    for (const [id, dev] of [[a, da], [b, dbd]]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [id, id]);
      await q.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [dev, id]);
    }
    const [x, y] = a < b ? [a, b] : [b, a];
    await q.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)", [x, y]);
    await q.query("INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,1)", [room, a]);
    for (const id of [a, b])
      await q.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, id]);
  });
  let now = Date.now();
  const s = sessions(db, () => now, {});
  const A = (await s.issue({ issuer: "test", subject: a, deviceId: da })).access;
  return { db, s, a, b, da, room, A, now: () => now,
    advance: (ms) => { now += ms; } };
}

test("Y2 MLS-suspended scheduled job defers, never burns attempts", async (t) => {
  const f = await fixture(t);
  const job = await f.s.scheduled.schedule(f.A, { room: f.room,
    clientId: uuid(), envelope: "aGVsbG8",
    sendAt: new Date(f.now() + 60000).toISOString() });
  await f.db.transaction(async (q) => {
    await q.query("UPDATE orbit_scheduled SET send_at=$1 WHERE id=$2",
      [new Date(f.now() - 1000), job.id]);
    await q.query(`INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash,suspended)
      VALUES($1,0,'x',true)`, [f.room]);
  });
  for (let i = 0; i < 6; i++) {
    const r = await f.s.scheduled.dispatchDue(null, f.now());
    if (i === 0) assert.equal(r[0].failure, "mls_suspended");
    else assert.deepEqual(r, []); // deferred, not head-of-line
    f.advance(5000); // worker tick
  }
  const row = (await f.db.transaction((q) => q.query(
    `SELECT status,attempts,envelope IS NOT NULL AS env
     FROM orbit_scheduled WHERE id=$1`, [job.id]))).rows[0];
  assert.deepEqual(row, { status: "pending", attempts: 0, env: true });
  // Rekey clears suspension; after the deferral the job sends.
  await f.db.transaction((q) => q.query(
    "UPDATE orbit_mls_groups SET suspended=false WHERE room_id=$1", [f.room]));
  f.advance(61000);
  const sent = await f.s.scheduled.dispatchDue(null, f.now());
  assert.equal(sent[0].status, "sent");
  // NaN clock refuses without touching jobs.
  await assert.rejects(f.s.scheduled.dispatchDue(null, NaN),
    /invalid clock/);
});

test("Y2b worker exhausted sweep drops envelope like other settles", async (t) => {
  const f = await fixture(t);
  const job = await f.s.scheduled.schedule(f.A, { room: f.room,
    clientId: uuid(), envelope: "aGVsbG8",
    sendAt: new Date(f.now() + 60000).toISOString() });
  await f.db.transaction((q) => q.query(
    "UPDATE orbit_scheduled SET attempts=5 WHERE id=$1", [job.id]));
  const w = workers({ database: f.db, scheduled: f.s.scheduled,
    reminders: {}, clock: f.now });
  assert.equal(await w.sweepExhausted(), 1);
  const row = (await f.db.transaction((q) => q.query(
    `SELECT status,envelope,settled_at IS NOT NULL AS settled
     FROM orbit_scheduled WHERE id=$1`, [job.id]))).rows[0];
  assert.deepEqual(row, { status: "failed", envelope: null, settled: true });
});

test("Y5 saved messages capped at 1000, re-save idempotent at cap", async (t) => {
  const f = await fixture(t);
  let firstEv, extraEv;
  await f.db.transaction(async (q) => {
    for (let i = 0; i < 1001; i++) {
      const ev = uuid();
      if (i === 0) firstEv = ev;
      if (i === 1000) extraEv = ev;
      await q.query(`INSERT INTO orbit_events(room_id,seq,id,sender,device_id,client_id,revision,envelope,kind)
        VALUES($1,$2,$3,$4,$5,$6,1,'aGVsbG8','message')`,
        [f.room, i + 1, ev, f.a, f.da, uuid()]);
      if (i < 1000)
        await q.query(`INSERT INTO orbit_saved_messages(account_id,room_id,event_id)
          VALUES($1,$2,$3)`, [f.a, f.room, ev]);
    }
    await q.query("UPDATE orbit_rooms SET last_seq=1001 WHERE id=$1", [f.room]);
  });
  await assert.rejects(
    f.s.chatControls.save(f.A, { room: f.room, eventId: extraEv, saved: true }),
    (e) => e.code === "rate_limited");
  assert.deepEqual(
    await f.s.chatControls.save(f.A, { room: f.room, eventId: firstEv, saved: true }),
    { eventId: firstEv, saved: true });
  // Unsave frees a slot.
  await f.s.chatControls.save(f.A, { room: f.room, eventId: firstEv, saved: false });
  assert.equal((await f.s.chatControls.save(f.A,
    { room: f.room, eventId: extraEv, saved: true })).saved, true);
});
