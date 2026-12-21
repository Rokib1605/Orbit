// B07 chat controls: account isolation, versioning, saved messages.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

test("pin/archive/mute sync per account with version conflicts", async (t) => {
  const db = await testDatabase(t);
  const people = [0, 1, 2].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const group = uuid();
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [group, people[0].accountId]);
    for (const p of people.slice(0, 2)) {
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [group, p.accountId]);
    }
  });
  const s = sessions(db);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const [a, b, outsider] = await Promise.all(people.map(issue));

  const set = await s.chatControls.set(a, { room: group, pinned: true, expectedVersion: 0 });
  assert.equal(set.version, 1);
  assert.equal(set.pinned, true);
  await assert.rejects(
    s.chatControls.set(a, { room: group, archived: true, expectedVersion: 0 }),
    (e) => e.code === "id_conflict");
  const muted = await s.chatControls.set(a, {
    room: group,
    muteUntil: new Date(Date.now() + 3600_000).toISOString(),
    expectedVersion: 1,
  });
  assert.equal(muted.version, 2);
  assert.equal(muted.pinned, true);

  // Account isolation: B sees no prefs; outsider cannot set.
  assert.deepEqual(await s.chatControls.list(b), []);
  assert.equal((await s.chatControls.list(a)).length, 1);
  await assert.rejects(s.chatControls.set(outsider, { room: group, pinned: true }),
    (e) => e.code === "unavailable");

  // Saved messages: only real events, per account, removable.
  const sent = await s.delivery.send(a, {
    room: group, rev: 1, clientId: uuid(),
    envelope: Buffer.from("save me").toString("base64url"),
  });
  await s.chatControls.save(b, { room: group, eventId: sent.event.id, saved: true });
  assert.equal((await s.chatControls.savedList(b)).length, 1);
  assert.deepEqual(await s.chatControls.savedList(a), []);
  await assert.rejects(
    s.chatControls.save(b, { room: group, eventId: uuid(), saved: true }),
    (e) => e.code === "unavailable");
  await s.chatControls.save(b, { room: group, eventId: sent.event.id, saved: false });
  assert.deepEqual(await s.chatControls.savedList(b), []);
  const bookmark = { room: group, eventId: sent.event.id, saved: true };
  await s.chatControls.save(b, bookmark);
  await db.transaction(c => c.query(
    "UPDATE orbit_members SET joined_after=1 WHERE room_id=$1 AND account_id=$2",
    [group, people[1].accountId]));
  assert.deepEqual(await s.chatControls.savedList(b), []);
  await assert.rejects(s.chatControls.save(b, bookmark), { code: "unavailable" });
  await s.chatControls.save(a, bookmark);
  const deleted = await s.delivery.delete(a, {
    room: group, rev: 1, clientId: uuid(), target: sent.event.id,
  });
  assert.deepEqual(await s.chatControls.savedList(a), []);
  await assert.rejects(s.chatControls.save(a, bookmark), { code: "unavailable" });
  await assert.rejects(s.chatControls.save(a, { ...bookmark, eventId: deleted.event.id }),
    { code: "unavailable" });
  await db.transaction(c => c.query("UPDATE orbit_rooms SET closed=true WHERE id=$1",[group]));
  assert.deepEqual(await s.chatControls.list(a), []);
});
