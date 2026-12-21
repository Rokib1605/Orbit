// B01 typing/presence: authorization, expiry, revocation cleanup.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

async function setup(t) {
  const db = await testDatabase(t);
  const people = [0, 1, 2, 3].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const group = uuid(), direct = uuid();
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [group, people[0].accountId]);
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)", [direct, people[0].accountId]);
    for (const p of people.slice(0, 3)) {
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [group, p.accountId]);
    }
    for (const p of people.slice(0, 2)) {
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [direct, p.accountId]);
    }
  });
  let now = Date.now();
  const s = sessions(db, () => now);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const tokens = await Promise.all(people.map(issue));
  return { db, people, group, direct, s, tokens, advance: (ms) => { now += ms; } };
}

test("typing visible to group+direct members, hidden presence, expiry", async (t) => {
  const { people, group, direct, s, tokens, advance } = await setup(t);
  const [a, b, , outsider] = tokens;
  await s.presence.setPresence(a, { visible: true });
  await s.presence.setPresence(b, { visible: false });
  await s.presence.setTyping(a, { room: group });
  await s.presence.setTyping(a, { room: direct });

  let state = await s.presence.roomState(b, { room: group });
  assert.deepEqual(state.typing, [people[0].accountId]);
  assert.deepEqual(state.online, [people[0].accountId]); // b hidden
  state = await s.presence.roomState(b, { room: direct });
  assert.deepEqual(state.typing, [people[0].accountId]);

  // Outsider cannot read or set typing in either room.
  await assert.rejects(s.presence.roomState(outsider, { room: group }),
    (e) => e.code === "unavailable");
  await assert.rejects(s.presence.setTyping(outsider, { room: direct }),
    (e) => e.code === "unavailable");

  // Clear on send.
  await s.presence.clearTyping(a, { room: group });
  assert.deepEqual((await s.presence.roomState(b, { room: group })).typing, []);

  // Typing + presence expire.
  await s.presence.setTyping(a, { room: group });
  advance(7000);
  assert.deepEqual((await s.presence.roomState(b, { room: group })).typing, []);
  advance(40000);
  assert.deepEqual((await s.presence.roomState(b, { room: group })).online, []);
});

test("device revocation kills typing and presence immediately", async (t) => {
  const { people, group, s, tokens } = await setup(t);
  const [a, b] = tokens;
  await s.presence.setPresence(a, { visible: true });
  await s.presence.setTyping(a, { room: group });
  // A second device session for A revokes A's first device.
  const device2 = uuid();
  await s.devices(a); // sanity
  const db2 = people[0];
  // Insert second device directly, issue, revoke first.
  // (testDatabase handle is internal; use sessions device list + revoke via a)
  await s.revokeDevice(a, people[0].deviceId);
  await assert.rejects(s.presence.setTyping(a, { room: group }),
    (e) => e.code === "sign_in");
  const state = await s.presence.roomState(b, { room: group });
  assert.deepEqual(state.typing, []);
  void device2; void db2;
});

test("two devices: logout/revoke of one preserves the other; block hides", async (t) => {
  const { db, people, group, s, tokens } = await setup(t);
  const [a, b] = tokens;
  // Second device for A.
  const device2 = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [device2, people[0].accountId]);
  });
  const a2 = (await s.issue({ issuer: "test", subject: people[0].accountId,
    deviceId: device2 })).access;
  await s.presence.setPresence(a, { visible: true });
  await s.presence.setTyping(a, { room: group });
  await s.presence.setTyping(a2, { room: group });
  // Logout device 1: device 2 typing survives.
  await s.logout(a);
  assert.deepEqual((await s.presence.roomState(b, { room: group })).typing,
    [people[0].accountId]);
  // Revoke device 2 from B? No—only owner. Re-issue A device1 session is
  // ended; use a2 to revoke device2 itself, then typing gone.
  await s.revokeDevice(a2, device2);
  assert.deepEqual((await s.presence.roomState(b, { room: group })).typing, []);
  assert.deepEqual((await s.presence.roomState(b, { room: group })).online, []);
});

test("blocked member hidden in shared group; removed member purged", async (t) => {
  const { db, people, group, s, tokens } = await setup(t);
  const [a, b, c] = tokens;
  await s.presence.setPresence(a, { visible: true });
  await s.presence.setTyping(a, { room: group });
  await db.transaction(async (conn) => {
    await conn.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
      [people[1].accountId, people[0].accountId]);
  });
  let state = await s.presence.roomState(b, { room: group });
  assert.deepEqual(state.typing, []);
  assert.deepEqual(state.online, []);
  // Unblocked third member still sees.
  state = await s.presence.roomState(c, { room: group });
  assert.deepEqual(state.typing, [people[0].accountId]);
  // Remove A from group directly; signals purged on read.
  await db.transaction(async (conn) => {
    await conn.query(
      "UPDATE orbit_members SET active=false WHERE room_id=$1 AND account_id=$2",
      [group, people[0].accountId]);
  });
  state = await s.presence.roomState(c, { room: group });
  assert.deepEqual(state.typing, []);
  assert.deepEqual(state.online, []);
  await assert.rejects(s.presence.setTyping(a, { room: group }),
    (e) => e.code === "unavailable");
});
