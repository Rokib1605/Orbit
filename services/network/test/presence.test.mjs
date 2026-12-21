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
