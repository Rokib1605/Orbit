// B47-B F51 Sky Clock (f51_sky_clock, migration 044) + F47
// Focus Orbit (f47_focus_orbit, migration 045). Embedded PGlite
// only; no real-PG/device/push/two-phone claim, 0/56 promoted.
// Contract b6-c-contracts sections 1-2, build order F51 -> F47.
// No GPS/coordinate field anywhere; server never computes sunset
// (client calc, Muse 2); focus is own-only, no label, no
// friend-visible state, no scores/streaks.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { schemaVersion } from "../database.mjs";
import { databaseCleanup } from "../cleanup.mjs";

const code = (c) => (e) => e.code === c;
const F51 = ["sky_pref_set", "sky_pref_get"];
const F47 = ["focus_start", "focus_end", "focus_state"];
// 2026-12-28 10:00 Asia/Dhaka.
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const DAY = 86400_000;
const iso = (ms) => new Date(ms).toISOString();

async function fixture(t, sessionOptions = {}) {
  const db = await testDatabase(t);
  const [a, b, c] = [uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c].map((id) => [id, uuid()]));
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of [a, b, c]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
  });
  const s = sessions(db, () => now, sessionOptions);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C] = await Promise.all([a, b, c].map(issue));
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, c, A, B, C, rows, query, issue,
    setNow: (v) => { now = v; }, getNow: () => now };
}

test("flags: default off everywhere, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B) // +051 blind +052 interactive (B51-B) // +050 thoughts (B50-B) // +048 echo +049 wrapped (B49-B) // +046 pulse +047 jump index (B48-B)
  for (const [flag, ops] of [["f51_sky_clock", F51],
      ["f47_focus_orbit", F47]]) {
    assert.equal(parseFlags(`${flag}:on`).get(flag), true);
    for (const mode of ["lab", "staging", "production"])
      for (const ack of [false, true]) {
        const fl = featureFlags("", mode, ack);
        assert.equal(fl.enabled(flag), false, mode);
        for (const op of ops)
          assert.equal(fl.opEnabled(op), false, `${mode} ${op}`);
      }
    for (const op of ops) {
      assert.equal(featureFlags(`${flag}:on`, "lab", false)
        .opEnabled(op), true, op);
      assert.equal(featureFlags(`${flag}:on`, "staging", false)
        .opEnabled(op), false, op);
      assert.equal(featureFlags(`${flag}:on`, "staging", true)
        .opEnabled(op), true, op);
      for (const mode of ["production", "unknown"])
        assert.equal(featureFlags(`${flag}:on`, mode, true)
          .opEnabled(op), false, `${mode} ${op}`);
    }
    const staging = { ADDA_MODE: "staging",
      DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
      OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
      OIDC_CLIENT_SECRET: "y",
      OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
    assert.throws(() => loadConfig({ ...staging,
      ADDA_FLAGS: `${flag}:on` }),
      new RegExp(`${flag} in staging requires ADDA_SYNTHETIC_DATA=1`));
    assert.throws(() => loadConfig({ ...staging,
      ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
      ADDA_FLAGS: `${flag}:on` }), new RegExp(flag));
  }
});

test("F51 pref: default, set, override wins over zone change, explicit clear, own-only", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.s.sky.get(f.A),
    { zone: "Asia/Dhaka", overrideMinutes: null, version: 0,
      clientAt: null });
  const set1 = await f.s.sky.set(f.A, { zone: "sylhet",
    overrideMinutes: 30, clientAt: iso(NOW) });
  assert.deepEqual(set1, { zone: "sylhet", overrideMinutes: 30,
    version: 1, clientAt: iso(NOW) });
  // Zone change carrying the same override: override survives
  // (manual override always wins until explicitly cleared).
  const set2 = await f.s.sky.set(f.A, { zone: "khulna",
    overrideMinutes: 30, clientAt: iso(NOW + 60000) });
  assert.equal(set2.zone, "khulna");
  assert.equal(set2.overrideMinutes, 30);
  assert.equal(set2.version, 2);
  // Explicit clear back to computed.
  const set3 = await f.s.sky.set(f.A, { zone: "khulna",
    overrideMinutes: null, clientAt: iso(NOW + 120000) });
  assert.equal(set3.overrideMinutes, null);
  assert.equal(set3.version, 3);
  // Own-only: B still sees the default, no friend visibility.
  assert.deepEqual(await f.s.sky.get(f.B),
    { zone: "Asia/Dhaka", overrideMinutes: null, version: 0,
      clientAt: null });
  assert.equal(await f.rows("orbit_sky_prefs"), 1);
});

test("F51 validation/replay: closed zone, offset bounds, no coordinate field, monotonic clientAt, snapshot-once", async (t) => {
  const f = await fixture(t);
  const base = { zone: "dhaka", overrideMinutes: -120,
    clientAt: iso(NOW) };
  await f.s.sky.set(f.A, base);
  // Same clientAt + same value = idempotent replay, no bump.
  const replay = await f.s.sky.set(f.A, { ...base });
  assert.equal(replay.version, 1);
  // Same clientAt, different value = id_conflict.
  await assert.rejects(f.s.sky.set(f.A,
    { ...base, overrideMinutes: 0 }), code("id_conflict"));
  // Stale clientAt = id_conflict even with a new value.
  await assert.rejects(f.s.sky.set(f.A,
    { zone: "dhaka", overrideMinutes: 5,
      clientAt: iso(NOW - 60000) }), code("id_conflict"));
  // >5 min future = invalid_request; exactly +5 min is allowed.
  await assert.rejects(f.s.sky.set(f.A,
    { zone: "dhaka", overrideMinutes: 5,
      clientAt: iso(NOW + 5 * 60000 + 1000) }),
    code("invalid_request"));
  for (const bad of [
    { zone: "nowhere", overrideMinutes: 0, clientAt: iso(NOW + 1) },
    { zone: "dhaka", overrideMinutes: 121, clientAt: iso(NOW + 1) },
    { zone: "dhaka", overrideMinutes: -121, clientAt: iso(NOW + 1) },
    { zone: "dhaka", overrideMinutes: 1.5, clientAt: iso(NOW + 1) },
    { zone: "dhaka", overrideMinutes: "30", clientAt: iso(NOW + 1) },
    { zone: "dhaka", clientAt: iso(NOW + 1) },
    { zone: "dhaka", overrideMinutes: 0 },
    { zone: "dhaka", overrideMinutes: 0, clientAt: NOW },
    { zone: "dhaka", overrideMinutes: 0, clientAt: iso(NOW + 1),
      lat: 23.8 },
    { zone: "dhaka", overrideMinutes: 0, clientAt: iso(NOW + 1),
      lng: 90.4 },
  ]) await assert.rejects(f.s.sky.set(f.A, bad),
    code("invalid_request"), JSON.stringify(bad));
  // Getter flip: first read wins, stored value is the snapshot.
  let reads = 0;
  const flip = { zone: "rangpur", clientAt: iso(NOW + 60000),
    get overrideMinutes() { return reads++ === 0 ? 45 : 999; } };
  const flipped = await f.s.sky.set(f.A, flip);
  assert.equal(flipped.overrideMinutes, 45);
  assert.equal((await f.s.sky.get(f.A)).overrideMinutes, 45);
});

test("F47 session: start/state/end, replay, one active, own-only, expiry", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.s.focus.state(f.A),
    { active: false, session: null, endsAt: null, todayCount: 0,
      todayMinutes: 0, dailyLimit: { sessions: 6, minutes: 480 } });
  const clientId = uuid();
  const started = await f.s.focus.start(f.A,
    { clientId, minutes: 25 });
  assert.equal(started.duplicate, false);
  assert.equal(started.session.minutes, 25);
  assert.equal(started.session.startedAt, iso(NOW));
  assert.equal(started.session.endsAt, iso(NOW + 25 * 60000));
  assert.equal(started.session.endedAt, null);
  assert.equal(started.session.active, true);
  // Same-clientId replay returns the original, even later.
  f.setNow(NOW + 9 * 60000);
  const replay = await f.s.focus.start(f.A, { clientId, minutes: 25 });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.session.id, started.session.id);
  assert.equal(replay.session.startedAt, iso(NOW));
  // Same clientId, different minutes = id_conflict.
  await assert.rejects(f.s.focus.start(f.A,
    { clientId, minutes: 30 }), code("id_conflict"));
  // Second start while active = id_conflict.
  await assert.rejects(f.s.focus.start(f.A,
    { clientId: uuid(), minutes: 25 }), code("id_conflict"));
  const state = await f.s.focus.state(f.A);
  assert.equal(state.active, true);
  assert.equal(state.session, started.session.id);
  assert.equal(state.endsAt, iso(NOW + 25 * 60000));
  assert.equal(state.todayCount, 1);
  assert.equal(state.todayMinutes, 25);
  // Own-only: B sees no session; ending A's session is
  // indistinguishable from unknown.
  assert.equal((await f.s.focus.state(f.B)).active, false);
  await assert.rejects(f.s.focus.end(f.B,
    { session: started.session.id }), code("unavailable"));
  await assert.rejects(f.s.focus.end(f.A, { session: uuid() }),
    code("unavailable"));
  // End is idempotent and returns the session unchanged.
  const ended = await f.s.focus.end(f.A,
    { session: started.session.id });
  assert.equal(ended.endedAt, iso(NOW + 9 * 60000));
  assert.equal(ended.active, false);
  f.setNow(NOW + 12 * 60000);
  f.A = await f.issue(f.a); // access token lives 10 min
  const endedAgain = await f.s.focus.end(f.A,
    { session: started.session.id });
  assert.deepEqual(endedAgain, ended);
  // Replay after end still returns the original (no resurrection).
  const replay2 = await f.s.focus.start(f.A, { clientId, minutes: 25 });
  assert.equal(replay2.duplicate, true);
  assert.equal(replay2.session.endedAt, iso(NOW + 9 * 60000));
  // Expiry: a session past its server end is inactive in state
  // and ending it stamps endedAt at the planned end.
  const second = await f.s.focus.start(f.A,
    { clientId: uuid(), minutes: 5 });
  f.setNow(NOW + 30 * 60000);
  f.A = await f.issue(f.a);
  assert.equal((await f.s.focus.state(f.A)).active, false);
  const expiredEnd = await f.s.focus.end(f.A,
    { session: second.session.id });
  assert.equal(expiredEnd.endedAt, second.session.endsAt);
});

test("F47 limits: 6 sessions / 480 minutes per Dhaka day, server-counted, midnight reset, stale start refused", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 6; i++) {
    const s = await f.s.focus.start(f.A,
      { clientId: uuid(), minutes: 5 });
    await f.s.focus.end(f.A, { session: s.session.id });
  }
  await assert.rejects(f.s.focus.start(f.A,
    { clientId: uuid(), minutes: 5 }), code("rate_limited"));
  // Minutes cap on a fresh account: 240 + 240 fills the day.
  for (let i = 0; i < 2; i++) {
    const s = await f.s.focus.start(f.B,
      { clientId: uuid(), minutes: 240 });
    await f.s.focus.end(f.B, { session: s.session.id });
  }
  await assert.rejects(f.s.focus.start(f.B,
    { clientId: uuid(), minutes: 5 }), code("rate_limited"));
  // Validation: minutes bounds/integer, exact fields, no label.
  for (const bad of [
    { clientId: uuid(), minutes: 4 },
    { clientId: uuid(), minutes: 241 },
    { clientId: uuid(), minutes: 25.5 },
    { clientId: uuid(), minutes: "25" },
    { clientId: "nope", minutes: 25 },
    { minutes: 25 },
    { clientId: uuid(), minutes: 25, label: "study" },
  ]) await assert.rejects(f.s.focus.start(f.C, bad),
    code("invalid_request"), JSON.stringify(bad));
  // Stale queued start (>15 min old clientAt) refused, not
  // back-dated; future clientAt invalid; fresh clientAt starts
  // at server now, never at clientAt.
  await assert.rejects(f.s.focus.start(f.C,
    { clientId: uuid(), minutes: 25,
      clientAt: iso(NOW - 16 * 60000) }), code("id_conflict"));
  await assert.rejects(f.s.focus.start(f.C,
    { clientId: uuid(), minutes: 25,
      clientAt: iso(NOW + 6 * 60000) }), code("invalid_request"));
  const fresh = await f.s.focus.start(f.C,
    { clientId: uuid(), minutes: 25,
      clientAt: iso(NOW - 10 * 60000) });
  assert.equal(fresh.session.startedAt, iso(NOW));
  await f.s.focus.end(f.C, { session: fresh.session.id });
  // Session crossing Dhaka midnight counts to its start day;
  // next day the counters reset.
  const late = Date.UTC(2026, 11, 28, 17, 30); // 23:30 Dhaka
  f.setNow(late);
  f.C = await f.issue(f.c);
  const cross = await f.s.focus.start(f.C,
    { clientId: uuid(), minutes: 60 });
  assert.equal((await f.s.focus.state(f.C)).todayCount, 2);
  f.setNow(late + 61 * 60000); // 00:31 Dhaka next day, expired
  f.C = await f.issue(f.c);
  const nextDay = await f.s.focus.state(f.C);
  assert.equal(nextDay.active, false);
  assert.equal(nextDay.todayCount, 0);
  assert.equal(nextDay.todayMinutes, 0);
  const again = await f.s.focus.start(f.C,
    { clientId: uuid(), minutes: 25 });
  assert.equal(again.duplicate, false);
  assert.ok(cross.session.id !== again.session.id);
});

test("F47 quietCheck composition: focus suppresses synthetic dispatch without burning dedup; flag-off wiring does not", async (t) => {
  const f = await fixture(t,
    { f26Reminders: true, f47FocusOrbit: true });
  const started = await f.s.focus.start(f.A,
    { clientId: uuid(), minutes: 25 });
  const suppressed = await f.s.notifications.dispatch(
    f.a, "wake-1", "message");
  assert.deepEqual(suppressed, { sent: 0, quiet: true });
  await f.s.focus.end(f.A, { session: started.session.id });
  // Dedup key was not burned: same key dispatches again (no
  // push target registered, so targets:0, not duplicate/quiet).
  const after = await f.s.notifications.dispatch(
    f.a, "wake-1", "message");
  assert.deepEqual(after, { sent: 0, expired: 0, targets: 0 });
  // Without the exact-true wiring option, an active focus
  // session does not suppress (flag-off behaviour unchanged).
  const g = await fixture(t, { f26Reminders: true });
  await g.s.focus.start(g.A, { clientId: uuid(), minutes: 25 });
  assert.deepEqual(await g.s.notifications.dispatch(
    g.a, "wake-1", "message"),
    { sent: 0, expired: 0, targets: 0 });
});

test("rpc: flag-off uniform unavailable + zero writes; flag-on round-trip; exact fields", async (t) => {
  const f = await fixture(t);
  const call = (flags, access, op, data) =>
    rpc(f.s, flags)(access, { version: 1, op, data });
  const off = featureFlags("", "lab", false);
  for (const [op, data] of [
    ["sky_pref_set", { zone: "dhaka", overrideMinutes: 0,
      clientAt: iso(NOW) }],
    ["sky_pref_get", {}],
    ["focus_start", { clientId: uuid(), minutes: 25 }],
    ["focus_end", { session: uuid() }],
    ["focus_state", {}],
    // Malformed shape while off is still uniform unavailable.
    ["sky_pref_set", { lat: 1 }],
    ["focus_start", { label: "x" }],
  ]) {
    const r = await call(off, f.A, op, data);
    assert.equal(r.status, 403, op);
    assert.equal(r.body.error.code, "unavailable", op);
  }
  assert.equal(await f.rows("orbit_sky_prefs"), 0);
  assert.equal(await f.rows("orbit_focus_sessions"), 0);
  const on = featureFlags("f51_sky_clock:on,f47_focus_orbit:on",
    "lab", false);
  const skySet = await call(on, f.A, "sky_pref_set",
    { zone: "barishal", overrideMinutes: -15, clientAt: iso(NOW) });
  assert.equal(skySet.status, 200);
  assert.equal(skySet.body.result.overrideMinutes, -15);
  const skyGet = await call(on, f.A, "sky_pref_get", {});
  assert.equal(skyGet.body.result.zone, "barishal");
  const clientId = uuid();
  const start = await call(on, f.A, "focus_start",
    { clientId, minutes: 25 });
  assert.equal(start.status, 200);
  const state = await call(on, f.A, "focus_state", {});
  assert.equal(state.body.result.active, true);
  const end = await call(on, f.A, "focus_end",
    { session: start.body.result.session.id });
  assert.equal(end.status, 200);
  assert.equal(end.body.result.active, false);
  // Extra fields refused when on.
  for (const [op, data] of [
    ["sky_pref_set", { zone: "dhaka", overrideMinutes: 0,
      clientAt: iso(NOW + 60000), lat: 23.8 }],
    ["focus_start", { clientId: uuid(), minutes: 25,
      label: "study" }],
  ]) {
    const r = await call(on, f.A, op, data);
    assert.equal(r.status, 400, op);
    assert.equal(r.body.error.code, "invalid_request", op);
  }
});

test("privacy categories + cleanup: sky/focus counted wouldDelete, focus rows expire at 90d", async (t) => {
  const f = await fixture(t);
  await f.s.sky.set(f.A, { zone: "dhaka", overrideMinutes: 10,
    clientAt: iso(NOW) });
  const started = await f.s.focus.start(f.A,
    { clientId: uuid(), minutes: 25 });
  await f.s.focus.end(f.A, { session: started.session.id });
  const exp = await f.s.privacy.exportPreview(f.A);
  assert.equal(exp.categories.skyPref, 1);
  assert.equal(exp.categories.focusSessions, 1);
  assert.equal(Object.keys(exp.categories).length, 90) // +layers/vault (B63-B) // +B52-B // +echo/wrapped (B49-B);
  const manifest = await f.s.privacy.exportManifestPreview(f.A);
  const picked = manifest.sections.flatMap(
    (s) => Object.keys(s.counts));
  assert.deepEqual([...picked].sort(),
    Object.keys(exp.categories).sort());
  const del = await f.s.privacy.deletionPreview(f.A);
  assert.equal(del.wouldDelete.skyPref, 1);
  assert.equal(del.wouldDelete.focusSessions, 1);
  assert.equal(Object.keys(del.wouldDelete).length, 81) // +B52-B // +echo/wrapped (B49-B);
  // Cleanup: focus session older than 90 days deleted; sky
  // pref (own pref, no expiry) retained.
  await f.query(
    `UPDATE orbit_focus_sessions
     SET started_at=$1, ends_at=$2, ended_at=$2`,
    [new Date(NOW - 91 * DAY), new Date(NOW - 91 * DAY + 25 * 60000)]);
  const counts = await databaseCleanup(f.db, () => NOW).runOnce({});
  assert.equal(counts.focusSessionsExpired, 1);
  assert.equal(await f.rows("orbit_focus_sessions"), 0);
  assert.equal(await f.rows("orbit_sky_prefs"), 1);
});
