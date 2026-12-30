// MB14 history pagination + delivery semantics. Synthetic envelopes.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

test("history pages backwards with join-floor redaction", async (t) => {
  const db = await testDatabase(t);
  const a = uuid(), b = uuid(), da = uuid(), dbd = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [id, dev] of [[a, da], [b, dbd]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [id, id]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [dev, id]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [room, a]);
    await c.query("INSERT INTO orbit_members(room_id,account_id,joined_after) VALUES($1,$2,0)", [room, a]);
    await c.query("INSERT INTO orbit_members(room_id,account_id,joined_after) VALUES($1,$2,2)", [room, b]);
  });
  const s = sessions(db);
  const A = (await s.issue({ issuer: "test", subject: a, deviceId: da })).access;
  const B = (await s.issue({ issuer: "test", subject: b, deviceId: dbd })).access;
  const env = (n) => Buffer.from("m" + n).toString("base64url");
  for (let i = 1; i <= 5; i++)
    await s.delivery.send(A, { room, rev: 1, clientId: uuid(), envelope: env(i) });
  // Duplicate submission is idempotent, not a second event.
  const clientId = uuid();
  const first = await s.delivery.send(A, { room, rev: 1, clientId, envelope: env(6) });
  const retry = await s.delivery.send(A, { room, rev: 1, clientId, envelope: env(6) });
  assert.equal(first.duplicate, false); assert.equal(retry.duplicate, true);
  assert.equal(retry.event.seq, first.event.seq);
  const page1 = await s.delivery.history(B, { room, limit: 2 });
  assert.deepEqual(page1.events.map((e) => e.seq), [6, 5]);
  assert.equal(page1.more, true); assert.equal(page1.nextBefore, 5);
  const page2 = await s.delivery.history(B, { room, before: page1.nextBefore, limit: 10 });
  assert.deepEqual(page2.events.map((e) => e.seq), [4, 3]); // floor=2 hides 1,2
  assert.equal(page2.more, false); assert.equal(page2.nextBefore, null);
  await assert.rejects(s.delivery.history(B, { room, before: 99 }),
    (e) => e.code === "cursor_ahead");
});
