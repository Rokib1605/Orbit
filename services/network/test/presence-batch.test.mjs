import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { presenceService } from "../presence.mjs";
import { testDatabase } from "./database-fixture.mjs";

test("room state batches devices and filters revoked, mismatched and blocked signals", async t => {
  const db = await testDatabase(t);
  const room = randomUUID();
  const people = Array.from({ length: 6 }, () => ({
    accountId: randomUUID(), deviceId: randomUUID(),
  }));
  const [viewer, visible, revoked, blocked, wrong, late] = people;
  await db.transaction(async c => {
    for (const { accountId, deviceId } of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [accountId, accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [deviceId, accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [room, viewer.accountId]);
    for (const { accountId } of people)
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, accountId]);
    await c.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)", [blocked.accountId, viewer.accountId]);
  });
  let reads = 0;
  const counted = { transaction: work => db.transaction(c => work({
    async query(sql, params) {
      if (sql.includes("orbit_devices")) {
        reads++;
      }
      return c.query(sql, params);
    },
  })) };
  const svc = presenceService(counted, async (_db, person) => person, () => 10000);
  await svc.roomState(viewer, {room});
  assert.equal(reads, 0);
  for (const person of [visible, revoked, blocked, {...wrong, deviceId: visible.deviceId}]) {
    await svc.setPresence(person, {visible: true});
    await svc.setTyping(person, {room});
  }
  await db.transaction(c => c.query("UPDATE orbit_devices SET revoked_at=now() WHERE id=$1", [revoked.deviceId]));
  const expected = [visible.accountId];
  assert.deepEqual(await svc.roomState(viewer, {room}), {online: expected, typing: expected});
  assert.equal(reads, 1);
  await svc.setPresence(late, {visible: true});
  assert.deepEqual((await svc.roomState(viewer, {room})).online, [...expected,late.accountId].sort());
  assert.equal(reads, 2);
});

test("a signal arriving during lookup stays private until checked and survives to the next read", async () => {
  const room = randomUUID();
  const [viewer, first, second] = Array.from({length: 3}, () => ({
    accountId: randomUUID(), deviceId: randomUUID(),
  }));
  let inject = true;
  const members = [viewer, first, second];
  const client = {
    async query(sql, params) {
      if (sql.includes("orbit_rooms")) return {rows: [{kind: "group"}]};
      if (sql.includes("orbit_blocks")) return {rows: []};
      if (sql.includes("orbit_members"))
        return {rows: members.map(p => ({account_id: p.accountId}))};
      assert.ok(sql.includes("orbit_devices"));
      if (inject) {
        inject = false;
        await svc.setPresence(second, {visible: true});
        await svc.setTyping(second, {room});
      }
      return {rows: members.filter(p => params[0].includes(p.deviceId))
        .map(p => ({id: p.deviceId, account_id: p.accountId}))};
    },
  };
  const svc = presenceService({transaction: work => work(client)}, async (_, p) => p, () => 10000);
  await svc.setPresence(first, {visible: true});
  await svc.setTyping(first, {room});
  const before = [first.accountId], after = [first.accountId, second.accountId].sort();
  assert.deepEqual(await svc.roomState(viewer, {room}), {online: before, typing: before});
  assert.deepEqual(await svc.roomState(viewer, {room}), {online: after, typing: after});
});
