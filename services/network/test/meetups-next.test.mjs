// MB18 meetups + scheduled horizon/cap.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

test("meetup create/list/rsvp/cancel with location privacy", async (t) => {
  const db = await testDatabase(t);
  const a = uuid(), b = uuid(), out = uuid();
  const da = uuid(), dbd = uuid(), dout = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [id, dev] of [[a, da], [b, dbd], [out, dout]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [id, id]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [dev, id]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [room, a]);
    for (const id of [a, b])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, id]);
  });
  const s = sessions(db);
  const issue = async (id, dev) =>
    (await s.issue({ issuer: "test", subject: id, deviceId: dev })).access;
  const [A, B, O] = await Promise.all([issue(a, da), issue(b, dbd), issue(out, dout)]);
  const meetup = await s.meetups.create(A, { room, title: "Friday adda",
    location: "Dhanmondi lake", startsAt: new Date(Date.now() + 86400_000).toISOString() });
  await assert.rejects(s.meetups.list(O, { room }), (e) => e.code === "unavailable");
  await s.meetups.rsvp(B, { id: meetup.id, going: true });
  const listed = await s.meetups.list(B, { room });
  assert.equal(listed[0].going, 1); assert.equal(listed[0].myRsvp, true);
  assert.equal(listed[0].location, "Dhanmondi lake");
  await assert.rejects(s.meetups.cancel(B, { id: meetup.id }),
    (e) => e.code === "unavailable");
  await s.meetups.cancel(A, { id: meetup.id });
  await assert.rejects(s.meetups.rsvp(B, { id: meetup.id, going: false }),
    (e) => e.code === "unavailable");
  // Scheduled horizon: >1 year rejected.
  await assert.rejects(s.scheduled.schedule(A, { room, clientId: uuid(),
    envelope: Buffer.from("x").toString("base64url"),
    sendAt: new Date(Date.now() + 400 * 86400_000).toISOString() }),
    (e) => e.code === "invalid_request");
});
