// MB16 digest-bound completion + one-time download grants.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

test("complete requires matching digest; grant redeems once, bound to device", async (t) => {
  const db = await testDatabase(t);
  const a = uuid(), b = uuid(), da = uuid(), dbd = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [id, dev] of [[a, da], [b, dbd]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [id, id]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [dev, id]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [room, a]);
    for (const id of [a, b])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, id]);
  });
  const s = sessions(db);
  const A = (await s.issue({ issuer: "test", subject: a, deviceId: da })).access;
  const B = (await s.issue({ issuer: "test", subject: b, deviceId: dbd })).access;
  const digest = "C".repeat(43);
  const reserved = await s.attachments.reserve(A, { room, blobRef: "blob_next_1",
    sizeBytes: 2048, kind: "video", sha256: digest });
  await assert.rejects(s.attachments.complete(A, { id: reserved.id }),
    (e) => e.code === "invalid_request");
  await assert.rejects(s.attachments.complete(A,
    { id: reserved.id, sha256: "D".repeat(43) }), (e) => e.code === "id_conflict");
  await s.attachments.complete(A, { id: reserved.id, sha256: digest });
  assert.equal((await s.attachments.complete(A, {id: reserved.id, sha256: digest})).status,
    "ready");
  await assert.rejects(s.attachments.reserve(A, {room, blobRef: "blob_next_1",
    sizeBytes: 2048, kind: "video", sha256: "D".repeat(43)}), e => e.code === "id_conflict");
  const { grant } = await s.attachments.grant(B, { id: reserved.id });
  // Grant is bound to B's account/device; A cannot redeem it.
  await assert.rejects(s.attachments.redeemGrant(A, { grant }),
    (e) => e.code === "unavailable");
  const redeemed = await s.attachments.redeemGrant(B, { grant });
  assert.equal(redeemed.id, reserved.id);
  assert.equal(redeemed.sha256, digest);
  await assert.rejects(s.attachments.redeemGrant(B, { grant }),
    (e) => e.code === "unavailable");
});
