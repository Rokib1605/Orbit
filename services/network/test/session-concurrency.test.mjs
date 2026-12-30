// MB02 session concurrency: parallel refresh rotation, reuse kills
// the family, revocation during rotation fails closed.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

async function setup(t) {
  const db = await testDatabase(t);
  const person = { accountId: uuid(), deviceId: uuid() };
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
      [person.accountId, person.accountId]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [person.deviceId, person.accountId]);
  });
  const s = sessions(db);
  const pair = await s.issue({ issuer: "test", subject: person.accountId,
    deviceId: person.deviceId });
  return { db, person, s, pair };
}

test("parallel rotation with same refresh: at most one succeeds", async (t) => {
  const { s, pair } = await setup(t);
  const results = await Promise.allSettled([
    s.rotate(pair.refresh), s.rotate(pair.refresh), s.rotate(pair.refresh),
  ]);
  const ok = results.filter((r) => r.status === "fulfilled");
  assert.ok(ok.length <= 1, "reuse must not mint multiple families");
  // After detected reuse the family is dead: even the winner's new
  // refresh must not rotate again if reuse was observed.
  if (results.some((r) => r.status === "rejected") && ok.length === 1) {
    await assert.rejects(s.rotate(ok[0].value.refresh),
      (e) => e.code === "sign_in");
  }
});

test("A7 concurrent resolves of one device all succeed", async (t) => {
  // Real-PG repro shape: parallel resolves hold device FOR SHARE
  // and race the throttled last_seen UPDATE (previously deadlock
  // 40P01). Embedded PGlite serializes txns, so this asserts the
  // contract; the server CI job exercises true concurrency.
  const { s, pair } = await setup(t);
  const results = await Promise.all(
    Array.from({ length: 20 }, () => s.scope(pair.access)));
  assert.ok(results.every((r) => r.deviceId));
  const devices = await s.devices(pair.access);
  assert.ok(devices[0].lastSeenAt, "activity timestamp recorded");
});

test("revoked device cannot rotate or resolve", async (t) => {
  const { db, person, s, pair } = await setup(t);
  await db.transaction(async (c) => { // A3: not last device
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [uuid(), person.accountId]);
  });
  await s.revokeDevice(pair.access, person.deviceId);
  await assert.rejects(s.rotate(pair.refresh), (e) => e.code === "sign_in");
  await assert.rejects(s.devices(pair.access), (e) => e.code === "sign_in");
});

test("CP review: eight concurrent issuances enforce five live families", async (t) => {
  const { db, person, s, pair } = await setup(t);
  const issued = await Promise.all(Array.from({ length: 8 }, () =>
    s.issue({ issuer: "test", subject: person.accountId, deviceId: person.deviceId })));
  const { rows:[count] } = await db.transaction(c=>c.query(
    `SELECT count(*)::int AS n FROM orbit_sessions
      WHERE account_id=$1 AND device_id=$2 AND ended_at IS NULL AND expires_at>now()`,
    [person.accountId, person.deviceId]));
  assert.equal(count.n, 5);
  const results = await Promise.allSettled([pair,...issued].map(p=>s.scope(p.access)));
  assert.equal(results.filter(r=>r.status==="fulfilled").length, 5);
  for (const r of results.filter(r=>r.status==="rejected"))
    assert.equal(r.reason.code, "sign_in");
});

async function twoDevices(t) {
  const { db, person, s, pair:first } = await setup(t);
  const secondId = uuid();
  await db.transaction(c=>c.query(
    "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
    [secondId,person.accountId]));
  const second = await s.issue({issuer:"test",subject:person.accountId,deviceId:secondId});
  return {db,s,first,second,firstId:person.deviceId,secondId};
}

test("CP review: concurrent logout_all calls terminate all families without lock cycles", async (t) => {
  const {s,first,second} = await twoDevices(t);
  const results = await Promise.allSettled([
    s.logoutAll(first.access), s.logoutAll(second.access),
  ]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(results.find(r=>r.status==="rejected").reason.code,"sign_in");
  for (const p of [first,second]) {
    await assert.rejects(s.scope(p.access),e=>e.code==="sign_in");
    await assert.rejects(s.rotate(p.refresh),e=>e.code==="sign_in");
  }
});

// Real PostgreSQL only: align both transactions immediately before the
// shared account advisory lock. On the old path, both are already
// holding their own device row SHARE locks here. On the corrected path
// neither has acquired any row lock yet. PGlite serializes transactions
// and must never wait at a multi-transaction barrier.
function alignAccountLocks(db) {
  let arrivals=0, release;
  const ready=new Promise(resolve=>{release=resolve;});
  return {transaction:work=>db.transaction(c=>work({
    query:async(sql,args)=>{
      if (sql.includes("pg_advisory_xact_lock(246187103,") && arrivals<2) {
        if (++arrivals===2) release();
        let timer;
        try {
          await Promise.race([ready,new Promise((_,reject)=>{
            timer=setTimeout(()=>reject(Error("account-lock test barrier timeout")),5000);
          })]);
        } finally {clearTimeout(timer);}
      }
      return c.query(sql,args);
    },
  }))};
}

test("CP review: cross-device concurrent revocation has exactly one surviving device", async (t) => {
  const {db,s:plain,first,second,firstId,secondId} = await twoDevices(t);
  const s=process.env.ORBIT_TEST_DATABASE_URL ? sessions(alignAccountLocks(db)) : plain;
  const results = await Promise.allSettled([
    s.revokeDevice(first.access,secondId),
    s.revokeDevice(second.access,firstId),
  ]);
  const winner = results.findIndex(r=>r.status==="fulfilled");
  assert.notEqual(winner,-1);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(results[1-winner].reason.code,"sign_in");
  const live = [first,second][winner], dead = [second,first][winner];
  const liveId = [firstId,secondId][winner];
  assert.equal((await s.scope(live.access)).deviceId,liveId);
  await assert.rejects(s.scope(dead.access),e=>e.code==="sign_in");
  await assert.rejects(s.rotate(dead.refresh),e=>e.code==="sign_in");
  await assert.rejects(s.revokeDevice(live.access,liveId),e=>e.code==="last_device");
  assert.equal((await s.scope(live.access)).deviceId,liveId);
});
