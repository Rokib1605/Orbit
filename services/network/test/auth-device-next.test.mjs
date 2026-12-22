// MB11/MB12: logout-all, session listing, device activity metadata,
// account isolation. Embedded PGlite; no real provider involved.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { loadConfig } from "../config.mjs";

test("logout_all ends every own session, other account untouched", async (t) => {
  const db = await testDatabase(t);
  const a = uuid(), b = uuid(), d1 = uuid(), d2 = uuid(), d3 = uuid();
  await db.transaction(async (c) => {
    for (const id of [a, b])
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [id, id]);
    for (const [id, account] of [[d1, a], [d2, a], [d3, b]])
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [id, account]);
  });
  const s = sessions(db);
  const issue = (account, deviceId) =>
    s.issue({ issuer: "test", subject: account, deviceId });
  const [A1, A2, B1] = await Promise.all([issue(a, d1), issue(a, d2), issue(b, d3)]);
  const call = rpc(s);
  const req = (op) => ({ version: 1, op, data: {} });
  let r = await call(A1.access, req("sessions_list"));
  assert.equal(r.status, 200);
  assert.equal(r.body.result.length, 2);
  assert.equal(r.body.result.filter((x) => x.current).length, 1);
  assert.ok(r.body.result.every((x) => !Object.hasOwn(x, "access_hash")));
  r = await call(A1.access, req("devices"));
  const mine = r.body.result.find((d) => d.id === d1);
  assert.ok(mine.createdAt && mine.lastSeenAt, "activity metadata present");
  assert.equal(mine.keyThumbprint, null);
  r = await call(A1.access, req("logout_all"));
  assert.equal(r.status, 200);
  assert.equal(r.body.result.ended, 2);
  for (const token of [A1, A2]) {
    assert.equal((await call(token.access, req("devices"))).status, 401);
    await assert.rejects(s.rotate(token.refresh), (e) => e.code === "sign_in");
  }
  assert.equal((await call(B1.access, req("devices"))).status, 200);
  // Fresh login on a non-revoked device still works after logout_all.
  const again = await issue(a, d1);
  assert.equal((await call(again.access, req("devices"))).status, 200);
  const other = await issue(a, d2);
  // Real-PG CI must exercise concurrent authenticated calls, not
  // just embedded serialized execution.
  const parallel = await Promise.all(Array.from({length: 8}, () =>
    call(again.access, req("devices"))));
  assert.ok(parallel.every(r => r.status === 200));
  const endings = await Promise.all([call(again.access, req("logout_all")),
    call(other.access, req("logout_all"))]);
  assert.deepEqual(endings.map(r => r.status).sort(), [200, 401]);
  const last = await issue(a, d1);
  const revoked = await issue(a, d2);
  await s.revokeDevice(last.access, d2);
  assert.ok((await s.listSessions(last.access)).every(x => x.deviceId !== d2));
  await assert.rejects(s.rotate(revoked.refresh), e => e.code === "sign_in");
});

test("deployed config requires fixed https OIDC redirect URI", () => {
  const base = { ADDA_MODE: "production",
    DATABASE_URL: "postgres://u:p@db.example.invalid/adda",
    OIDC_ISSUER: "https://id.example.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "fixture-secret" };
  assert.throws(() => loadConfig(base), /OIDC_REDIRECT_URI/);
  assert.throws(() => loadConfig({ ...base,
    OIDC_REDIRECT_URI: "http://app.example.invalid/cb" }), /OIDC_REDIRECT_URI/);
  assert.throws(() => loadConfig({ ...base,
    OIDC_REDIRECT_URI: "https://app.example.invalid/cb?x=1" }), /OIDC_REDIRECT_URI/);
  const ok = loadConfig({ ...base,
    OIDC_REDIRECT_URI: "https://app.example.invalid/cb" });
  assert.equal(ok.mode, "production");
});
