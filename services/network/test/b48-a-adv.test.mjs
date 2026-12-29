// B48-A adversarial on B47 union311: F51 sky / F47 focus
// (B47-B surfaces). Embedded PGlite only; flags off by
// default, 0/56 promoted, no production/push/device claim.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { focusOrbitService } from "../focus-orbit.mjs";

const code = (c) => (e) => e.code === c;
const NOW = Date.UTC(2026, 11, 28, 4, 0); // 10:00 Dhaka
const iso = (ms) => new Date(ms).toISOString();

async function fixture(t) {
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
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C] = await Promise.all([a, b, c].map(issue));
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  // Direct service whose resolve() advances the shared clock,
  // simulating auth/lock delay between receipt and processing.
  const delayedFocus = (advanceMs) => focusOrbitService(db,
    async () => { now += advanceMs; return { accountId: a }; },
    () => now);
  return { db, s, a, b, c, A, B, C, rows, query, delayedFocus,
    setNow: (v) => { now = v; }, getNow: () => now };
}

test("BA48-1 sky future clientAt does not poison later sets", async (t) => {
  const f = await fixture(t);
  // Device clock +5 min (inside the accepted skew): accepted,
  // but its future stamp must not poison the monotonic guard.
  const set1 = await f.s.sky.set(f.A, { zone: "sylhet",
    overrideMinutes: 30, clientAt: iso(NOW + 5 * 60000) });
  assert.equal(set1.version, 1);
  // A correct-clock device setting a minute later must win,
  // not id_conflict against the future stamp for 4 minutes.
  const set2 = await f.s.sky.set(f.A, { zone: "khulna",
    overrideMinutes: 10, clientAt: iso(NOW + 60000) });
  assert.equal(set2.zone, "khulna");
  assert.equal(set2.version, 2);
  // Replay of the future-stamped payload on a fresh account
  // stays idempotent (no version bump) after time passes.
  const first = await f.s.sky.set(f.B, { zone: "sylhet",
    overrideMinutes: 30, clientAt: iso(NOW + 5 * 60000) });
  f.setNow(NOW + 2 * 60000);
  const replay = await f.s.sky.set(f.B, { zone: "sylhet",
    overrideMinutes: 30, clientAt: iso(NOW + 5 * 60000) });
  assert.equal(replay.version, first.version);
});

test("BA48-2 focus start is timed at processing, not receipt", async (t) => {
  const f = await fixture(t);
  // Queued start received fresh (clientAt 10 min old) but only
  // processed 20 min later (auth/lock delay): at creation its
  // clientAt is 30 min stale, so it must refuse, not back-date
  // a session to receipt time.
  const delayed = f.delayedFocus(20 * 60000);
  await assert.rejects(delayed.start(f.a,
    { clientId: uuid(), minutes: 25,
      clientAt: iso(NOW - 10 * 60000) }), code("id_conflict"));
  assert.equal(await f.rows("orbit_focus_sessions"), 0);
  // A fresh start processed after the same delay starts at
  // processing time with its full duration ahead of it.
  const started = await delayed.start(f.a,
    { clientId: uuid(), minutes: 25 });
  assert.equal(started.session.startedAt, iso(NOW + 40 * 60000));
  assert.equal(started.session.endsAt, iso(NOW + 65 * 60000));
  assert.equal(started.session.active, true);
});

test("BA48-3 future-started focus session is not active/quiet", async (t) => {
  const f = await fixture(t);
  // Server clock stepped back after the row was written (or a
  // future-dated row): started_at is 10 min ahead of now.
  const id = uuid();
  await f.query(
    `INSERT INTO orbit_focus_sessions
       (id, account_id, client_id, minutes, started_at, ends_at)
     VALUES($1,$2,$3,25,$4,$5)`,
    [id, f.a, uuid(), new Date(NOW + 10 * 60000),
      new Date(NOW + 35 * 60000)]);
  const state = await f.s.focus.state(f.A);
  assert.equal(state.active, false);
  assert.equal(state.session, null);
  assert.deepEqual(await f.s.focus.quietInfo(f.a, NOW),
    { quiet: false, until: null });
  // Ending it must not stamp endedAt before it started.
  const ended = await f.s.focus.end(f.A, { session: id });
  assert.equal(ended.endedAt, iso(NOW + 10 * 60000));
  assert.equal(ended.active, false);
});

test("BA48-4 focus quietInfo fails closed on absurd clock", async (t) => {
  const f = await fixture(t);
  await f.s.focus.start(f.A, { clientId: uuid(), minutes: 25 });
  for (const bad of [1e20, -1e20, Number.NaN, Infinity])
    assert.deepEqual(await f.s.focus.quietInfo(f.a, bad),
      { quiet: true, until: null }, String(bad));
  // Sane clock still answers truthfully.
  const info = await f.s.focus.quietInfo(f.a, NOW);
  assert.equal(info.quiet, true);
  assert.equal(info.until, NOW + 25 * 60000);
});

test("BA48-5 focus end stamps processing time, not receipt", async (t) => {
  const f = await fixture(t);
  const started = await f.s.focus.start(f.A,
    { clientId: uuid(), minutes: 25 });
  // End received at NOW but processed at NOW+30, after the
  // planned end: expired-end rule stamps the planned end,
  // never a receipt time before it.
  const delayed = f.delayedFocus(30 * 60000);
  const ended = await delayed.end(f.a,
    { session: started.session.id });
  assert.equal(ended.endedAt, iso(NOW + 25 * 60000));
  assert.equal(ended.active, false);
});

test("BA48-6 focus state is read at processing time, not receipt", async (t) => {
  const f = await fixture(t);
  await f.s.focus.start(f.A, { clientId: uuid(), minutes: 25 });
  // State received at NOW, processed at NOW+30: the session
  // has expired by processing, so active must not come back
  // true with an endsAt already in the past.
  const delayed = f.delayedFocus(30 * 60000);
  const state = await delayed.state(f.a);
  assert.equal(state.active, false);
  assert.equal(state.session, null);
  assert.equal(state.endsAt, null);
});
