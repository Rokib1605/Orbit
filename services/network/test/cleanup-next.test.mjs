// MB15 retention cleanup: expired operational rows only.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { databaseCleanup } from "../cleanup.mjs";

test("cleanup removes expired rows, keeps live state", async (t) => {
  const db = await testDatabase(t);
  const a = uuid(), d = uuid(), old = new Date(Date.now() - 40 * 86400_000);
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [d, a]);
    await c.query(`INSERT INTO orbit_sessions(id,account_id,device_id,access_hash,access_until,expires_at,ended_at)
      VALUES($1,$2,$3,NULL,now(),now(),$4)`, [uuid(), a, d, old]);
    await c.query(`INSERT INTO orbit_sessions(id,account_id,device_id,access_hash,access_until,expires_at)
      VALUES($1,$2,$3,'expired-family',$4,$4),($5,$2,$3,'live-family',now(),now()+interval '1 hour')`,
      [uuid(),a,d,old,uuid()]);
    await c.query("INSERT INTO orbit_invites(hash,issuer,expires_at) VALUES('h1',$1,$2)", [a, old]);
    await c.query(`INSERT INTO orbit_mls_key_packages(id,account_id,device_id,package_hash,package,expires_at)
      VALUES($1,$2,$3,'ph','cGtn',$4)`, [uuid(), a, d, old]);
    await c.query(`INSERT INTO orbit_push_tokens(device_id,account_id,provider,token_hash,updated_at)
      VALUES($1,$2,'fcm','0123456789abcdef',$3)`,
      [d, a, new Date(Date.now() - 100 * 86400_000)]);
  });
  const counts = await databaseCleanup(db).runOnce();
  assert.equal(counts.sessions, 2);
  assert.equal(counts.invites, 1);
  assert.equal(counts.keyPackages, 1);
  assert.equal(counts.pushTokens, 1);
  const again = await databaseCleanup(db).runOnce();
  assert.equal(again.sessions + again.invites, 0);
  const { rows } = await db.transaction((c) =>
    c.query("SELECT count(*)::int AS n FROM orbit_accounts"));
  assert.equal(rows[0].n, 1);
  const live = await db.transaction(c => c.query("SELECT access_hash FROM orbit_sessions"));
  assert.deepEqual(live.rows.map(r => r.access_hash), ["live-family"]);
});
