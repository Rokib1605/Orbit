// REV-02 regression tests: plaintext staging gate, refresh throttle
// keying, MLS stock/claim/roster/welcome guards, call signal quotas
// and poll cursor, attachment grant cap + blobRef redeem, scheduled
// dispatch without a user-token adapter. Embedded PGlite unless
// ORBIT_TEST_DATABASE_URL points at disposable local PostgreSQL.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { loadConfig } from "../config.mjs";
import { createNetworkServer } from "../http.mjs";

const blob = (n) => Buffer.from("synthetic-" + n).toString("base64url");
const deployed = (flags, extra = {}) => ({
  ADDA_MODE: "staging", ADDA_FLAGS: flags,
  DATABASE_URL: "postgres://adda@db.adda-sec02-synthetic.com/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://id.adda-sec02-synthetic.com", OIDC_CLIENT_ID: "adda",
  OIDC_CLIENT_SECRET: "x".repeat(32),
  OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/callback", ...extra,
});

test("REV-02 staging prototype opt-in requires synthetic-data ack", () => {
  assert.throws(() => loadConfig(deployed("b05:on")), /ADDA_SYNTHETIC_DATA/);
  assert.throws(() => loadConfig(deployed("b03:on")), /ADDA_SYNTHETIC_DATA/);
  assert.equal(loadConfig(deployed("b05:on",
    { ADDA_SYNTHETIC_DATA: "1" })).mode, "staging");
  assert.equal(loadConfig(deployed("")).mode, "staging");
});

test("REV-02 refresh throttle is per-token, not only per proxy IP", async () => {
  const fake = { rotate: async () => ({ access: "a", refresh: "r" }) };
  const app = createNetworkServer(fake);
  const { port } = await app.listen();
  const post = (refresh) => fetch(
    `http://127.0.0.1:${port}/v1/session/refresh`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ refresh }),
    }).then((r) => r.status);
  try {
    for (let i = 0; i < 30; i++) assert.equal(await post("1".repeat(43)), 200);
    assert.equal(await post("1".repeat(43)), 429);
    // A different user behind the same proxy address is unaffected.
    assert.equal(await post("2".repeat(43)), 200);
  } finally { await app.close(); }
});

test("REV-02 MLS, calls, attachments, scheduled guards", async (t) => {
  const db = await testDatabase(t);
  const people = [0, 1, 2].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const [a, b, c] = people;
  const group = uuid();
  await db.transaction(async (conn) => {
    for (const p of people) {
      await conn.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      await conn.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [p.deviceId, p.accountId]);
    }
    await conn.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [group, a.accountId]);
    for (const p of people)
      await conn.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [group, p.accountId]);
    const pair = a.accountId < b.accountId ? [a, b] : [b, a];
    await conn.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
      [pair[0].accountId, pair[1].accountId]);
  });
  let now = Date.now();
  const s = sessions(db, () => now);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const [ta, tb, tc] = await Promise.all(people.map(issue));

  // MLS stock cap: 100 held packages block further registration.
  await db.transaction(async (conn) => {
    for (let i = 0; i < 100; i++)
      await conn.query(
        `INSERT INTO orbit_mls_key_packages
           (id,account_id,device_id,package_hash,package,expires_at)
         VALUES($1,$2,$3,$4,$5,clock_timestamp()+interval '1 day')`,
        [uuid(), b.accountId, b.deviceId, "h" + i, blob("kp" + i)]);
  });
  await db.transaction(async (conn) => {
    await conn.query("INSERT INTO orbit_device_keys(device_id,thumbprint) VALUES($1,$2)",
      [b.deviceId, "T".repeat(43)]);
  });
  await assert.rejects(
    s.mls.registerKeyPackage(tb, { package: blob("extra"), ttlMinutes: 60,
      credentialThumbprint: "T".repeat(43) }),
    (e) => e.code === "rate_limited");
  // Claim own device is refused; claim-drain cap after 10 audited claims.
  await assert.rejects(s.mls.claimKeyPackage(tb, { deviceId: b.deviceId }),
    (e) => e.code === "unavailable");
  await db.transaction(async (conn) => {
    await conn.query(
      `UPDATE orbit_mls_key_packages SET consumed_at=clock_timestamp(),
         claimed_by_account=$1, claimed_by_device=$2
       WHERE id IN (SELECT id FROM orbit_mls_key_packages
                    WHERE device_id=$3 LIMIT 10)`,
      [a.accountId, a.deviceId, b.deviceId]);
  });
  await assert.rejects(s.mls.claimKeyPackage(ta, { deviceId: b.deviceId }),
    (e) => e.code === "rate_limited");

  // Roster: non-owner cannot remove another account's device; owner can.
  await s.mls.createGroup(ta, { room: group });
  await s.mls.commit(ta, { room: group, commitId: uuid(), epoch: 0,
    commit: blob("c0"), add: [
      { accountId: b.accountId, deviceId: b.deviceId },
      { accountId: c.accountId, deviceId: c.deviceId }] });
  await assert.rejects(s.mls.commit(tb, { room: group, commitId: uuid(),
    epoch: 1, commit: blob("evil"), remove: [c.deviceId] }),
    (e) => e.code === "unavailable");
  const afterRemove = await s.mls.commit(ta, { room: group,
    commitId: uuid(), epoch: 1, commit: blob("c1"), remove: [c.deviceId] });
  assert.equal(afterRemove.epoch, 2);

  // Welcome claim grace: same welcome redelivered within 10 minutes.
  const group2 = uuid();
  await db.transaction(async (conn) => {
    await conn.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [group2, a.accountId]);
    for (const p of [a, b])
      await conn.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [group2, p.accountId]);
  });
  await s.mls.createGroup(ta, { room: group2 });
  await s.mls.commit(ta, { room: group2, commitId: uuid(), epoch: 0,
    commit: blob("g2c0"),
    add: [{ accountId: b.accountId, deviceId: b.deviceId }] });
  await s.mls.queueWelcome(ta, { room: group2, deviceId: b.deviceId,
    epoch: 1, welcome: blob("welcome") });
  const w1 = await s.mls.claimWelcomes(tb);
  const w2 = await s.mls.claimWelcomes(tb);
  assert.equal(w1.length, 1);
  assert.deepEqual(w2.map((w) => w.id), w1.map((w) => w.id));

  // Call signals: poll cursor never skips; per-sender quota at 100.
  const call = await s.calls.invite(ta, { callee: b.accountId });
  await s.calls.accept(tb, { id: call.id });
  await s.calls.signal(ta, { id: call.id, kind: "offer", payload: blob("sdp") });
  for (let i = 0; i < 60; i++)
    await s.calls.signal(ta, { id: call.id, kind: "ice", payload: blob("ice" + i) });
  const page1 = await s.calls.signalPoll(tb, { id: call.id, after: 0 });
  assert.equal(page1.signals.length, 50);
  assert.equal(page1.next, page1.signals.at(-1).seq);
  const page2 = await s.calls.signalPoll(tb, { id: call.id, after: page1.next });
  assert.equal(page1.signals.length + page2.signals.length, 61);
  for (let i = 60; i < 99; i++)
    await s.calls.signal(ta, { id: call.id, kind: "ice", payload: blob("ice" + i) });
  await assert.rejects(
    s.calls.signal(ta, { id: call.id, kind: "ice", payload: blob("over") }),
    (e) => e.code === "rate_limited");
  await s.calls.hangup(ta, { id: call.id });

  // Attachment grants: cap 20 live per device; redeem returns blobRef.
  const digest = "A".repeat(43);
  const att = await s.attachments.reserve(ta, { room: group,
    blobRef: "blobref123", sizeBytes: 10, kind: "file", sha256: digest });
  await s.attachments.complete(ta, { id: att.id, sha256: digest });
  let firstGrant;
  for (let i = 0; i < 20; i++) {
    const g = await s.attachments.grant(ta, { id: att.id });
    firstGrant ??= g.grant;
  }
  await assert.rejects(s.attachments.grant(ta, { id: att.id }),
    (e) => e.code === "rate_limited");
  const redeemed = await s.attachments.redeemGrant(ta, { grant: firstGrant });
  assert.equal(redeemed.blobRef, "blobref123");
  assert.equal(redeemed.sha256, digest);

  // Scheduled dispatch via worker tick with no token adapter (the
  // deployed server path) sends exactly once.
  const job = await s.scheduled.schedule(ta, { room: group,
    clientId: uuid(), envelope: blob("later"),
    sendAt: new Date(now + 60_000).toISOString() });
  assert.equal(job.status, "pending");
  now += 61_000;
  const tick = await s.workers.runOnce({});
  assert.deepEqual(tick.scheduled.map((r) => r.status), ["sent"]);
  const tick2 = await s.workers.runOnce({});
  assert.deepEqual(tick2.scheduled, []);
  void tc;
});
