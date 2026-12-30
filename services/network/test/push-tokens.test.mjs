import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

test("push token register/unregister, revoked excluded", async (t) => {
  const db = await testDatabase(t);
  const accountId = uuid(), deviceId = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [accountId, accountId]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [deviceId, accountId]);
  });
  const s = sessions(db);
  const access = (await s.issue({ issuer: "test", subject: accountId, deviceId })).access;
  await s.pushTokens.register(access, { provider: "fcm", token: "synthetic-token-123456" });
  assert.equal((await s.pushTokens.targets(accountId)).length, 1);
  await s.pushTokens.unregister(access, { provider: "fcm" });
  assert.deepEqual(await s.pushTokens.targets(accountId), []);
  await s.pushTokens.register(access, { provider: "fcm", token: "synthetic-token-123456" });
  await s.logout(access);
  assert.deepEqual(await s.pushTokens.targets(accountId), []);
  const next = (await s.issue({ issuer: "test", subject: accountId, deviceId })).access;
  await s.pushTokens.register(next, { provider: "fcm", token: "synthetic-token-123456" });
  await db.transaction(async (c) => { // A3: not last device
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [uuid(), accountId]);
  });
  await s.revokeDevice(next, deviceId);
  assert.deepEqual(await s.pushTokens.targets(accountId), []);
});
