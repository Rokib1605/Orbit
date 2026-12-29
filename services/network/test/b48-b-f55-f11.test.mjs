// B48-B F55 Pulse (f55_pulse, migration 046) + F11 Message
// Time Travel (p3_memory reuse, migration 047 index). Embedded
// PGlite only; no real-PG/device/push/two-phone claim, 0/56
// promoted. Contract b6-c-contracts sections 3+6, build order
// F55 -> F11. Pulse is a self-declared tap only: no free text,
// score, streak, count-of-who-didn't, or mood/health inference.
// Jump inherits history's membership/floor/redaction exactly
// and returns lab plaintext-labelled envelopes like history.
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
const F55 = ["pulse_opt_in_set", "pulse_send", "pulse_today"];
const env = (s) => Buffer.from(s).toString("base64url");
// 2026-12-28 10:00 Asia/Dhaka.
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const DAY = 86400_000;
const iso = (ms) => new Date(ms).toISOString();
const pair = (x, y) => (x < y ? [x, y] : [y, x]);

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b, c, d] = [uuid(), uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c, d].map((id) => [id, uuid()]));
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of [a, b, c, d]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    // a-b and a-d friends; c is a stranger to a.
    for (const [x, y] of [[a, b], [a, d]])
      await q.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
        pair(x, y));
  });
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C, D] = await Promise.all([a, b, c, d].map(issue));
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, c, d, A, B, C, D, rows, query, issue,
    setNow: (v) => { now = v; } };
}

test("flags: f55_pulse + p3_memory/history_jump default off, lab/staging-ack opt-in, production forced off + startup-refused; jump also needs core", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B) // +051 blind +052 interactive (B51-B) // +050 thoughts (B50-B) // +048 echo +049 wrapped (B49-B)
  for (const [flag, ops] of [["f55_pulse", F55],
      ["p3_memory", ["history_jump"]]]) {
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
  // F11 inherits the core gate: p3_memory on but core off (or
  // staging without ack) never widens history access.
  assert.equal(featureFlags("p3_memory:on,core:off", "lab", false)
    .opEnabled("history_jump"), false);
  assert.equal(featureFlags("core:off", "lab", false)
    .opEnabled("history"), false);
});

test("F55 opt-in/send/today: audience is opted-in current friends only, one per Dhaka day, replay idempotent", async (t) => {
  const f = await fixture(t);
  // Default opted out: send refused unavailable, today empty.
  await assert.rejects(f.s.pulse.send(f.A,
    { clientId: uuid(), kind: "here" }), code("unavailable"));
  assert.deepEqual(await f.s.pulse.today(f.A),
    { date: "2026-12-28", optedIn: false, own: null, received: [] });
  assert.deepEqual(await f.s.pulse.optInSet(f.A, { on: true }),
    { optedIn: true });
  await f.s.pulse.optInSet(f.B, { on: true });
  await f.s.pulse.optInSet(f.C, { on: true });
  const clientId = uuid();
  const sent = await f.s.pulse.send(f.A, { clientId, kind: "here" });
  assert.deepEqual(sent, { date: "2026-12-28", kind: "here",
    clientId, duplicate: false });
  await f.s.pulse.send(f.B,
    { clientId: uuid(), kind: "thinking_of_you" });
  await f.s.pulse.send(f.C, { clientId: uuid(), kind: "busy_today" });
  // A receives B (friend) but never C (stranger); no timestamps,
  // no count of who did not pulse (d is absent, uncounted).
  const today = await f.s.pulse.today(f.A);
  assert.equal(today.optedIn, true);
  assert.deepEqual(today.own, { kind: "here", clientId });
  assert.deepEqual(today.received,
    [{ from: f.b, kind: "thinking_of_you" }]);
  // Same-clientId replay returns the original; different kind
  // on the same clientId conflicts; a second distinct send the
  // same Dhaka day is rate_limited (even the same kind).
  assert.deepEqual(await f.s.pulse.send(f.A,
    { clientId, kind: "here" }), { ...sent, duplicate: true });
  await assert.rejects(f.s.pulse.send(f.A,
    { clientId, kind: "busy_today" }), code("id_conflict"));
  await assert.rejects(f.s.pulse.send(f.A,
    { clientId: uuid(), kind: "here" }), code("rate_limited"));
  assert.equal(await f.rows("orbit_pulses"), 3);
  // Validation: closed enum, exact fields, no free text/score.
  for (const bad of [
    { clientId: uuid(), kind: "great" },
    { clientId: uuid(), kind: "here", text: "hi" },
    { clientId: uuid(), kind: "here", score: 9 },
    { clientId: "nope", kind: "here" },
    { kind: "here" },
    { clientId: uuid() },
  ]) await assert.rejects(f.s.pulse.send(f.D, bad),
    code("invalid_request"), JSON.stringify(bad));
  for (const bad of [{ on: "yes" }, {}, { on: true, extra: 1 }])
    await assert.rejects(f.s.pulse.optInSet(f.D, bad),
      code("invalid_request"), JSON.stringify(bad));
  // Getter flip: first read wins (snapshot-once).
  await f.s.pulse.optInSet(f.D, { on: true });
  let reads = 0;
  const flip = { clientId: uuid(),
    get kind() { return reads++ === 0 ? "here" : "busy_today"; } };
  assert.equal((await f.s.pulse.send(f.D, flip)).kind, "here");
});

test("F55 revoke/block/unfriend: pulse disappears from receivers, absence never an error oracle", async (t) => {
  const f = await fixture(t);
  for (const x of [f.A, f.B, f.D])
    await f.s.pulse.optInSet(x, { on: true });
  await f.s.pulse.send(f.B, { clientId: uuid(), kind: "here" });
  await f.s.pulse.send(f.D, { clientId: uuid(), kind: "busy_today" });
  assert.equal((await f.s.pulse.today(f.A)).received.length, 2);
  // Revoke is instant + retroactive for receivers.
  await f.s.pulse.optInSet(f.B, { on: false });
  let received = (await f.s.pulse.today(f.A)).received;
  assert.deepEqual(received, [{ from: f.d, kind: "busy_today" }]);
  // B's own view still shows its own pulse + opted-out state;
  // sending while revoked is unavailable.
  const bToday = await f.s.pulse.today(f.B);
  assert.equal(bToday.optedIn, false);
  assert.equal(bToday.own.kind, "here");
  await assert.rejects(f.s.pulse.send(f.B,
    { clientId: uuid(), kind: "here" }), code("unavailable"));
  // Block hides both ways even if a friend row somehow remains.
  await f.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
    [f.a, f.d]);
  received = (await f.s.pulse.today(f.A)).received;
  assert.deepEqual(received, []);
  assert.deepEqual((await f.s.pulse.today(f.D)).received, []);
  // Unfriend (friend row gone) also collapses to absence.
  await f.query("DELETE FROM orbit_blocks");
  await f.query("DELETE FROM orbit_friends WHERE a=$1 AND b=$2",
    pair(f.a, f.d));
  assert.deepEqual((await f.s.pulse.today(f.A)).received, []);
});

test("F55 Dhaka boundary: server date is truth, queued-across-midnight refused, replay never back-dates", async (t) => {
  const f = await fixture(t);
  await f.s.pulse.optInSet(f.A, { on: true });
  await f.s.pulse.optInSet(f.B, { on: true });
  // 23:59 Dhaka on the 28th.
  f.setNow(Date.UTC(2026, 11, 28, 17, 59));
  f.A = await f.issue(f.a); f.B = await f.issue(f.b);
  const clientId = uuid();
  const sent = await f.s.pulse.send(f.A,
    { clientId, kind: "here", clientAt: iso(Date.UTC(2026, 11, 28, 17, 59)) });
  assert.equal(sent.date, "2026-12-28");
  // 00:01 Dhaka on the 29th: a queued send stamped yesterday is
  // refused id_conflict, never counted as today's.
  f.setNow(Date.UTC(2026, 11, 28, 18, 1));
  f.A = await f.issue(f.a); f.B = await f.issue(f.b);
  await assert.rejects(f.s.pulse.send(f.B,
    { clientId: uuid(), kind: "here",
      clientAt: iso(Date.UTC(2026, 11, 28, 17, 58)) }),
    code("id_conflict"));
  assert.equal((await f.s.pulse.today(f.B)).own, null);
  // Future clientAt invalid; fresh same-day send works.
  await assert.rejects(f.s.pulse.send(f.B,
    { clientId: uuid(), kind: "here",
      clientAt: iso(Date.UTC(2026, 11, 28, 18, 20)) }),
    code("invalid_request"));
  const bSent = await f.s.pulse.send(f.B,
    { clientId: uuid(), kind: "busy_today",
      clientAt: iso(Date.UTC(2026, 11, 28, 18, 1)) });
  assert.equal(bSent.date, "2026-12-29");
  // Lost-response replay of yesterday's send returns the
  // original dated yesterday and does not mint today's pulse.
  const replay = await f.s.pulse.send(f.A, { clientId, kind: "here" });
  assert.deepEqual(replay, { ...sent, duplicate: true });
  const aToday = await f.s.pulse.today(f.A);
  assert.equal(aToday.date, "2026-12-29");
  assert.equal(aToday.own, null);
  assert.deepEqual(aToday.received,
    [{ from: f.b, kind: "busy_today" }]);
  // A can still send today's pulse after the replay.
  assert.equal((await f.s.pulse.send(f.A,
    { clientId: uuid(), kind: "thinking_of_you" })).date,
    "2026-12-29");
});

async function roomFixture(t) {
  const f = await fixture(t);
  const room = uuid();
  await f.query(
    "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
    [room, f.a]);
  for (const [id, floor] of [[f.a, 0], [f.b, 0], [f.d, 3]])
    await f.query(
      `INSERT INTO orbit_members(room_id,account_id,joined_after)
       VALUES($1,$2,$3)`, [room, id, floor]);
  const events = [];
  for (const label of ["one", "two", "three", "four"])
    events.push((await f.s.delivery.send(f.A, { room, rev: 1,
      clientId: uuid(), envelope: env(label) })).event);
  // seq5: B hearts seq4 (hidden for A once A blocks B).
  events.push((await f.s.delivery.heart(f.B, { room, rev: 1,
    clientId: uuid(), target: events[3].id, active: true })).event);
  // Dhaka dates: seq1 26th 23:59, seq2 27th 00:01, seq3 27th,
  // seq4+5 28th. seq3 compacted (envelope null = hidden stub).
  const at = [Date.UTC(2026, 11, 26, 17, 59),
    Date.UTC(2026, 11, 26, 18, 1), Date.UTC(2026, 11, 27, 4, 0),
    Date.UTC(2026, 11, 28, 4, 0), Date.UTC(2026, 11, 28, 4, 1)];
  for (const [i, ms] of at.entries())
    await f.query(
      "UPDATE orbit_events SET created_at=$1 WHERE room_id=$2 AND seq=$3",
      [new Date(ms), room, i + 1]);
  await f.query(
    "UPDATE orbit_events SET envelope=NULL WHERE room_id=$1 AND seq=3",
    [room]);
  await f.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
    [f.a, f.b]);
  return { ...f, room, events };
}

test("F11 seq/date resolution: first visible at-or-after, Dhaka midnight, future/empty, cursor_ahead", async (t) => {
  const f = await roomFixture(t);
  const jump = (access, at) =>
    f.s.delivery.historyJump(access, { room: f.room, at });
  const bySeq = await jump(f.A, { seq: 2 });
  assert.equal(bySeq.resolvedSeq, 2);
  assert.equal(bySeq.floor, 0);
  assert.equal(bySeq.rev, 1);
  assert.deepEqual(bySeq.events.map((e) => e.seq), [2, 3, 4, 5]);
  assert.equal(bySeq.next, 5);
  assert.equal(bySeq.more, false);
  // Date = first event at/after Dhaka midnight that date:
  // 23:59 Dhaka 26th is seq1, 00:01 Dhaka 27th is seq2.
  assert.equal((await jump(f.A, { date: "2026-12-26" })).resolvedSeq, 1);
  assert.equal((await jump(f.A, { date: "2026-12-27" })).resolvedSeq, 2);
  assert.equal((await jump(f.A, { date: "2026-12-28" })).resolvedSeq, 4);
  // A date with no events resolves to the next event after it.
  assert.equal((await jump(f.A, { date: "2026-12-25" })).resolvedSeq, 1);
  // Future date / seq == last+1: empty page, resolvedSeq null,
  // never cursor_ahead for dates.
  for (const at of [{ date: "2026-12-29" }, { seq: 6 }]) {
    const page = await jump(f.A, at);
    assert.equal(page.resolvedSeq, null);
    assert.deepEqual(page.events, []);
    assert.equal(page.more, false);
  }
  await assert.rejects(jump(f.A, { seq: 7 }), code("cursor_ahead"));
  // Validation: both/neither, malformed/rollover dates, extra
  // fields, non-integer seq.
  for (const data of [
    { room: f.room, at: { seq: 1, date: "2026-12-27" } },
    { room: f.room, at: {} },
    { room: f.room, at: { date: "2027-02-31" } },
    { room: f.room, at: { date: "27-12-2026" } },
    { room: f.room, at: { date: "2026-12-27T00:00:00Z" } },
    { room: f.room, at: { seq: 0 } },
    { room: f.room, at: { seq: 1.5 } },
    { room: f.room, at: { seq: "2" } },
    { room: f.room, at: { seq: 2 }, limit: 5 },
    { room: f.room },
    { at: { seq: 2 } },
  ]) await assert.rejects(f.s.delivery.historyJump(f.A, data),
    code("invalid_request"), JSON.stringify(data));
  // Getter flip on at.seq: first read wins.
  let reads = 0;
  const flip = { room: f.room,
    at: { get seq() { return reads++ === 0 ? 4 : 1; } } };
  assert.equal((await f.s.delivery.historyJump(f.A, flip))
    .resolvedSeq, 4);
});

test("F11 floor/membership/redaction parity: pre-join indistinguishable, non-member/removed unavailable, differential vs sync/history", async (t) => {
  const f = await roomFixture(t);
  const jump = (access, at) =>
    f.s.delivery.historyJump(access, { room: f.room, at });
  // D joined after seq3: pre-join targets resolve to the floor
  // boundary, identical to jumping straight at seq4.
  const preJoin = await jump(f.D, { seq: 1 });
  const atFloor = await jump(f.D, { seq: 4 });
  assert.deepEqual(preJoin, atFloor);
  assert.equal(preJoin.floor, 3);
  assert.equal(preJoin.resolvedSeq, 4);
  assert.deepEqual(await jump(f.D, { date: "2026-12-26" }), atFloor);
  // Redaction parity: compacted seq3 and blocked-sender heart
  // seq5 are hidden stubs in jump, sync and history alike.
  const page = await jump(f.A, { seq: 1 });
  assert.deepEqual(page.events.map((e) => [e.seq, e.kind]),
    [[1, "message"], [2, "message"], [3, "hidden"],
     [4, "message"], [5, "hidden"]]);
  const sync = await f.s.delivery.sync(f.A,
    { room: f.room, after: 0, limit: 50 });
  assert.deepEqual(page.events, sync.events);
  const history = await f.s.delivery.history(f.A,
    { room: f.room, limit: 50 });
  assert.deepEqual(page.events, [...history.events].reverse());
  const fromTwo = await jump(f.A, { seq: 2 });
  const syncFromTwo = await f.s.delivery.sync(f.A,
    { room: f.room, after: 1, limit: 50 });
  assert.deepEqual(fromTwo.events, syncFromTwo.events);
  // Non-member and removed member: unavailable, same as history.
  await assert.rejects(jump(f.C, { seq: 1 }), code("unavailable"));
  await assert.rejects(jump(f.C, { date: "2026-12-27" }),
    code("unavailable"));
  await f.query(
    `UPDATE orbit_members SET active=false
     WHERE room_id=$1 AND account_id=$2`, [f.room, f.b]);
  await assert.rejects(jump(f.B, { seq: 1 }), code("unavailable"));
  // Jump creates no rows.
  assert.equal(await f.rows("orbit_events"), 5);
});

test("rpc: flag-off uniform unavailable + zero writes; flag-on round-trip; exact fields; jump shares history bucket", async (t) => {
  const f = await roomFixture(t);
  const call = (flags, access, op, data) =>
    rpc(f.s, flags)(access, { version: 1, op, data });
  const off = featureFlags("", "lab", false);
  for (const [op, data] of [
    ["pulse_opt_in_set", { on: true }],
    ["pulse_send", { clientId: uuid(), kind: "here" }],
    ["pulse_today", {}],
    ["history_jump", { room: f.room, at: { seq: 1 } }],
    ["pulse_send", { text: "hi" }],
    ["history_jump", { room: f.room, at: { seq: 1, date: "x" } }],
  ]) {
    const r = await call(off, f.A, op, data);
    assert.equal(r.status, 403, op);
    assert.equal(r.body.error.code, "unavailable", op);
  }
  assert.equal(await f.rows("orbit_pulses"), 0);
  assert.equal(await f.rows("orbit_pulse_optins"), 0);
  const on = featureFlags("f55_pulse:on,p3_memory:on", "lab", false);
  assert.equal((await call(on, f.A, "pulse_opt_in_set",
    { on: true })).status, 200);
  const sent = await call(on, f.A, "pulse_send",
    { clientId: uuid(), kind: "here" });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.result.kind, "here");
  const today = await call(on, f.A, "pulse_today", {});
  assert.equal(today.body.result.own.kind, "here");
  const jumped = await call(on, f.A, "history_jump",
    { room: f.room, at: { date: "2026-12-27" } });
  assert.equal(jumped.status, 200);
  assert.equal(jumped.body.result.resolvedSeq, 2);
  for (const [op, data] of [
    ["pulse_send", { clientId: uuid(), kind: "here", text: "hi" }],
    ["pulse_opt_in_set", { on: true, extra: 1 }],
    ["history_jump", { room: f.room, at: { seq: 1 }, limit: 5 }],
  ]) {
    const r = await call(on, f.A, op, data);
    assert.equal(r.status, 400, op);
    assert.equal(r.body.error.code, "invalid_request", op);
  }
  // Rate bucket = history bucket: exhausting history (60/min)
  // also limits history_jump in the same window.
  const handler = rpc(f.s, on);
  for (let i = 0; i < 60; i++) {
    const r = await handler(f.A, { version: 1, op: "history",
      data: { room: f.room } });
    assert.equal(r.status, 200);
  }
  const limited = await handler(f.A, { version: 1,
    op: "history_jump", data: { room: f.room, at: { seq: 1 } } });
  assert.equal(limited.status, 429);
  assert.equal(limited.body.error.code, "rate_limited");
});

test("privacy categories + cleanup: pulse counted wouldDelete, manifest partitions, pulse rows expire at 30d", async (t) => {
  const f = await fixture(t);
  await f.s.pulse.optInSet(f.A, { on: true });
  await f.s.pulse.send(f.A, { clientId: uuid(), kind: "here" });
  const exp = await f.s.privacy.exportPreview(f.A);
  assert.equal(exp.categories.pulseOptIn, 1);
  assert.equal(exp.categories.pulses, 1);
  assert.equal(Object.keys(exp.categories).length, 90) // +layers/vault (B63-B) // +B52-B // +echo/wrapped (B49-B);
  const manifest = await f.s.privacy.exportManifestPreview(f.A);
  const picked = manifest.sections.flatMap(
    (s) => Object.keys(s.counts));
  assert.deepEqual([...picked].sort(),
    Object.keys(exp.categories).sort());
  const del = await f.s.privacy.deletionPreview(f.A);
  assert.equal(del.wouldDelete.pulseOptIn, 1);
  assert.equal(del.wouldDelete.pulses, 1);
  assert.equal(Object.keys(del.wouldDelete).length, 81) // +B52-B // +echo/wrapped (B49-B);
  // Cleanup: pulse older than 30 days deleted; opt-in row (own
  // consent state) retained.
  await f.query(
    `UPDATE orbit_pulses SET pulse_date=$1, created_at=$2`,
    ["2026-11-27", new Date(NOW - 31 * DAY)]);
  const counts = await databaseCleanup(f.db, () => NOW).runOnce({});
  assert.equal(counts.pulsesExpired, 1);
  assert.equal(await f.rows("orbit_pulses"), 0);
  assert.equal(await f.rows("orbit_pulse_optins"), 1);
});
