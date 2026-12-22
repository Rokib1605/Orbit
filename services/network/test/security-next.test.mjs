// MB22 audit fixes: block non-friend, unknown-field rejection,
// quiet-hours pair validation.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";

test("block stranger, reject unknown fields, quiet pair", async (t) => {
  const db = await testDatabase(t);
  const a = uuid(), b = uuid(), da = uuid(), dbd = uuid();
  await db.transaction(async (c) => {
    for (const [id, dev] of [[a, da], [b, dbd]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [id, id]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [dev, id]);
    }
  });
  const s = sessions(db);
  const A = (await s.issue({ issuer: "test", subject: a, deviceId: da })).access;
  const call = rpc(s);
  const req = (op, data) => ({ version: 1, op, data });
  // Not friends: block still works and is idempotent.
  assert.equal((await call(A, req("block", { id: b }))).status, 200);
  assert.equal((await call(A, req("block", { id: b }))).status, 200);
  assert.equal((await call(A, req("block", { id: uuid() }))).status, 403);
  // Unknown fields rejected on prototype ops.
  assert.equal((await call(A, req("availability_set",
    { status: "busy", ttlMinutes: 30, accountId: b }))).status, 400);
  assert.equal((await call(A, req("availability_set",
    { status: "busy", ttlMinutes: 30, quietStart: 60 }))).status, 400);
  assert.equal((await call(A, req("availability_set",
    { status: "busy", ttlMinutes: 30, quietStart: 60, quietEnd: 120 }))).status, 200);
  assert.equal((await call(A, req("call_invite",
    { callee: b, admin: true }))).status, 400);
});
