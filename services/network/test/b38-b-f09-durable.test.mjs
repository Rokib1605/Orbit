// B38-B IQ-06/F09 durable availability (flag
// f09_durable_availability, default OFF). Embedded PGlite only;
// no real-PG/device/push claim, 0/56 promoted.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { dhakaMinutes } from "../availability.mjs";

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
  const make = (opts = sessionOptions) => sessions(db, () => now, opts);
  const s = make();
  const issue = async (svc, id, dev) =>
    (await svc.issue({ issuer: "test", subject: id, deviceId: dev })).access;
  return { db, s, make, a, b, da, dbd, room, issue,
    now: () => now, advance: (ms) => { now += ms; } };
}
const code = (c) => (e) => e.code === c;

test("f09_durable_availability flag: default off, staging ack only, production forced off + startup-refused", () => {
  assert.equal(parseFlags("f09_durable_availability:on")
    .get("f09_durable_availability"), true);
  for (const mode of ["lab", "staging", "production"])
    assert.equal(featureFlags("", mode, true)
      .enabled("f09_durable_availability"), false);
  assert.equal(featureFlags("f09_durable_availability:on", "lab", false)
    .enabled("f09_durable_availability"), true);
  assert.equal(featureFlags("f09_durable_availability:on", "staging", false)
    .enabled("f09_durable_availability"), false);
  assert.equal(featureFlags("f09_durable_availability:on", "staging", true)
    .enabled("f09_durable_availability"), true);
  for (const mode of ["production", "unknown"])
    assert.equal(featureFlags("f09_durable_availability:on", mode, true)
      .enabled("f09_durable_availability"), false);
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@127.0.0.1:5432/adda",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "0123456789abcdef",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  assert.throws(() => loadConfig({ ...staging,
    ADDA_FLAGS: "f09_durable_availability:on" }),
    /f09_durable_availability in staging requires ADDA_SYNTHETIC_DATA=1/);
});

test("durable set survives restart: friends view, quiet masking, version, block hides", async (t) => {
  const f = await fixture(t, { durableAvailability: true });
  assert.equal(f.s.availability.durable, true);
  assert.equal(f.s.availability.processLocal, false);
  const [A, B] = [await f.issue(f.s, f.a, f.da),
    await f.issue(f.s, f.b, f.dbd)];
  const startMin = (dhakaMinutes(f.now()) + 1430) % 1440;
  const endMin = (dhakaMinutes(f.now()) + 30) % 1440;
  const set = await f.s.availability.set(B, { status: "busy",
    ttlMinutes: 120, quietStart: startMin, quietEnd: endMin,
    clientAt: f.now() });
  assert.equal(set.version, 1);
  // Restart: a fresh sessions instance over the same database.
  const s2 = f.make();
  const A2 = await f.issue(s2, f.a, f.da);
  const friends = await s2.availability.friends(A2);
  assert.equal(friends.length, 1);
  assert.equal(friends[0].id, f.b);
  assert.equal(friends[0].status, "quiet"); // masked by window
  assert.deepEqual(Object.keys(friends[0]).sort(),
    ["expiresAt", "id", "status"]); // no version/clientAt leak
  const quiet = await s2.availability.quietInfo(f.b, f.now());
  assert.equal(quiet.quiet, true);
  assert.ok(quiet.until > f.now());
  assert.equal(await s2.availability.versionOf(f.b), 1);
  await f.db.transaction((c) => c.query(
    "INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)", [f.a, f.b]));
  assert.deepEqual(await s2.availability.friends(A2), []);
  void A;
});

test("default stays process-local; truthy non-boolean never enables durable", async (t) => {
  const f = await fixture(t, { durableAvailability: "yes" });
  assert.equal(f.s.availability.processLocal, true);
  assert.equal(f.s.availability.durable, false);
  const B = await f.issue(f.s, f.b, f.dbd);
  await f.s.availability.set(B, { status: "away", ttlMinutes: 60 });
  const rows = await f.db.transaction((c) => c.query(
    "SELECT count(*)::int AS n FROM orbit_availability"));
  assert.equal(rows.rows[0].n, 0);
});

test("clientAt replay guard + desired-state retry hold across restart", async (t) => {
  const f = await fixture(t, { durableAvailability: true });
  const B = await f.issue(f.s, f.b, f.dbd);
  const t0 = f.now();
  const first = await f.s.availability.set(B,
    { status: "available", ttlMinutes: 60, clientAt: t0 });
  const retry = await f.s.availability.set(B,
    { status: "available", ttlMinutes: 60, clientAt: t0 });
  assert.equal(retry.version, first.version);
  assert.equal(+retry.expiresAt, +first.expiresAt);
  await assert.rejects(f.s.availability.set(B,
    { status: "busy", ttlMinutes: 60, clientAt: t0 }), code("id_conflict"));
  f.advance(1000);
  const cleared = await f.s.availability.clear(B, { clientAt: f.now() });
  assert.ok(cleared.version > first.version);
  const s2 = f.make();
  const B2 = await f.issue(s2, f.b, f.dbd);
  // Stale queued set from before the clear cannot resurrect.
  await assert.rejects(s2.availability.set(B2,
    { status: "available", ttlMinutes: 60, clientAt: t0 }),
    code("id_conflict"));
  // Stale clear replay is a no-op (version untouched).
  const again = await s2.availability.clear(B2, { clientAt: t0 });
  assert.equal(again.version, cleared.version);
  // A genuinely newer set applies.
  f.advance(1000);
  const fresh = await s2.availability.set(B2,
    { status: "away", ttlMinutes: 30, clientAt: f.now() });
  assert.ok(fresh.version > cleared.version);
});

test("expiry materializes tombstone; sweep purges after horizon; future-dated row never suppresses", async (t) => {
  const f = await fixture(t, { durableAvailability: true });
  const [A, B] = [await f.issue(f.s, f.a, f.da),
    await f.issue(f.s, f.b, f.dbd)];
  const t0 = f.now();
  await f.s.availability.set(B,
    { status: "quiet", ttlMinutes: 5, clientAt: t0 });
  f.advance(6 * 60000);
  assert.deepEqual(await f.s.availability.friends(A), []);
  assert.equal((await f.s.availability.quietInfo(f.b, f.now())).quiet,
    false);
  // Queued pre-expiry set still cannot resurrect after expiry.
  await assert.rejects(f.s.availability.set(B,
    { status: "quiet", ttlMinutes: 5, clientAt: t0 + 1000 }),
    code("id_conflict"));
  f.advance(25 * 3600_000);
  assert.equal(await f.s.availability.sweep(f.now()), 0);
  assert.equal(await f.s.availability.versionOf(f.b), 0); // row purged
  const A2 = await f.issue(f.s, f.a, f.da); // session aged out
  // Stepped-clock row: expiry years out reads dead everywhere.
  await f.db.transaction((c) => c.query(
    `INSERT INTO orbit_availability(account_id,status,expires_at,version)
     VALUES($1,'quiet',$2,7)`,
    [f.b, new Date(f.now() + 10 * 365 * 86400_000)]));
  assert.deepEqual(await f.s.availability.friends(A2), []);
  assert.equal((await f.s.availability.quietInfo(f.b, f.now())).quiet,
    false);
  assert.equal((await f.s.availability.quietInfo("nope", f.now())).quiet,
    true); // malformed account fails closed for dispatch
  assert.equal((await f.s.availability.quietInfo(f.b, NaN)).quiet, true);
});

test("logout_all clears durable status and tombstones; other live session keeps it", async (t) => {
  const f = await fixture(t, { durableAvailability: true });
  const B = await f.issue(f.s, f.b, f.dbd);
  await f.s.availability.set(B, { status: "busy", ttlMinutes: 120 });
  const B2 = await f.issue(f.s, f.b, f.dbd);
  await f.s.logout(B); // B2 session still live
  assert.equal((await f.s.availability.quietInfo(f.b, f.now())).quiet,
    false);
  const A = await f.issue(f.s, f.a, f.da);
  assert.equal((await f.s.availability.friends(A))[0]?.status, "busy");
  await f.s.logoutAll(B2);
  assert.deepEqual(await f.s.availability.friends(A), []);
  const B3 = await f.issue(f.s, f.b, f.dbd);
  await assert.rejects(f.s.availability.set(B3,
    { status: "busy", ttlMinutes: 60, clientAt: f.now() - 1000 }),
    code("id_conflict"));
});

test("privacy preview counts the durable row; deletion would remove it", async (t) => {
  const f = await fixture(t, { durableAvailability: true });
  const B = await f.issue(f.s, f.b, f.dbd);
  assert.equal((await f.s.privacy.exportPreview(B))
    .categories.availability, 0);
  await f.s.availability.set(B, { status: "away", ttlMinutes: 60 });
  assert.equal((await f.s.privacy.exportPreview(B))
    .categories.availability, 1);
  assert.equal((await f.s.privacy.deletionPreview(B))
    .wouldDelete.availability, 1);
});

test("durable quiet defers F26 reminder dispatch (synthetic provider)", async (t) => {
  const log = [];
  const provider = { synthetic: true,
    async send(p) { log.push(p); return { ok: true }; } };
  const f = await fixture(t, { f26Reminders: true,
    durableAvailability: true, reminderProvider: provider });
  const [A, B] = [await f.issue(f.s, f.a, f.da),
    await f.issue(f.s, f.b, f.dbd)];
  const m = await f.s.meetups.create(A, { room: f.room,
    startsAt: new Date(f.now() + 35 * 60000).toISOString() });
  await f.s.meetups.rsvp(B, { id: m.id, going: true });
  const dispatchAt = f.now() + 6 * 60000;
  await f.s.availability.set(B, { status: "available", ttlMinutes: 120,
    quietStart: (dhakaMinutes(dispatchAt) + 1430) % 1440,
    quietEnd: (dhakaMinutes(dispatchAt) + 5) % 1440 });
  f.advance(6 * 60000);
  const tick = await f.s.workers.runOnce({});
  assert.equal(tick.remindersSent, 0);
  assert.equal(tick.remindersDeferred, 1);
  assert.equal(log.length, 0);
  f.advance(6 * 60000);
  const tick2 = await f.s.workers.runOnce({});
  assert.equal(tick2.remindersSent, 1);
  assert.equal(log.length, 1);
});
