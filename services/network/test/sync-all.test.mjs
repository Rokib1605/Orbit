// CP2 multi-room sync, reconnect recovery, long-poll, multi-device.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

const env = (text) => Buffer.from(text).toString("base64url");

test("sync_all across rooms, missed events, long-poll wake", async (t) => {
  const db = await testDatabase(t);
  const people = Array.from({ length: 3 }, () => ({ accountId: uuid(), deviceId: uuid() }));
  const [a, b, c] = people;
  const device2 = uuid();
  await db.transaction(async (conn) => {
    for (const p of people) {
      await conn.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await conn.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    await conn.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [device2, a.accountId]);
    for (const other of [b, c]) {
      const [x, y] = a.accountId < other.accountId ? [a, other] : [other, a];
      await conn.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)", [x.accountId, y.accountId]);
    }
  });
  const s = sessions(db);
  const issue = async (p, deviceId = p.deviceId) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId })).access;
  const [ta, tb, tc, ta2] = await Promise.all([
    issue(a), issue(b), issue(c), issue(a, device2)]);

  const direct = (await s.relationships.create(ta, { room: uuid(), members: [b.accountId] })).room;
  const group = (await s.relationships.create(ta, { room: uuid(), members: [b.accountId, c.accountId] })).room;
  await s.delivery.send(tb, { room: direct, rev: 1, clientId: uuid(), envelope: env("d1") });
  await s.delivery.send(tc, { room: group, rev: 1, clientId: uuid(), envelope: env("g1") });

  // Reconnect: both rooms recovered in one call, both devices agree.
  const cursors = { [direct]: 0, [group]: 0 };
  const first = await s.inbox.syncAll(ta, { cursors });
  assert.equal(first.rooms[direct].events.length, 1);
  assert.equal(first.rooms[group].events.length, 1);
  const secondDevice = await s.inbox.syncAll(ta2, { cursors });
  assert.deepEqual(
    secondDevice.rooms[direct].events.map((e) => e.id),
    first.rooms[direct].events.map((e) => e.id));

  // Long-poll wakes when a new event lands.
  const polling = s.inbox.syncAll(ta, {
    cursors: { [direct]: 1, [group]: 1 }, waitMs: 5000,
  });
  await new Promise((r) => setTimeout(r, 700));
  await s.delivery.send(tb, { room: direct, rev: 1, clientId: uuid(), envelope: env("d2") });
  const woken = await polling;
  assert.equal(woken.rooms[direct].events.length, 1);
  assert.equal(woken.rooms[direct].events[0].envelope, env("d2"));

  // Unknown room reported per-room, others still sync.
  const mixed = await s.inbox.syncAll(ta, {
    cursors: { [direct]: 0, [uuid()]: 0 },
  });
  assert.equal(mixed.rooms[direct].events.length, 2);
  assert.ok(Object.values(mixed.rooms).some((r) => r.error));
  await assert.rejects(s.inbox.syncAll("invalid",{cursors:{}}),e=>e.code==="sign_in");
  await assert.rejects(s.inbox.syncAll(ta,{cursors:Object.fromEntries(Array.from({length:21},()=>[uuid(),0])),limit:1}),e=>e.code==="invalid_request");
  await assert.rejects(s.inbox.syncAll(ta,{cursors:{[direct]:0},extra:true}),e=>e.code==="invalid_request");
  const waiting=s.inbox.syncAll(ta,{cursors:{[direct]:2},waitMs:5000});
  await new Promise(r=>setTimeout(r,100));
  await s.logout(ta);
  await assert.rejects(waiting,e=>e.code==="sign_in");
});
