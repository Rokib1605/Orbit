// B49-B F46 Daily Echo (f46_daily_echo, migration 048) + F15
// Friendship Wrapped consent (p3_memory reuse, migration 049).
// Embedded PGlite only; no real-PG/device/push/two-phone claim,
// 0/56 promoted. Contract b6-c-contracts sections 4+5, build
// order F46 -> F15. Echo answers are content-bearing lab
// plaintext (P02 hard gate); wrapped generation is on-device,
// the server holds consent rows only and never aggregates.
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
const F46 = ["echo_today", "echo_submit", "echo_answers",
  "echo_delete"];
const F15 = ["wrapped_consent_set", "wrapped_consent_get",
  "wrapped_consented_friends"];
// 2026-12-28 10:00 Asia/Dhaka.
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const DAY = 86400_000;
const iso = (ms) => new Date(ms).toISOString();
const pair = (x, y) => (x < y ? [x, y] : [y, x]);

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b, c, d] = [uuid(), uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c, d].map((id) => [id, uuid()]));
  const room = uuid(), direct = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of [a, b, c, d]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    // a-b and a-d friends; c is a room member, not a's friend.
    for (const [x, y] of [[a, b], [a, d]])
      await q.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
        pair(x, y));
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)",
      [direct, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [direct, id]);
  });
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C, D] = await Promise.all([a, b, c, d].map(issue));
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, c, d, A, B, C, D, room, direct, rows,
    query, issue, setNow: (v) => { now = v; } };
}
const submit = (f, access, over = {}) => f.s.echo.submit(access,
  { room: f.room, rev: 1, clientId: uuid(), answer: "cha adda",
    ...over });

test("flags: f46_daily_echo + p3_memory/wrapped default off, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B) // +051 blind +052 interactive (B51-B) // +050 thoughts (B50-B)
  for (const [flag, ops] of [["f46_daily_echo", F46],
      ["p3_memory", F15]]) {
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
  // Wrapped consent is metadata, not content: it does not
  // inherit the core gate (history_jump still does).
  assert.equal(featureFlags("p3_memory:on,core:off", "lab", false)
    .opEnabled("wrapped_consent_get"), true);
  assert.equal(featureFlags("p3_memory:on,core:off", "lab", false)
    .opEnabled("history_jump"), false);
});

test("F46 unlock gate: nothing about others before own submit, answers after, no counts", async (t) => {
  const f = await fixture(t);
  const todayA = await f.s.echo.today(f.A, { room: f.room, rev: 1 });
  assert.equal(todayA.date, "2026-12-28");
  assert.equal(todayA.state, "not_submitted");
  assert.equal(todayA.own, null);
  assert.ok(todayA.prompt.id && todayA.prompt.bn && todayA.prompt.en);
  // No count/names oracle in the locked shape.
  assert.deepEqual(Object.keys(todayA).sort(),
    ["date", "own", "prompt", "rev", "room", "state"]);
  const todayB = await f.s.echo.today(f.B, { room: f.room, rev: 1 });
  assert.deepEqual(todayB.prompt, todayA.prompt);
  // B submits; A still sees nothing and cannot read answers.
  const bClient = uuid();
  const bSent = await submit(f, f.B,
    { clientId: bClient, answer: "B answer" });
  assert.deepEqual(bSent, { date: "2026-12-28", room: f.room,
    rev: 1, clientId: bClient, duplicate: false, deleted: false });
  await assert.rejects(f.s.echo.answers(f.A,
    { room: f.room, rev: 1 }), code("unavailable"));
  const locked = await f.s.echo.today(f.A, { room: f.room, rev: 1 });
  assert.equal(locked.state, "not_submitted");
  assert.equal(JSON.stringify(locked).includes("B answer"), false);
  // A submits -> unlocks B's answer only (own excluded, no
  // timestamps/clientIds, deterministic order).
  const aClient = uuid();
  await submit(f, f.A, { clientId: aClient, answer: "A answer" });
  const unlocked = await f.s.echo.answers(f.A,
    { room: f.room, rev: 1 });
  assert.deepEqual(unlocked, { date: "2026-12-28", room: f.room,
    rev: 1, answers: [{ from: f.b, answer: "B answer" }] });
  const ownToday = await f.s.echo.today(f.A,
    { room: f.room, rev: 1 });
  assert.equal(ownToday.state, "submitted");
  assert.deepEqual(ownToday.own,
    { clientId: aClient, answer: "A answer" });
  // Replay idempotent; different answer on same clientId and
  // a distinct second submit both conflict (no edit in v1).
  assert.deepEqual(await submit(f, f.A,
    { clientId: aClient, answer: "A answer" }),
    { date: "2026-12-28", room: f.room, rev: 1,
      clientId: aClient, duplicate: true, deleted: false });
  await assert.rejects(submit(f, f.A,
    { clientId: aClient, answer: "edited" }), code("id_conflict"));
  await assert.rejects(submit(f, f.A, { answer: "second" }),
    code("id_conflict"));
  assert.equal(await f.rows("orbit_echo_answers"), 2);
  // Validation: exact fields, text grammar, rev shape.
  for (const bad of [
    { room: f.room, rev: 1, clientId: uuid(), answer: "" },
    { room: f.room, rev: 1, clientId: uuid(),
      answer: "x".repeat(501) },
    { room: f.room, rev: 1, clientId: uuid(),
      answer: "bad\u202etext" },
    { room: f.room, rev: 1, clientId: uuid(), answer: "ok",
      media: "x" },
    { room: f.room, rev: 0, clientId: uuid(), answer: "ok" },
    { room: f.room, rev: 1.5, clientId: uuid(), answer: "ok" },
    { room: "nope", rev: 1, clientId: uuid(), answer: "ok" },
  ]) await assert.rejects(f.s.echo.submit(f.C, bad),
    code("invalid_request"), JSON.stringify(bad));
  // Getter flip: first read wins (snapshot-once).
  let reads = 0;
  const flip = { room: f.room, rev: 1, clientId: uuid(),
    get answer() { return reads++ === 0 ? "C answer" : "flipped"; } };
  await f.s.echo.submit(f.C, flip);
  assert.equal((await f.s.echo.today(f.C,
    { room: f.room, rev: 1 })).own.answer, "C answer");
  // Non-member, direct room: unavailable everywhere. Rev
  // mismatch: roster_changed for today/submit, unavailable for
  // answers (unlock state not probeable).
  for (const op of ["today", "answers"])
    await assert.rejects(f.s.echo[op](f.D,
      { room: f.room, rev: 1 }), code("unavailable"), op);
  await assert.rejects(submit(f, f.D), code("unavailable"));
  await assert.rejects(f.s.echo.today(f.A,
    { room: f.direct, rev: 1 }), code("unavailable"));
  await assert.rejects(f.s.echo.today(f.A,
    { room: f.room, rev: 2 }), code("roster_changed"));
  await assert.rejects(submit(f, f.C, { rev: 2 }),
    code("roster_changed"));
  await assert.rejects(f.s.echo.answers(f.A,
    { room: f.room, rev: 2 }), code("unavailable"));
});

test("F46 delete + block: author delete removes everywhere and re-locks author, block hides both ways", async (t) => {
  const f = await fixture(t);
  const aClient = uuid(), bClient = uuid(), cClient = uuid();
  await submit(f, f.A, { clientId: aClient, answer: "A" });
  await submit(f, f.B, { clientId: bClient, answer: "B" });
  await submit(f, f.C, { clientId: cClient, answer: "C" });
  assert.equal((await f.s.echo.answers(f.A,
    { room: f.room, rev: 1 })).answers.length, 2);
  // Non-author delete is a no-op false, never deletes C's row.
  assert.deepEqual(await f.s.echo.delete(f.A,
    { room: f.room, clientId: cClient }), { deleted: false });
  assert.equal((await f.s.echo.answers(f.A,
    { room: f.room, rev: 1 })).answers.length, 2);
  // Author delete: gone from A, C re-locked, no resubmit/edit.
  assert.deepEqual(await f.s.echo.delete(f.C,
    { room: f.room, clientId: cClient }), { deleted: true });
  assert.deepEqual((await f.s.echo.answers(f.A,
    { room: f.room, rev: 1 })).answers,
    [{ from: f.b, answer: "B" }]);
  const cToday = await f.s.echo.today(f.C, { room: f.room, rev: 1 });
  assert.equal(cToday.state, "deleted");
  assert.equal(cToday.own, null);
  await assert.rejects(f.s.echo.answers(f.C,
    { room: f.room, rev: 1 }), code("unavailable"));
  await assert.rejects(submit(f, f.C, { answer: "again" }),
    code("id_conflict"));
  const replay = await submit(f, f.C,
    { clientId: cClient, answer: "C" });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.deleted, true);
  // Idempotent: second delete and unknown id both false.
  assert.deepEqual(await f.s.echo.delete(f.C,
    { room: f.room, clientId: cClient }), { deleted: false });
  assert.deepEqual(await f.s.echo.delete(f.C,
    { room: f.room, clientId: uuid() }), { deleted: false });
  // Answer text is actually gone from the row (tombstone only).
  const tomb = await f.query(
    "SELECT answer, deleted_at FROM orbit_echo_answers WHERE client_id=$1",
    [cClient]);
  assert.equal(tomb[0].answer, null);
  assert.ok(tomb[0].deleted_at);
  // Block hides both ways within the answers list.
  await f.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
    [f.a, f.b]);
  assert.deepEqual((await f.s.echo.answers(f.A,
    { room: f.room, rev: 1 })).answers, []);
  assert.deepEqual((await f.s.echo.answers(f.B,
    { room: f.room, rev: 1 })).answers, []);
});

test("F46 roster retirement + Dhaka midnight: new rev fresh echo, late submit refused, replay never back-dates", async (t) => {
  const f = await fixture(t);
  const aClient = uuid();
  await submit(f, f.A, { clientId: aClient, answer: "day1 A" });
  await submit(f, f.B, { answer: "day1 B" });
  // Roster change: d joins, revision bumps. Old answers retire.
  await f.query(
    "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
    [f.room, f.d]);
  await f.query("UPDATE orbit_rooms SET revision=2 WHERE id=$1",
    [f.room]);
  const dToday = await f.s.echo.today(f.D, { room: f.room, rev: 2 });
  assert.equal(dToday.state, "not_submitted");
  await assert.rejects(f.s.echo.answers(f.D,
    { room: f.room, rev: 2 }), code("unavailable"));
  await submit(f, f.D, { rev: 2, answer: "D new roster" });
  // D unlocked only the new roster: no pre-join answers.
  assert.deepEqual((await f.s.echo.answers(f.D,
    { room: f.room, rev: 2 })).answers, []);
  await submit(f, f.A, { rev: 2, answer: "A new roster" });
  assert.deepEqual((await f.s.echo.answers(f.A,
    { room: f.room, rev: 2 })).answers,
    [{ from: f.d, answer: "D new roster" }]);
  // Exact replay of the retired-rev submit returns the original.
  const replay = await submit(f, f.A,
    { clientId: aClient, answer: "day1 A" });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.rev, 1);
  // Dhaka midnight: next day is a fresh slot; a queued submit
  // stamped yesterday is refused visibly, never back-dated.
  f.setNow(NOW + DAY);
  const A2 = await f.issue(f.a); // access token expired overnight
  const next = await f.s.echo.today(A2, { room: f.room, rev: 2 });
  assert.equal(next.date, "2026-12-29");
  assert.equal(next.state, "not_submitted");
  await assert.rejects(submit(f, A2,
    { rev: 2, answer: "late", clientAt: iso(NOW) }),
    code("id_conflict"));
  await assert.rejects(submit(f, A2,
    { rev: 2, answer: "future",
      clientAt: iso(NOW + DAY + 3600_000) }),
    code("invalid_request"));
  const day2 = await submit(f, A2,
    { rev: 2, answer: "day2", clientAt: iso(NOW + DAY) });
  assert.equal(day2.date, "2026-12-29");
  // Yesterday's clientId replays as yesterday, not today.
  const oldReplay = await submit(f, A2,
    { clientId: aClient, answer: "day1 A" });
  assert.equal(oldReplay.date, "2026-12-28");
  assert.equal(oldReplay.duplicate, true);
});

test("F15 consent: default off, per-source set/get, monotonic clientAt, stale replay conflicts", async (t) => {
  const f = await fixture(t);
  const initial = await f.s.wrapped.consentGet(f.A);
  assert.deepEqual(initial, { consents: [
    { source: "own_counts", enabled: false, version: 0,
      clientAt: null },
    { source: "meetups_attended", enabled: false, version: 0,
      clientAt: null },
    { source: "polls_joined", enabled: false, version: 0,
      clientAt: null }] });
  const set = await f.s.wrapped.consentSet(f.A,
    { sources: ["polls_joined", "own_counts"],
      clientAt: iso(NOW) });
  assert.equal(set.duplicate, false);
  assert.deepEqual(set.consents.map((c) =>
    [c.source, c.enabled, c.version]),
    [["own_counts", true, 1], ["meetups_attended", false, 1],
     ["polls_joined", true, 1]]);
  assert.equal(set.consents[0].clientAt, iso(NOW));
  // Same clientAt + same set replays; same stamp, other set,
  // and any older stamp conflict (offline replay discipline).
  const replay = await f.s.wrapped.consentSet(f.A,
    { sources: ["own_counts", "polls_joined"],
      clientAt: iso(NOW) });
  assert.equal(replay.duplicate, true);
  await assert.rejects(f.s.wrapped.consentSet(f.A,
    { sources: ["own_counts"], clientAt: iso(NOW) }),
    code("id_conflict"));
  await assert.rejects(f.s.wrapped.consentSet(f.A,
    { sources: ["own_counts", "polls_joined"],
      clientAt: iso(NOW - 1000) }), code("id_conflict"));
  await assert.rejects(f.s.wrapped.consentSet(f.A,
    { sources: [], clientAt: iso(NOW + 3600_000) }),
    code("invalid_request"));
  // Revoke all with a newer stamp; versions move per change.
  const revoked = await f.s.wrapped.consentSet(f.A,
    { sources: [], clientAt: iso(NOW + 60_000) });
  assert.deepEqual(revoked.consents.map((c) =>
    [c.enabled, c.version]),
    [[false, 2], [false, 1], [false, 2]]);
  // Validation: closed source list, no dupes, exact fields.
  for (const bad of [
    { sources: ["messages"], clientAt: iso(NOW) },
    { sources: ["own_counts", "own_counts"], clientAt: iso(NOW) },
    { sources: "own_counts", clientAt: iso(NOW) },
    { sources: [], clientAt: "2026-12-28" },
    { sources: [], clientAt: iso(NOW), account: f.b },
    { clientAt: iso(NOW) },
  ]) await assert.rejects(f.s.wrapped.consentSet(f.B, bad),
    code("invalid_request"), JSON.stringify(bad));
  // Getter flip on sources: first read wins.
  let reads = 0;
  const flip = { get sources() {
      return reads++ === 0 ? ["own_counts"] : []; },
    clientAt: iso(NOW) };
  const flipped = await f.s.wrapped.consentSet(f.B, flip);
  assert.equal(flipped.consents[0].enabled, true);
});

test("F15 consented friends: only current unblocked friends who consented, absence is not an oracle", async (t) => {
  const f = await fixture(t);
  await f.s.wrapped.consentSet(f.B,
    { sources: ["own_counts"], clientAt: iso(NOW) });
  await f.s.wrapped.consentSet(f.D,
    { sources: ["meetups_attended", "polls_joined"],
      clientAt: iso(NOW) });
  // C consents to everything but is not A's friend: omitted.
  await f.s.wrapped.consentSet(f.C,
    { sources: ["own_counts", "meetups_attended", "polls_joined"],
      clientAt: iso(NOW) });
  // A consenting never lists A themself.
  await f.s.wrapped.consentSet(f.A,
    { sources: ["own_counts"], clientAt: iso(NOW) });
  const list = await f.s.wrapped.consentedFriends(f.A);
  const byId = Object.fromEntries(
    list.friends.map((x) => [x.account, x.sources]));
  assert.deepEqual(byId, { [f.b]: ["own_counts"],
    [f.d]: ["meetups_attended", "polls_joined"] });
  // No counts/ranking/order-by-activity fields exist.
  for (const friend of list.friends)
    assert.deepEqual(Object.keys(friend).sort(),
      ["account", "sources"]);
  // Revoke is instant for the next generation.
  await f.s.wrapped.consentSet(f.B,
    { sources: [], clientAt: iso(NOW + 60_000) });
  assert.deepEqual(Object.keys(Object.fromEntries(
    (await f.s.wrapped.consentedFriends(f.A)).friends
      .map((x) => [x.account, x.sources]))), [f.d]);
  // Block and unfriend each omit entirely (no placeholder).
  await f.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
    [f.d, f.a]);
  assert.deepEqual(
    (await f.s.wrapped.consentedFriends(f.A)).friends, []);
  await f.query("DELETE FROM orbit_blocks");
  await f.query("DELETE FROM orbit_friends WHERE a=$1 OR b=$1",
    [f.d]);
  assert.deepEqual(
    (await f.s.wrapped.consentedFriends(f.A)).friends, []);
  // Server stored consent rows only: no wrapped artefact table
  // content was created by any op above.
  assert.ok(await f.rows("orbit_wrapped_consents") > 0);
});

test("rpc: flag-off uniform unavailable + zero writes, flag-on round-trip, exact fields", async (t) => {
  const f = await fixture(t);
  const off = rpc(f.s, featureFlags("", "lab", false));
  const call = (handler, access, op, data) =>
    handler(access, { version: 1, op, data });
  for (const op of [...F46, ...F15]) {
    for (const data of [{}, { bogus: 1 }]) {
      const r = await call(off, f.A, op, data);
      assert.equal(r.status, 403, op);
      assert.equal(r.body.error.code, "unavailable", op);
    }
  }
  assert.equal(await f.rows("orbit_echo_answers"), 0);
  assert.equal(await f.rows("orbit_wrapped_consents"), 0);
  const on = rpc(f.s, featureFlags(
    "f46_daily_echo:on,p3_memory:on", "lab", false));
  const today = await call(on, f.A, "echo_today",
    { room: f.room, rev: 1 });
  assert.equal(today.status, 200);
  assert.equal(today.body.result.state, "not_submitted");
  const sent = await call(on, f.A, "echo_submit",
    { room: f.room, rev: 1, clientId: uuid(), answer: "hi" });
  assert.equal(sent.status, 200);
  const answers = await call(on, f.A, "echo_answers",
    { room: f.room, rev: 1 });
  assert.equal(answers.status, 200);
  assert.deepEqual(answers.body.result.answers, []);
  const set = await call(on, f.A, "wrapped_consent_set",
    { sources: ["own_counts"], clientAt: iso(NOW) });
  assert.equal(set.status, 200);
  const get = await call(on, f.A, "wrapped_consent_get", {});
  assert.equal(get.body.result.consents[0].enabled, true);
  const friends = await call(on, f.A,
    "wrapped_consented_friends", {});
  assert.equal(friends.status, 200);
  for (const [op, data] of [
    ["echo_today", { room: f.room, rev: 1, extra: 1 }],
    ["echo_submit", { room: f.room, rev: 1, clientId: uuid(),
      answer: "x", count: 1 }],
    ["wrapped_consent_set", { sources: [], clientAt: iso(NOW),
      account: f.b }],
    ["wrapped_consent_get", { account: f.b }],
  ]) {
    const r = await call(on, f.A, op, data);
    assert.equal(r.status, 400, op);
    assert.equal(r.body.error.code, "invalid_request", op);
  }
});

test("privacy + cleanup: echo/wrapped counted wouldDelete, manifest partitions, echo rows expire at 30d", async (t) => {
  const f = await fixture(t);
  await submit(f, f.A, { answer: "mine" });
  await f.s.wrapped.consentSet(f.A,
    { sources: ["own_counts", "polls_joined"],
      clientAt: iso(NOW) });
  const exp = await f.s.privacy.exportPreview(f.A);
  assert.equal(exp.categories.echoAnswers, 1);
  assert.equal(exp.categories.wrappedConsents, 3);
  assert.equal(Object.keys(exp.categories).length, 90) // +layers/vault (B63-B) // +B52-B;
  const manifest = await f.s.privacy.exportManifestPreview(f.A);
  const picked = manifest.sections.flatMap(
    (s) => Object.keys(s.counts));
  assert.deepEqual([...picked].sort(),
    Object.keys(exp.categories).sort());
  const del = await f.s.privacy.deletionPreview(f.A);
  assert.equal(del.wouldDelete.echoAnswers, 1);
  assert.equal(del.wouldDelete.wrappedConsents, 3);
  assert.equal(Object.keys(del.wouldDelete).length, 81) // +B52-B;
  // Cleanup: echo answer older than 30 days deleted (content
  // minimisation); consent rows are own consent state, kept.
  await f.query(
    `UPDATE orbit_echo_answers SET echo_date=$1, created_at=$2`,
    ["2026-11-27", new Date(NOW - 31 * DAY)]);
  const counts = await databaseCleanup(f.db, () => NOW).runOnce({});
  assert.equal(counts.echoAnswersExpired, 1);
  assert.equal(await f.rows("orbit_echo_answers"), 0);
  assert.equal(await f.rows("orbit_wrapped_consents"), 3);
});
