// REV-03 independent-review regression tests (IDs from
// workspace/adda-next/REV03-INDEPENDENT-REVIEW.md): X1 core gate,
// A5 flag differential, A6 fail-open registry, A13 lab/remote DB,
// A1 refresh flood, B3 unauthenticated bucket exhaustion, B2 trio
// history, A3 last-device revoke, C1 credential binding, C2 sender
// assert, B-F1 replay across roster change, B-F7 dedup per account.
// Embedded PGlite unless ORBIT_TEST_DATABASE_URL is disposable PG.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { featureFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { createNetworkServer } from "../http.mjs";
import { rpc } from "../rpc.mjs";
import { NetworkFailure } from "../delivery.mjs";
import { notificationDispatcher } from "../notifications.mjs";

const blob = (n) => Buffer.from("synthetic-" + n).toString("base64url");
const deployed = (extra = {}) => ({
  ADDA_MODE: "staging",
  DATABASE_URL: "postgres://adda:pw@db.adda-sec02-synthetic.com/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://id.adda-sec02-synthetic.com", OIDC_CLIENT_ID: "adda",
  OIDC_CLIENT_SECRET: "x".repeat(32),
  OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/callback", ...extra,
});

test("X1/A6 core ops gated by mode; unknown op/feature fail closed", () => {
  for (const op of ["send", "edit", "sync", "history", "sync_all", "inbox"])
    assert.equal(featureFlags("", "production").opEnabled(op), false, op);
  assert.equal(featureFlags("", "staging").opEnabled("send"), false);
  assert.equal(featureFlags("", "staging", true).opEnabled("send"), true);
  assert.equal(featureFlags("", "lab").opEnabled("send"), true);
  // Env can never enable core in production.
  assert.equal(featureFlags("core:on", "production", true).opEnabled("send"), false);
  assert.equal(featureFlags("", "production").enabled("zzz"), false);
  assert.equal(featureFlags("", "lab").opEnabled("no_such_op"), false);
  // Account/session ops are not content ops.
  assert.equal(featureFlags("", "production").opEnabled("devices"), true);
});

test("A5 malformed flag tokens rejected; config gate matches runtime", () => {
  assert.throws(() => featureFlags("b05:on:extra", "staging"), /ADDA_FLAGS/);
  assert.throws(() => loadConfig(deployed({ ADDA_FLAGS: "b05:on:extra" })),
    /ADDA_FLAGS|ADDA_SYNTHETIC_DATA/);
  assert.throws(() => loadConfig(deployed({ ADDA_FLAGS: "b05:on" })),
    /ADDA_SYNTHETIC_DATA/);
  assert.equal(loadConfig(deployed({ ADDA_FLAGS: "b05:on",
    ADDA_SYNTHETIC_DATA: "1" })).mode, "staging");
  assert.throws(() => loadConfig(deployed({ ADDA_FLAGS: "zzz:on" })), /ADDA_FLAGS/);
});

test("A13 lab refuses remote DB; deployed remote DB requires TLS", () => {
  assert.throws(() => loadConfig({ ADDA_MODE: "lab",
    DATABASE_URL: "postgres://adda:pw@db.adda-sec02-synthetic.com/adda?sslmode=verify-full" }), /lab/);
  assert.equal(loadConfig({ ADDA_MODE: "lab",
    DATABASE_URL: "postgres://adda:pw@127.0.0.1:54329/adda_staging" }).mode, "lab");
  assert.throws(() => loadConfig(deployed({
    DATABASE_URL: "postgres://adda:pw@db.adda-sec02-synthetic.com/adda?sslmode=disable" })),
    /sslmode/);
  assert.throws(() => loadConfig(deployed({ OIDC_CLIENT_SECRET: "short" })),
    /OIDC_CLIENT_SECRET/);
});

test("A1 garbage refresh flood does not block a valid refresh", async () => {
  const fake = { rotate: async (t) => {
    if (t !== "valid-refresh-token") throw new NetworkFailure("sign_in");
    return { access: "a", refresh: "r" };
  } };
  const app = createNetworkServer(fake);
  const { port } = await app.listen();
  const post = (refresh) => fetch(`http://127.0.0.1:${port}/v1/session/refresh`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ refresh }),
  }).then((r) => r.status);
  try {
    for (let i = 0; i < 700; i++) await post("garbage-" + i);
    assert.equal(await post("valid-refresh-token"), 200);
  } finally { await app.close(); }
});

test("B3 garbage-token flood does not lock out a fresh legit identity", async () => {
  const fake = {
    relationships: {}, delivery: { send: async () => ({ ok: true }) },
    scope: async (t) => {
      if (t === "legit") return { accountId: "acct", deviceId: "dev" };
      throw new NetworkFailure("sign_in");
    },
  };
  const handler = rpc(fake, featureFlags("", "lab"));
  const req = { version: 1, op: "send", data: {} };
  for (let i = 0; i < 10050; i++) await handler("garbage-" + i, req);
  const legit = await handler("legit", req);
  assert.equal(legit.status, 200);
});

async function trio(t) {
  const db = await testDatabase(t);
  const people = [0, 1, 2].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const group = uuid();
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [p.deviceId, p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [group, people[0].accountId]);
    for (const p of people)
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [group, p.accountId]);
  });
  const s = sessions(db);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const tokens = [];
  for (const p of people) tokens.push(await issue(p));
  return { db, people, group, s, tokens };
}

test("B2 trio member leaving keeps history readable for remaining two", async (t) => {
  const { people, group, s, tokens } = await trio(t);
  const sent = await s.delivery.send(tokens[0],
    { room: group, rev: 1, clientId: uuid(), envelope: blob("hello") });
  assert.equal(sent.duplicate, false);
  const left = await s.delivery.remove(tokens[2],
    { room: group, rev: 1, member: people[2].accountId });
  assert.equal(left.closed, false);
  const page = await s.delivery.history(tokens[1], { room: group });
  assert.equal(page.events.length, 1);
  const synced = await s.delivery.sync(tokens[0], { room: group, after: 0 });
  assert.equal(synced.events.length, 1);
});

test("B-F1 idempotent replay survives roster change", async (t) => {
  const { people, group, s, tokens } = await trio(t);
  const clientId = uuid();
  const first = await s.delivery.send(tokens[0],
    { room: group, rev: 1, clientId, envelope: blob("once") });
  await s.delivery.remove(tokens[2],
    { room: group, rev: 1, member: people[2].accountId });
  // Retry with the original rev (response was lost) and with new rev.
  const retryOld = await s.delivery.send(tokens[0],
    { room: group, rev: 1, clientId, envelope: blob("once") });
  assert.equal(retryOld.duplicate, true);
  assert.equal(retryOld.event.id, first.event.id);
  const retryNew = await s.delivery.send(tokens[0],
    { room: group, rev: 2, clientId, envelope: blob("once") });
  assert.equal(retryNew.duplicate, true);
  // A future/bogus revision the client cannot have seen is not a
  // lost-response retry: fail closed with roster_changed. The Dart
  // contract exercise (CI-only, ORBIT_DART_CONTRACT=1) asserts this
  // exact case (recovery.dart retries with rev 9 on a rev-1 room);
  // B-F1 replay-before-revision-check broke it in both CI jobs
  // while the local suite skipped the Dart test.
  await assert.rejects(s.delivery.send(tokens[0],
    { room: group, rev: 99, clientId, envelope: blob("once") }),
    (e) => e.code === "roster_changed");
});

test("A3 revoking the last active device is refused", async (t) => {
  const { db, people, s, tokens } = await trio(t);
  await assert.rejects(s.revokeDevice(tokens[0], people[0].deviceId),
    (e) => e.code === "last_device");
  // With a second active device, revoking one works; then the
  // remaining last device is protected again.
  const second = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [second, people[0].accountId]);
  });
  const revoked = await s.revokeDevice(tokens[0], second);
  assert.equal(revoked.id, second);
  await assert.rejects(s.revokeDevice(tokens[0], people[0].deviceId),
    (e) => e.code === "last_device");
});

test("C1/C2 key package requires bound thumbprint; claim returns binding; sender assert", async (t) => {
  const { db, people, group, s, tokens } = await trio(t);
  const thumb = "T".repeat(43);
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_device_keys(device_id,thumbprint) VALUES($1,$2)",
      [people[1].deviceId, thumb]);
  });
  await assert.rejects(s.mls.registerKeyPackage(tokens[1],
    { package: blob("kp"), ttlMinutes: 60 }),
    (e) => e.code === "invalid_request");
  await s.mls.registerKeyPackage(tokens[1],
    { package: blob("kp"), ttlMinutes: 60, credentialThumbprint: thumb });
  const claimed = await s.mls.claimKeyPackage(tokens[0],
    { deviceId: people[1].deviceId });
  assert.equal(claimed.credentialThumbprint, thumb);
  assert.equal(claimed.ciphersuite, 1);
  // C2: sender-bound assert inside a transaction.
  await s.mls.createGroup(tokens[0], { room: group });
  const ok = await db.transaction((conn) =>
    s.mls.assertSendAllowed(conn, group, 0, people[0].accountId, people[0].deviceId));
  assert.equal(ok.epoch, 0);
  await assert.rejects(db.transaction((conn) =>
    s.mls.assertSendAllowed(conn, group, 0, people[1].accountId, people[1].deviceId)),
    (e) => e.code === "unavailable");
});

test("B-F7 notification dedup is per account; mute does not burn key", async () => {
  const sentTo = [];
  const provider = { send: async ({ deviceId }) => { sentTo.push(deviceId); return { ok: true }; } };
  const targets = { targets: async (acct) => [{ deviceId: "dev-" + acct, provider: "fcm" }] };
  let muted = true;
  const database = { transaction: async (fn) => fn({ query: async () =>
    ({ rows: [{ mute_until: muted ? new Date(Date.now() + 60000) : null }] }) }) };
  const d = notificationDispatcher({ database, pushTokens: targets, provider });
  const room = uuid();
  assert.equal((await d.dispatch("a", "evt-1", "message", room)).muted, true);
  muted = false;
  // Same dedup key, different account: both must be notified.
  assert.equal((await d.dispatch("a", "evt-1", "message", room)).sent, 1);
  assert.equal((await d.dispatch("b", "evt-1", "message", room)).sent, 1);
  assert.equal((await d.dispatch("a", "evt-1", "message", room)).duplicate, true);
  assert.deepEqual(sentTo.sort(), ["dev-a", "dev-b"]);
});

test("CI regression: graph advisory locks key on account uuids, never the db client", async (t) => {
  // relationships.transaction() calls accounts(db,uid); uid-only
  // lambdas bound uid to the client object. PGlite coerced it and
  // locked a constant wrong key; real pg threw "Converting
  // circular structure to JSON" in lockAccounts (PR #7 server CI,
  // workers.test create). Capture lock params so embedded catches it.
  const raw = await testDatabase(t);
  const lockParams = [];
  const db = {
    transaction: (work) => raw.transaction(async (c) => work({
      query: (sql, params) => {
        if (typeof sql === "string" && sql.includes("246187102"))
          lockParams.push(params?.[0]);
        return c.query(sql, params);
      },
    })),
    close: () => raw.close(),
  };
  const a = uuid(), b = uuid(), da = uuid(), dbId = uuid();
  await raw.transaction(async (c) => {
    for (const [id, device] of [[a, da], [b, dbId]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [id, id]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [device, id]);
    }
  });
  const s = sessions(db);
  const ta = (await s.issue({ issuer: "test", subject: a, deviceId: da })).access;
  const tb = (await s.issue({ issuer: "test", subject: b, deviceId: dbId })).access;
  const stage = async (fn, expected) => {
    lockParams.length = 0;
    const result = await fn();
    assert.deepEqual([...lockParams].sort(), [...expected].sort());
    assert.ok(lockParams.every((v) => typeof v === "string"));
    return result;
  };
  const { code } = await stage(() => s.relationships.invite(ta), [a]);
  await stage(() => s.relationships.accept(tb, code), [a, b]);
  await stage(
    () => s.relationships.create(ta, { room: uuid(), members: [b] }), [a, b]);
  await stage(() => s.relationships.block(ta, b), [a, b]);
  await stage(() => s.relationships.unblock(ta, b), [a, b]);
});
