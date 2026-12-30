// B41-C: durable sealed push-token vault wired into the live
// push_register path, gated by b37_push_vault (default OFF).
// Flag off / truthy-non-true = today's hash-only registry, zero
// vault rows. Flag on (exact true, threaded sessions() ->
// pushTokens) + an injected 32-byte vault key: register seals the
// provider token (AES-256-GCM, AAD account+device+provider) into
// orbit_push_vault (migration 037) in the SAME transaction as the
// hash row, so a restart with the same key can resolve it for
// dispatch; every existing hash-row deletion (unregister, logout,
// revoke, expiry prune, cleanup) cascades the sealed row away.
// Flag on without a valid key fails register closed
// `unavailable` with zero writes (never silently hash-only while
// the operator believes the vault is on); unregister (deletion)
// is never blocked by a missing key. No FCM/APNs credential, KMS
// custody or delivery is exercised or claimed: the FCM adapter
// test uses a fake fetch and proves only the adapter boundary.
import { randomUUID as uuid, randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { featureFlags } from "../flags.mjs";
import { schemaVersion } from "../database.mjs";
import { fcmDispatchAdapter } from "../push-vault.mjs";

const KEY = randomBytes(32);
const TOKEN = "synthetic-fcm-token-0123456789abcdef";
const TOKEN2 = "synthetic-fcm-token-fedcba9876543210";
const rejects = (fn, code) => assert.rejects(fn, (e) => e.code === code);

async function fixture(t) {
  const db = await testDatabase(t);
  const accountId = uuid(), deviceId = uuid(), device2Id = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
      [accountId, accountId]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [deviceId, accountId]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [device2Id, accountId]);
  });
  const make = (options) => sessions(db, Date.now, options);
  const issue = async (s, device = deviceId) =>
    (await s.issue({ issuer: "test", subject: accountId,
      deviceId: device })).access;
  const rows = async (table) => (await db.transaction(async (c) =>
    (await c.query(`SELECT * FROM ${table}`)).rows));
  return { db, accountId, deviceId, device2Id, make, issue, rows };
}
const vaultOn = (key = KEY) => ({ pushVault: { enabled: true, key } });

test("flag default off everywhere; opt-in lab/staging-ack only; schema 37", () => {
  for (const mode of ["lab", "staging", "production", "bogus"])
    assert.equal(featureFlags("", mode, true)
      .enabled("b37_push_vault"), false);
  assert.equal(featureFlags("b37_push_vault:on", "lab")
    .enabled("b37_push_vault"), true);
  assert.equal(featureFlags("b37_push_vault:on", "staging", true)
    .enabled("b37_push_vault"), true);
  assert.equal(featureFlags("b37_push_vault:on", "staging", false)
    .enabled("b37_push_vault"), false);
  assert.equal(featureFlags("b37_push_vault:on", "production", true)
    .enabled("b37_push_vault"), false);
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B) // +051 blind +052 interactive (B51-B) // +050 thoughts (B50-B) // +048 echo +049 wrapped (B49-B) // +046 pulse +047 jump index (B48-B) // +044 sky +045 focus (B47-B) // +042 universe +043 home-circle (B46-B) // +041 claim-cover (B45-B) // +038 fair meet (B42-B) +039 date keeper (B43-B) + 040 since-left (B44-B)
});

test("flag off / truthy-non-true: hash-only, zero vault rows, no resolve", async (t) => {
  const f = await fixture(t);
  for (const options of [{}, { pushVault: { enabled: "true", key: KEY } },
      { pushVault: { enabled: 1, key: KEY } }]) {
    const s = f.make(options);
    const access = await f.issue(s);
    assert.deepEqual(await s.pushTokens.register(access,
      { provider: "fcm", token: TOKEN }),
      { provider: "fcm", registered: true });
    assert.equal((await f.rows("orbit_push_tokens")).length, 1);
    assert.equal((await f.rows("orbit_push_vault")).length, 0);
    await rejects(() => s.pushTokens.resolveForDispatch(
      { deviceId: f.deviceId, provider: "fcm" }), "unavailable");
    await s.pushTokens.unregister(access, { provider: "fcm" });
  }
});

test("flag on + key: sealed durably, restart resolves, move/replace/prune cascade", async (t) => {
  const f = await fixture(t);
  const s = f.make(vaultOn());
  const access = await f.issue(s);
  await s.pushTokens.register(access, { provider: "fcm", token: TOKEN });
  const vault = await f.rows("orbit_push_vault");
  assert.equal(vault.length, 1);
  assert.equal(vault[0].account_id, f.accountId);
  assert.ok(!JSON.stringify(vault[0]).includes(TOKEN),
    "plaintext token must not be stored");
  // Restart: a fresh sessions() over the same DB + same key
  // resolves; a wrong key fails closed.
  const restarted = f.make(vaultOn());
  assert.equal(await restarted.pushTokens.resolveForDispatch(
    { deviceId: f.deviceId, provider: "fcm" }), TOKEN);
  const wrongKey = f.make(vaultOn(randomBytes(32)));
  await rejects(() => wrongKey.pushTokens.resolveForDispatch(
    { deviceId: f.deviceId, provider: "fcm" }), "unavailable");
  // Tampered sealed body fails authentication, never returns bytes.
  await f.db.transaction(async (c) => {
    const body = vault[0].sealed_body;
    const flipped = (body[0] === "A" ? "B" : "A") + body.slice(1);
    await c.query("UPDATE orbit_push_vault SET sealed_body=$1", [flipped]);
  });
  await rejects(() => restarted.pushTokens.resolveForDispatch(
    { deviceId: f.deviceId, provider: "fcm" }), "unavailable");
  // Re-register (same device) reseals cleanly; replace with a new
  // token resolves the new one only.
  await s.pushTokens.register(access, { provider: "fcm", token: TOKEN2 });
  assert.equal(await restarted.pushTokens.resolveForDispatch(
    { deviceId: f.deviceId, provider: "fcm" }), TOKEN2);
  // Moving the same token to a second device removes the first
  // device's hash AND sealed rows (one token, one device).
  const access2 = await f.issue(s, f.device2Id);
  await s.pushTokens.register(access2, { provider: "fcm", token: TOKEN2 });
  assert.equal((await f.rows("orbit_push_vault")).length, 1);
  assert.equal((await f.rows("orbit_push_vault"))[0].device_id, f.device2Id);
  await rejects(() => restarted.pushTokens.resolveForDispatch(
    { deviceId: f.deviceId, provider: "fcm" }), "unavailable");
  assert.equal(await restarted.pushTokens.resolveForDispatch(
    { deviceId: f.device2Id, provider: "fcm" }), TOKEN2);
  // Provider-expired prune (hash-guarded) cascades the sealed row;
  // a stale hash prunes nothing.
  const target = (await s.pushTokens.targets(f.accountId))[0];
  assert.deepEqual(await s.pushTokens.removeTarget(
    f.device2Id, "fcm", "A".repeat(43)), { removed: false });
  assert.equal((await f.rows("orbit_push_vault")).length, 1);
  assert.deepEqual(await s.pushTokens.removeTarget(
    f.device2Id, "fcm", target.tokenHash), { removed: true });
  assert.equal((await f.rows("orbit_push_vault")).length, 0);
  assert.equal((await f.rows("orbit_push_tokens")).length, 0);
});

test("stale seal after flag-off re-register never resolves", async (t) => {
  const f = await fixture(t);
  const on = f.make(vaultOn());
  const access = await f.issue(on);
  await on.pushTokens.register(access, { provider: "fcm", token: TOKEN });
  // Flag flipped off: hash row moves to TOKEN2, sealed row still
  // holds TOKEN. Resolve must refuse (opened-token hash mismatch),
  // never dispatch the stale token.
  const off = f.make({});
  await off.pushTokens.register(access, { provider: "fcm", token: TOKEN2 });
  await rejects(() => on.pushTokens.resolveForDispatch(
    { deviceId: f.deviceId, provider: "fcm" }), "unavailable");
  // Unregister + logout cascade the sealed row away.
  await on.pushTokens.register(access, { provider: "fcm", token: TOKEN });
  assert.equal((await f.rows("orbit_push_vault")).length, 1);
  await off.pushTokens.unregister(access, { provider: "fcm" });
  assert.equal((await f.rows("orbit_push_vault")).length, 0);
  await on.pushTokens.register(access, { provider: "fcm", token: TOKEN });
  await on.logout(access);
  assert.equal((await f.rows("orbit_push_vault")).length, 0);
  assert.equal((await f.rows("orbit_push_tokens")).length, 0);
});

test("flag on without valid key: register fails closed, deletion unblocked", async (t) => {
  const f = await fixture(t);
  const off = f.make({});
  const access = await f.issue(off);
  await off.pushTokens.register(access, { provider: "fcm", token: TOKEN });
  for (const key of [undefined, null, "not-a-key", randomBytes(16)]) {
    const s = f.make({ pushVault: { enabled: true, key } });
    await rejects(() => s.pushTokens.register(access,
      { provider: "fcm", token: TOKEN2 }), "unavailable");
    // Zero writes: the pre-existing hash row is untouched.
    const hash = await f.rows("orbit_push_tokens");
    assert.equal(hash.length, 1);
    assert.equal((await f.rows("orbit_push_vault")).length, 0);
    await rejects(() => s.pushTokens.resolveForDispatch(
      { deviceId: f.deviceId, provider: "fcm" }), "unavailable");
  }
  // Deletion is never blocked by the missing key.
  const noKey = f.make({ pushVault: { enabled: true, key: null } });
  assert.deepEqual(await noKey.pushTokens.unregister(access,
    { provider: "fcm" }), { provider: "fcm", registered: false });
  assert.equal((await f.rows("orbit_push_tokens")).length, 0);
});

test("fcm adapter boundary accepts the durable vault (fake fetch, no delivery claim)", async (t) => {
  const f = await fixture(t);
  const s = f.make(vaultOn());
  const access = await f.issue(s);
  await s.pushTokens.register(access, { provider: "fcm", token: TOKEN });
  let seen;
  const adapter = fcmDispatchAdapter({ enabled: true,
    vault: { resolveForDispatch: (a) =>
      s.pushTokens.resolveForDispatch(a) },
    projectId: "adda-test-project",
    getAccessToken: async () => "access-token-1234567890",
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return { status: 200, json: async () =>
        ({ name: "projects/adda-test-project/messages/abc" }) };
    } });
  const res = await adapter.send({ deviceId: f.deviceId,
    provider: "fcm", kind: "message", dedupKey: "evt-1" });
  assert.equal(res.ok, true);
  const body = JSON.parse(seen.init.body);
  assert.equal(body.message.token, TOKEN);
  assert.deepEqual(Object.keys(body.message.data).sort(),
    ["dedupKey", "kind"]);
});
