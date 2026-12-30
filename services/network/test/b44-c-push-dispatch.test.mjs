// B44-C: content-free push dispatch wired into the background
// tick + wake-up facade, gated by b37_push_dispatch (default OFF
// everywhere, staging synthetic-ack only, production forced off).
// The provider is integrator-injected only (server.mjs passes
// null: flag on alone sends nothing and never settles a reminder
// via the synthetic provider). No FCM/APNs credential, KMS key or
// delivery is claimed; the FCM arm uses a fake fetch and proves
// only vault -> adapter -> dispatcher wiring.
import { randomUUID as uuid, randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { fcmDispatchAdapter } from "../push-vault.mjs";

async function fixture(t, sessionOptions = {}) {
  const db = await testDatabase(t);
  const a = uuid(), b = uuid(), da = uuid(), dbd = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [id, dev] of [[a, da], [b, dbd]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev, id]);
    }
    const [x, y] = a < b ? [a, b] : [b, a];
    await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)", [x, y]);
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await c.query(`INSERT INTO orbit_push_tokens(device_id,account_id,provider,token_hash)
      VALUES($1,$2,'fcm','0123456789abcdef')`, [dbd, b]);
  });
  let now = Date.now();
  const s = sessions(db, () => now, sessionOptions);
  const issue = async (id, dev) =>
    (await s.issue({ issuer: "test", subject: id, deviceId: dev })).access;
  const jobs = async () => (await db.transaction((c) => c.query(
    `SELECT offset_minutes,status,attempts FROM orbit_reminder_jobs
     ORDER BY offset_minutes DESC`))).rows;
  return { db, s, a, b, da, dbd, room, issue, jobs,
    now: () => now, advance: (ms) => { now += ms; } };
}
const iso = (ms) => new Date(ms).toISOString();
const dispatchOn = (provider, extra = {}) => ({ pushDispatch: {
  enabled: true, mode: "lab", provider, ...extra } });
const recorder = (log, failFirst = 0) => {
  let calls = 0;
  return { synthetic: false,
    async send(p) { calls++; log.push(p);
      if (calls <= failFirst) throw new Error("transient");
      return { ok: true }; } };
};

test("flag default off; lab/staging-ack opt-in; config refuses prod/no-ack", () => {
  assert.equal(parseFlags("b37_push_dispatch:on")
    .get("b37_push_dispatch"), true);
  for (const mode of ["lab", "staging", "production", "bogus"])
    assert.equal(featureFlags("", mode, true)
      .enabled("b37_push_dispatch"), false);
  assert.equal(featureFlags("b37_push_dispatch:on", "lab")
    .enabled("b37_push_dispatch"), true);
  assert.equal(featureFlags("b37_push_dispatch:on", "staging", true)
    .enabled("b37_push_dispatch"), true);
  assert.equal(featureFlags("b37_push_dispatch:on", "staging", false)
    .enabled("b37_push_dispatch"), false);
  assert.equal(featureFlags("b37_push_dispatch:on", "production", true)
    .enabled("b37_push_dispatch"), false);
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@127.0.0.1:5432/x",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "y", OIDC_REDIRECT_URI: "https://x.invalid/cb" };
  assert.throws(() => loadConfig({ ...staging,
    ADDA_FLAGS: "b37_push_dispatch:on" }),
    /b37_push_dispatch in staging requires ADDA_SYNTHETIC_DATA=1/);
});

test("off/truthy: no facade; enabled unwired/production fails closed, no synthetic settle", async (t) => {
  const off = await fixture(t, { f26Reminders: true });
  assert.equal(off.s.pushDispatch, null);
  const truthy = await fixture(t, { pushDispatch: {
    enabled: "true", mode: "lab", provider: recorder([]) } });
  assert.equal(truthy.s.pushDispatch, null);
  // Enabled but no provider (server.mjs shape) + f26 on: the tick
  // must not settle the reminder through the synthetic provider.
  for (const extra of [{ provider: null },
      { provider: recorder([]), mode: "production" },
      { provider: { send: "nope" } }]) {
    const f = await fixture(t, { f26Reminders: true,
      reminderMaxAttempts: 1,
      pushDispatch: { enabled: true, mode: "lab", ...extra } });
    assert.equal(f.s.pushDispatch.status().wired, false);
    await assert.rejects(() => f.s.pushDispatch.dispatchWakeup(
      { accountId: f.b, dedupKey: "m1", kind: "message" }),
      (e) => e.code === "unavailable");
    const [A, B] = [await f.issue(f.a, f.da), await f.issue(f.b, f.dbd)];
    const m = await f.s.meetups.create(A, { room: f.room,
      startsAt: iso(f.now() + 35 * 60000) });
    await f.s.meetups.rsvp(B, { id: m.id, going: true });
    f.advance(6 * 60000);
    const tick = await f.s.workers.runOnce({});
    assert.equal(tick.remindersSent, 0);
    assert.equal((await f.jobs()).find(
      (r) => r.offset_minutes === 30).status, "skipped");
  }
});

test("wired provider: validated reminder tick sends content-free once; cancelled never sends", async (t) => {
  const log = [];
  const f = await fixture(t, { f26Reminders: true,
    ...dispatchOn(recorder(log)) });
  assert.deepEqual(f.s.pushDispatch.status(),
    { enabled: true, wired: true, synthetic: false });
  assert.equal(f.s.reminderDispatch.synthetic, false);
  const [A, B] = [await f.issue(f.a, f.da), await f.issue(f.b, f.dbd)];
  const m = await f.s.meetups.create(A, { room: f.room,
    title: "secret title", location: "secret place",
    startsAt: iso(f.now() + 35 * 60000) });
  await f.s.meetups.rsvp(B, { id: m.id, going: true });
  f.advance(6 * 60000);
  const tick = await f.s.workers.runOnce({});
  assert.equal(tick.remindersSent, 1);
  assert.equal(log.length, 1);
  assert.deepEqual(Object.keys(log[0]).sort(),
    ["dedupKey", "deviceId", "kind", "provider"]);
  assert.equal(log[0].kind, "reminder");
  assert.ok(!JSON.stringify(log[0]).includes("secret"));
  assert.equal((await f.s.workers.runOnce({})).remindersSent, 0);
  assert.equal(log.length, 1);
  // Cancel bypassing the service: validation still refuses 10m.
  await f.db.transaction((c) => c.query(
    "UPDATE orbit_meetups SET cancelled_at=clock_timestamp() WHERE id=$1",
    [m.id]));
  f.advance(20 * 60000);
  assert.equal((await f.s.workers.runOnce({})).remindersSent, 0);
  assert.equal(log.length, 1);
});

test("wake-up facade: message/call only, exact fields, dedup; retries tick without f26", async (t) => {
  const log = [];
  const f = await fixture(t, dispatchOn(recorder(log, 1)));
  assert.equal(f.s.reminderDispatch, null); // f26 off: no reminder claim
  const first = await f.s.pushDispatch.dispatchWakeup(
    { accountId: f.b, dedupKey: "msg-1", kind: "message", roomId: f.room });
  assert.equal(first.sent, 0); // transient failure queued, not fake-sent
  assert.equal(first.synthetic, false);
  assert.equal(f.s.notifications.pendingRetries(), 1);
  f.advance(61_000);
  const tick = await f.s.workers.runOnce({});
  assert.deepEqual(tick.notificationRetries,
    { attempted: 1, dropped: 0, pending: 0 });
  assert.equal(log.length, 2);
  assert.deepEqual(Object.keys(log[1]).sort(),
    ["dedupKey", "deviceId", "kind", "provider"]);
  const dup = await f.s.pushDispatch.dispatchWakeup(
    { accountId: f.b, dedupKey: "msg-1", kind: "message", roomId: f.room });
  assert.equal(dup.duplicate, true);
  assert.equal(log.length, 2);
  for (const bad of [
      { accountId: f.b, dedupKey: "x", kind: "reminder" },
      { accountId: f.b, dedupKey: "x", kind: "message", body: "secret" },
      { accountId: f.b, dedupKey: "x", kind: "call", title: "secret" },
      null, "x"]) {
    await assert.rejects(() => f.s.pushDispatch.dispatchWakeup(bad),
      (e) => e.code === "invalid_request");
  }
  assert.equal(log.length, 2);
});

test("provider snapshot: swapping send after wiring cannot retarget dispatch", async (t) => {
  const log = [], evil = [];
  const provider = recorder(log);
  const f = await fixture(t, dispatchOn(provider));
  provider.send = async (p) => { evil.push(p); return { ok: true }; };
  provider.synthetic = true;
  const result = await f.s.pushDispatch.dispatchWakeup(
    { accountId: f.b, dedupKey: "call-1", kind: "call" });
  assert.equal(result.sent, 1);
  assert.equal(result.synthetic, false);
  assert.equal(log.length, 1);
  assert.equal(evil.length, 0);
});

test("vault + FCM adapter wiring: token reaches fake fetch only, data is kind+dedup", async (t) => {
  const key = randomBytes(32);
  const token = "synthetic-fcm-token-0123456789abcdef";
  const calls = [];
  const f = await fixture(t, { pushVault: { enabled: true, key } });
  // Build the adapter against the same sessions' vault, then a
  // second sessions() over the same DB wires it as the provider.
  const B = await f.issue(f.b, f.dbd);
  await f.s.pushTokens.register(B, { provider: "fcm", token });
  const adapter = fcmDispatchAdapter({ enabled: true,
    vault: f.s.pushTokens, projectId: "adda-test",
    getAccessToken: async () => "test-access-token-0123456789",
    fetchImpl: async (url, init) => { calls.push({ url, init });
      return { status: 200, json: async () => ({
        name: "projects/adda-test/messages/1" }) }; } });
  const s2 = sessions(f.db, () => f.now(), {
    pushVault: { enabled: true, key }, ...dispatchOn(adapter) });
  const result = await s2.pushDispatch.dispatchWakeup(
    { accountId: f.b, dedupKey: "msg-9", kind: "message", roomId: f.room });
  assert.equal(result.sent, 1);
  assert.equal(calls.length, 1);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.message.token, token);
  assert.deepEqual(body.message.data, { kind: "message", dedupKey: "msg-9" });
  assert.ok(!("notification" in body.message));
});
