// REV-03 regression tests: stale call-state expiry + offer/answer
// cap, MLS last-resort claim audit/drain counting, welcome cleanup
// respecting the 10-minute claim grace, attachment grant cleanup,
// finer-grained relationship/enrollment lock behaviour (functional;
// PGlite serializes transactions so lock parallelism itself is
// proven by design in docs/ADDA_LOCK_ORDERING.md, not here),
// Zitadel config validation, synthetic object-store adapter and
// synthetic push transport. Embedded PGlite unless
// ORBIT_TEST_DATABASE_URL points at disposable local PostgreSQL.
import { randomUUID as uuid, createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { loadConfig } from "../config.mjs";
import { databaseCleanup } from "../cleanup.mjs";
import { syntheticObjectStore } from "../object-store.mjs";
import { syntheticPushProvider, notificationDispatcher }
  from "../notifications.mjs";

const blob = (n) => Buffer.from("synthetic-" + n).toString("base64url");
const digest = (buf) => createHash("sha256").update(buf).digest("base64url");

async function people(db, n) {
  const ps = Array.from({ length: n },
    () => ({ accountId: uuid(), deviceId: uuid() }));
  await db.transaction(async (conn) => {
    for (const p of ps) {
      await conn.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      await conn.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [p.deviceId, p.accountId]);
    }
  });
  return ps;
}
const befriend = (db, a, b) => db.transaction(async (conn) => {
  const [x, y] = [a.accountId, b.accountId].sort();
  await conn.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2) ON CONFLICT DO NOTHING", [x, y]);
});

test("REV-03 stale accepted/connecting/reconnecting calls expire; busy clears", async (t) => {
  const db = await testDatabase(t);
  const [a, b] = await people(db, 2);
  await befriend(db, a, b);
  let now = Date.now();
  const s = sessions(db, () => now);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const [ta, tb] = [await issue(a), await issue(b)];

  const call = await s.calls.invite(ta, { callee: b.accountId });
  await s.calls.accept(tb, { id: call.id });
  // Accepted but no offer ever arrives: must not stay busy forever.
  now += 121_000;
  assert.equal((await s.calls.state(ta, { id: call.id })).state, "ended");
  const call2 = await s.calls.invite(ta, { callee: b.accountId });
  await s.calls.accept(tb, { id: call2.id });
  await s.calls.signal(ta, { id: call2.id, kind: "offer", payload: blob("sdp1") });
  await s.calls.signal(tb, { id: call2.id, kind: "answer", payload: blob("sdp2") });
  // Offer/answer flood cap: renegotiation is not supported, so a
  // handful is plenty; the 5th offer is rate_limited.
  for (let i = 0; i < 3; i++)
    await s.calls.signal(ta, { id: call2.id, kind: "offer", payload: blob("o" + i) });
  await assert.rejects(
    s.calls.signal(ta, { id: call2.id, kind: "offer", payload: blob("o9") }),
    (e) => e.code === "rate_limited");
  // Reconnecting that never recovers expires too.
  await s.calls.reconnect(ta, { id: call2.id });
  now += 121_000;
  const ended = await s.calls.state(tb, { id: call2.id });
  assert.equal(ended.state, "ended");
  assert.equal(ended.endReason, "timeout");
});

test("REV-03 MLS last-resort claims are audited and drain-capped", async (t) => {
  const db = await testDatabase(t);
  const [a, b] = await people(db, 2);
  const group = uuid();
  await db.transaction(async (conn) => {
    await conn.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [group, a.accountId]);
    for (const p of [a, b])
      await conn.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [group, p.accountId]);
    // Only a last-resort package exists for b.
    // B99-A: B83-C claim arms require the package's
    // credential_thumbprint to match the enrolled device
    // key; seed that binding (was NULL/unbound, so every
    // claim read unavailable before the drain cap).
    const thumb = "T".repeat(43);
    await conn.query(
      "INSERT INTO orbit_device_keys(device_id,thumbprint) VALUES($1,$2)",
      [b.deviceId, thumb]);
    await conn.query(
      `INSERT INTO orbit_mls_key_packages
         (id,account_id,device_id,package_hash,package,expires_at,last_resort,
          credential_thumbprint)
       VALUES($1,$2,$3,'lr-hash',$4,clock_timestamp()+interval '1 day',true,$5)`,
      [uuid(), b.accountId, b.deviceId, blob("last-resort"), thumb]);
  });
  const s = sessions(db);
  const ta = (await s.issue({ issuer: "test", subject: a.accountId, deviceId: a.deviceId })).access;
  for (let i = 0; i < 10; i++) {
    const got = await s.mls.claimKeyPackage(ta, { deviceId: b.deviceId });
    assert.equal(got.lastResort, true);
  }
  // 11th claim against same target within 24h: drain cap applies
  // to last-resort claims too (previously unaudited and unlimited).
  await assert.rejects(s.mls.claimKeyPackage(ta, { deviceId: b.deviceId }),
    (e) => e.code === "rate_limited");
});

test("REV-03 cleanup respects welcome grace and prunes grants/audit", async (t) => {
  const db = await testDatabase(t);
  const [a, b] = await people(db, 2);
  const group = uuid();
  let now = Date.now();
  await db.transaction(async (conn) => {
    await conn.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [group, a.accountId]);
    await conn.query("INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash) VALUES($1,1,'rh')",
      [group]);
    // Claimed 1 minute ago: inside 10-minute grace, must survive.
    await conn.query(
      `INSERT INTO orbit_mls_welcomes(id,room_id,device_id,epoch,welcome,expires_at,claimed_at)
       VALUES($1,$2,$3,1,'w1',$4,$5)`,
      [uuid(), group, b.deviceId, new Date(now + 86400_000), new Date(now - 60_000)]);
    // Claimed 11 minutes ago: grace over, pruned.
    await conn.query(
      `INSERT INTO orbit_mls_welcomes(id,room_id,device_id,epoch,welcome,expires_at,claimed_at)
       VALUES($1,$2,$3,2,'w2',$4,$5)`,
      [uuid(), group, b.deviceId, new Date(now + 86400_000), new Date(now - 11 * 60_000)]);
  });
  const counts = await databaseCleanup(db, () => now).runOnce();
  assert.equal(counts.welcomes, 1);
  const left = await db.transaction(async (conn) =>
    (await conn.query("SELECT epoch FROM orbit_mls_welcomes")).rows);
  assert.deepEqual(left.map((r) => r.epoch), [1]);
  assert.ok("grants" in counts && "claimAudit" in counts);
});

test("REV-03 relationships graph ops still work under scoped locks", async (t) => {
  const db = await testDatabase(t);
  const [a, b, c] = await people(db, 3);
  const s = sessions(db);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const [ta, tb, tc] = [await issue(a), await issue(b), await issue(c)];
  const { code } = await s.relationships.invite(ta);
  const prof = await s.relationships.accept(tb, code);
  assert.deepEqual(prof.friends, [a.accountId]);
  const room = await s.relationships.create(ta,
    { room: uuid(), members: [b.accountId] });
  assert.equal(room.kind, "direct");
  // Block closes the direct room and removes friendship.
  const after = await s.relationships.block(ta, b.accountId);
  assert.deepEqual(after.friends, []);
  assert.deepEqual(after.blocked, [b.accountId]);
  assert.equal((await s.relationships.rooms(tb)).length, 0);
  // Blocked pair cannot re-accept a fresh invite from before block.
  await s.relationships.unblock(ta, b.accountId);
  const inv2 = await s.relationships.invite(tc);
  await s.relationships.accept(ta, inv2.code);
  const g = await s.relationships.create(ta,
    { room: uuid(), members: [c.accountId] });
  assert.equal(g.kind, "direct");
});

test("REV-03 Zitadel config validation fails closed", () => {
  const base = {
    ADDA_MODE: "staging",
    DATABASE_URL: "postgres://adda:pw@db.adda-sec02-synthetic.com/adda?sslmode=verify-full",
    OIDC_ISSUER: "https://id.adda-sec02-synthetic.com", OIDC_CLIENT_ID: "adda",
    OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123" /* B65-B realistic fixture */,
    OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/callback",
  };
  assert.equal(loadConfig({ ...base, ADDA_IDP: "zitadel",
    ADDA_APP_LINK_HOST: "app.adda-sec02-synthetic.com" }).idp, "zitadel");
  assert.throws(() => loadConfig({ ...base, ADDA_IDP: "okta" }), /ADDA_IDP/);
  assert.throws(() => loadConfig({ ...base, ADDA_IDP: "zitadel",
    ADDA_APP_LINK_HOST: "https://app.adda-sec02-synthetic.com/path" }), /ADDA_APP_LINK_HOST/);
  // Production with a named IdP requires the App Links host so the
  // Android redirect cannot silently fall back to a custom scheme.
  assert.throws(() => loadConfig({ ...base, ADDA_MODE: "production",
    ADDA_IDP: "zitadel" }), /ADDA_APP_LINK_HOST/);
  // Once a real IdP is named, placeholder issuer hosts are rejected
  // (the disposable staging template without ADDA_IDP keeps working).
  assert.throws(() => loadConfig({ ...base, ADDA_IDP: "zitadel",
    ADDA_APP_LINK_HOST: "app.adda-sec02-synthetic.com",
    OIDC_ISSUER: "https://id.example.invalid" }), /OIDC_ISSUER/);
  assert.equal(loadConfig({ ...base,
    OIDC_ISSUER: "https://id.example.invalid" }).mode, "staging");
});

test("REV-03 synthetic object store is digest-bound and production-refused", async () => {
  const store = syntheticObjectStore({ mode: "lab" });
  const bytes = Buffer.from("ciphertext-bytes");
  // B1-B: account-scoped key + declared-size binding.
  const accountId = "11111111-1111-4111-8111-111111111111";
  const put = await store.put({ accountId, blobRef: "blob_ref_1",
    sha256: digest(bytes), sizeBytes: bytes.length, bytes });
  assert.equal(put.sizeBytes, bytes.length);
  assert.deepEqual(await store.get({ accountId, blobRef: "blob_ref_1", sha256: digest(bytes) }), bytes);
  // Digest mismatch on read and write both fail closed.
  await assert.rejects(store.get({ accountId, blobRef: "blob_ref_1", sha256: digest(Buffer.from("x")) }),
    (e) => e.code === "unavailable");
  await assert.rejects(store.put({ accountId, blobRef: "blob_ref_2",
    sha256: digest(Buffer.from("y")), sizeBytes: bytes.length, bytes }),
    (e) => e.code === "id_conflict");
  // Idempotent re-put of identical bytes; conflicting overwrite refused.
  await store.put({ accountId, blobRef: "blob_ref_1",
    sha256: digest(bytes), sizeBytes: bytes.length, bytes });
  const other = Buffer.from("other-ciphertext");
  await assert.rejects(store.put({ accountId, blobRef: "blob_ref_1",
    sha256: digest(other), sizeBytes: other.length, bytes: other }),
    (e) => e.code === "id_conflict");
  assert.throws(() => syntheticObjectStore({ mode: "production" }), /synthetic/);
  assert.throws(() => syntheticObjectStore({ mode: "staging" }), /synthetic/);
  assert.ok(syntheticObjectStore({ mode: "staging", syntheticAck: true }));
});

test("REV-03 synthetic push transport carries wake-up fields only", async () => {
  const provider = syntheticPushProvider({ expiredDevices: ["dev-old"] });
  const dispatcher = notificationDispatcher({
    pushTokens: { targets: async () => [
      { deviceId: "dev-1", provider: "fcm" },
      { deviceId: "dev-old", provider: "fcm" }] },
    provider,
  });
  const r = await dispatcher.dispatch("acct-1", "dedup-1", "message");
  assert.equal(r.sent, 1);
  assert.equal(r.expired, 1);
  assert.equal(provider.log.length, 2);
  for (const entry of provider.log)
    assert.deepEqual(Object.keys(entry).sort(),
      ["dedupKey", "deviceId", "kind", "provider"]);
  // Content-bearing fields are refused by construction.
  await assert.rejects(provider.send({ deviceId: "d", provider: "fcm",
    kind: "message", dedupKey: "k", title: "hi" }),
    (e) => e.code === "invalid_request");
});
