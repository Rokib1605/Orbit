// REV-06 piece C regression tests for overlay fixes (BD-1..3, CFG-1/3/5/7,
// CL-1/2/4, PO-1, SE-2, ID-1/2). Embedded PGlite unless
// ORBIT_TEST_DATABASE_URL is disposable local PostgreSQL.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { databaseCleanup } from "../cleanup.mjs";
import { loadConfig } from "../config.mjs";
import { featureFlags } from "../flags.mjs";
import { sessions } from "../sessions.mjs";
import { assertDrillAllowed, pgChildEnv, DRILL_ACK } from "../../../scripts/backup-drill.mjs";
import { provider } from "../../identity/provider.mjs";

const DAY = 86400_000;
const ago = (d) => new Date(Date.now() - d * DAY);
const q = async (db, sql, p = []) =>
  (await db.transaction((c) => c.query(sql, p))).rows;

test("REV-06 BD: drill refuses redirecting query params; child env scrubbed", () => {
  const ack = { ADDA_BACKUP_DRILL_ACK: DRILL_ACK };
  for (const url of [
    "postgres://u@127.0.0.1:5432/adda?host=db.adda-sec02-synthetic.com",
    "postgres://u@127.0.0.1:5432/adda?hostaddr=203.0.113.9",
    "postgres://u@127.0.0.1:5432/adda?service=prod",
    "postgres://u@127.0.0.1:5432/adda#frag",
  ]) assert.throws(() => assertDrillAllowed({ ...ack, DATABASE_URL: url }), /refused/, url);
  assert.equal(assertDrillAllowed({ ...ack, DATABASE_URL: "postgres://u@127.0.0.1:5432/adda" }).schema, "public");
  process.env.PGHOSTADDR = "203.0.113.9";
  process.env.OIDC_CLIENT_SECRET = "must-not-leak";
  try {
    const env = pgChildEnv(new URL("postgres://u@127.0.0.1:5432/adda"));
    assert.equal(env.PGHOST, "127.0.0.1");
    assert.equal(env.PGHOSTADDR, undefined);
    assert.equal(env.OIDC_CLIENT_SECRET, undefined);
  } finally {
    delete process.env.PGHOSTADDR; delete process.env.OIDC_CLIENT_SECRET;
  }
});

test("REV-06 CFG: placeholder issuer / blank secret / options param refused; mode typo fails closed", () => {
  const base = {
    ADDA_MODE: "production",
    DATABASE_URL: "postgres://u:p@db.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full",
    OIDC_ISSUER: "https://id.adda-sec02-synthetic.com", OIDC_CLIENT_ID: "adda",
    OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123",
    OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/callback",
    // SEC-02 G2 fixture repoint: production pins App Links host.
    ADDA_APP_LINK_HOST: "app.adda-sec02-synthetic.com",
  };
  assert.throws(() => loadConfig({ ...base, OIDC_ISSUER: "https://orbit.invalid" }), /real issuer/);
  assert.throws(() => loadConfig({ ...base, OIDC_ISSUER: "https://127.0.0.1:8443" }), /real issuer/);
  assert.throws(() => loadConfig({ ...base, OIDC_CLIENT_SECRET: " ".repeat(16) }), /at least 16/);
  assert.throws(() => loadConfig({ ...base, OIDC_CLIENT_ID: "  " }), /CLIENT_ID/);
  assert.throws(() => loadConfig({ ...base,
    DATABASE_URL: "postgres://u:p@db.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full&options=-c%20x%3D1" }),
    /DATABASE_URL/);
  assert.equal(loadConfig(base).mode, "production");
  const typo = featureFlags("b05:on", "Production", false);
  assert.equal(typo.enabled("b05"), false);
  assert.equal(typo.opEnabled("poll_create"), false);
  assert.equal(typo.opEnabled("send"), false);
});

test("REV-06 ID: fixture refused in deployed mode; malformed issuer is config error", async () => {
  await assert.rejects(provider(true, { ADDA_MODE: "production" }),
    (e) => e.code === "fixture_refused_in_deployed_mode" || /fixture/.test(e.message ?? ""));
  await assert.rejects(provider(false, {
    OIDC_ISSUER: "not a url", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "y".repeat(20),
  }), (e) => !(e instanceof TypeError));
});

// B20-A pin fix (AO1): a still-open poll (closes_at/closed_at
// NULL) is never minimized however old created_at is; the
// pre-AO1 pin asserted the defective minimization. Closed-old
// minimization remains pinned by b19-b-adv AO1 + rev07-a.
test("REV-06 CL: open old poll kept, votes kept, rsvps dropped, recent-ended session kept", async (t) => {
  const db = await testDatabase(t);
  const a = uuid(), d = uuid(), room = uuid();
  const pollOpenOld = uuid(), meetOld = uuid(), sid = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [d, a]);
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [room, a]);
    await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, a]);
    await c.query(`INSERT INTO orbit_polls(id,room_id,creator,question,options,revision,created_at)
      VALUES($1,$2,$3,'Secret open?','["x","y"]',1,$4)`, [pollOpenOld, room, a, ago(400)]);
    await c.query("INSERT INTO orbit_poll_votes VALUES($1,$2,1)", [pollOpenOld, a]);
    await c.query(`INSERT INTO orbit_meetups(id,room_id,starts_at,created_by,title,location,revision)
      VALUES($1,$2,$3,$4,'Old','Place',1)`, [meetOld, room, ago(200), a]);
    await c.query("INSERT INTO orbit_meetup_rsvps(meetup_id,account_id,going) VALUES($1,$2,true)", [meetOld, a]);
    await c.query(`INSERT INTO orbit_sessions(id,account_id,device_id,access_until,expires_at,ended_at)
      VALUES($1,$2,$3,$4,$4,$5)`, [sid, a, d, ago(40), ago(1)]);
  });
  const counts = await databaseCleanup(db).runOnce();
  assert.equal(counts.pollsMinimized, 0);
  assert.equal(counts.pollVotes, 0);
  assert.equal(counts.meetupRsvps, 1);
  assert.equal((await q(db, "SELECT question FROM orbit_polls WHERE id=$1", [pollOpenOld]))[0].question, "Secret open?");
  assert.equal((await q(db, "SELECT * FROM orbit_poll_votes")).length, 1);
  assert.equal((await q(db, "SELECT * FROM orbit_meetup_rsvps")).length, 0);
  assert.equal((await q(db, "SELECT id FROM orbit_sessions WHERE id=$1", [sid])).length, 1);
});

test("REV-06 PO/SE: convert reports cancelledAt; logout keeps push with live sibling session", async (t) => {
  const db = await testDatabase(t);
  const a = uuid(), d = uuid(), room = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [d, a]);
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [room, a]);
    await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, a]);
  });
  const s = sessions(db);
  const first = await s.issue({ issuer: "test", subject: a, deviceId: d });
  const poll = uuid();
  await s.polls.create(first.access, { poll, room, rev: 1, question: "Go?", options: ["yes", "no"] });
  await s.polls.vote(first.access, { poll, option: 0 });
  await s.polls.close(first.access, { poll });
  const startsAt = Date.now() + DAY;
  const conv = await s.polls.convert(first.access, { poll, option: 0, startsAt });
  assert.equal(conv.cancelledAt, null);
  await db.transaction((c) => c.query(
    "UPDATE orbit_meetups SET cancelled_at=now() WHERE id=$1", [conv.id]));
  const again = await s.polls.convert(first.access, { poll, option: 0, startsAt });
  assert.ok(again.cancelledAt, "cancelled meetup reported as cancelled");
  const second = await s.issue({ issuer: "test", subject: a, deviceId: d });
  await db.transaction((c) => c.query(
    `INSERT INTO orbit_push_tokens(device_id,account_id,provider,token_hash)
     VALUES($1,$2,'fcm','hash-xxxxxxxxxxxx')`, [d, a]));
  await s.logout(first.access);
  assert.equal((await q(db, "SELECT * FROM orbit_push_tokens")).length, 1);
  await s.logout(second.access);
  assert.equal((await q(db, "SELECT * FROM orbit_push_tokens")).length, 0);
});
