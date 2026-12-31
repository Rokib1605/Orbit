// B57-B F56 Bluff Meter (pri42) + F40 Time Shield
// (pri43). Embedded PGlite only; no real-PG/device/
// two-phone claim, 0/56. F56 is a group-vote GAME
// only: no lie inference, biometrics or face scanning;
// votes are private until the host reveal, individual
// votes are deleted at reveal (counts only). F40 holds
// a spoiler body until its unlock timestamp (or author
// early release); no body in list/state for others
// before unlock (no preview leak). All text
// server-readable plaintext until P01+P02 (+P04).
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
const FLAGS = [
  ["f56_bluff_meter", ["bluff_open", "bluff_join",
    "bluff_vote", "bluff_state", "bluff_reveal",
    "bluff_leave", "bluff_end"]],
  ["f40_time_shield", ["shield_post", "shield_list",
    "shield_state", "shield_release", "shield_withdraw"]],
];
const ALL_OPS = FLAGS.flatMap(([, ops]) => ops);
const NOW = Date.UTC(2026, 11, 28, 18, 0);

async function fixture(t) {
  const db = await testDatabase(t);
  const ids = [uuid(), uuid(), uuid(), uuid(), uuid(),
    uuid()];
  const [a, b, c, d, e, g] = ids;
  const dev = new Map(ids.map((id) => [id, uuid()]));
  const room = uuid(), room2 = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of ids) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c, d, g])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room2, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room2, id]);
  });
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id,
      deviceId: dev.get(id) })).access;
  const [A, B, C, D, E, G] = await Promise.all(
    ids.map(issue));
  const rows = async (table) => (await db.transaction((q) =>
    q.query(`SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, issue, a, b, c, d, e, g, A, B, C, D, E, G,
    room, room2, rows, query,
    setNow: (v) => { now = v; }, now: () => now };
}

test("flags: both default off, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B)
  for (const [flag, ops] of FLAGS) {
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
  }
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "y",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  for (const [flag] of FLAGS) {
    assert.throws(() => loadConfig({ ...staging,
      ADDA_FLAGS: `${flag}:on` }),
      new RegExp(`${flag} in staging requires ADDA_SYNTHETIC_DATA=1`));
    assert.throws(() => loadConfig({ ...staging,
      ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
      ADDA_FLAGS: `${flag}:on` }), new RegExp(flag));
  }
});

test("F56 bluff meter: private votes, host reveal counts, no inference fields", async (t) => {
  const f = await fixture(t);
  const bl = f.s.bluffMeter;
  const open = { room: f.room, clientId: uuid(),
    statement: "I once ate 12 fuchka in one minute",
    truth: false, ttlSeconds: 3600 };
  await assert.rejects(bl.open(f.E, open),
    code("unavailable")); // non-member, no oracle
  // No lie-inference/biometric field is accepted.
  await assert.rejects(bl.open(f.A,
    { ...open, clientId: uuid(), score: 0.9 }),
    code("invalid_request"));
  await assert.rejects(bl.open(f.A,
    { ...open, clientId: uuid(), statement: "\ud800" }),
    code("invalid_request")); // lone surrogate
  const made = await bl.open(f.A, open);
  assert.equal(made.state, "open");
  assert.equal(made.truth, undefined); // hidden pre-reveal
  assert.equal((await bl.open(f.A, open)).duplicate, true);
  await assert.rejects(bl.open(f.A,
    { ...open, truth: true }), code("id_conflict"));
  await assert.rejects(bl.open(f.B,
    { ...open, clientId: uuid() }), code("id_conflict"));
  const rid = made.id;
  for (const who of [f.B, f.C, f.D])
    await bl.join(who, { room: f.room, round: rid,
      clientId: uuid() });
  await assert.rejects(bl.state(f.E,
    { room: f.room, round: rid }), code("unavailable"));
  await assert.rejects(bl.state(f.G,
    { room: f.room, round: rid }), code("unavailable"));
  await assert.rejects(bl.state(f.B,
    { room: f.room2, round: rid }), code("unavailable"));
  // Host knows the truth: cannot vote.
  await assert.rejects(bl.vote(f.A,
    { room: f.room, round: rid, clientId: uuid(),
      choice: "bluff" }), code("unavailable"));
  const voteB = { room: f.room, round: rid,
    clientId: uuid(), choice: "bluff" };
  assert.equal((await bl.vote(f.B, voteB)).duplicate, false);
  assert.equal((await bl.vote(f.B, voteB)).duplicate, true);
  await assert.rejects(bl.vote(f.B,
    { ...voteB, choice: "true" }), code("id_conflict"));
  // Changing a vote with a fresh clientId works pre-reveal.
  await bl.vote(f.B, { ...voteB, clientId: uuid(),
    choice: "true" });
  await bl.vote(f.C, { room: f.room, round: rid,
    clientId: uuid(), choice: "bluff" });
  // Private until reveal: counts/truth hidden, own vote shown.
  let st = await bl.state(f.B, { room: f.room, round: rid });
  assert.equal(st.statement, open.statement);
  assert.equal(st.truth, null);
  assert.equal(st.counts, null);
  assert.equal(st.ownVote, "true");
  assert.equal(st.voteCount, 2);
  st = await bl.state(f.D, { room: f.room, round: rid });
  assert.equal(st.ownVote, null);
  // Reveal is host-only; then truth + counts, votes deleted.
  await assert.rejects(bl.reveal(f.B,
    { room: f.room, round: rid }), code("unavailable"));
  const revealed = await bl.reveal(f.A,
    { room: f.room, round: rid });
  assert.equal(revealed.state, "revealed");
  assert.equal(revealed.truth, false);
  assert.deepEqual(revealed.counts,
    { bluff: 1, true: 1, correct: 1 });
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_bluff_votes WHERE round_id=$1",
    [rid]))[0].n, 0);
  assert.equal((await bl.reveal(f.A,
    { room: f.room, round: rid })).revealed, false);
  await assert.rejects(bl.vote(f.D,
    { room: f.room, round: rid, clientId: uuid(),
      choice: "bluff" }), code("unavailable"));
  st = await bl.state(f.C, { room: f.room, round: rid });
  assert.equal(st.truth, false);
  assert.deepEqual(st.counts, { bluff: 1, true: 1, correct: 1 });
  // Host cannot leave a live round; end nulls statement/truth.
  const second = await bl.open(f.A,
    { room: f.room, clientId: uuid(),
      statement: "second", truth: true, ttlSeconds: 300 });
  await bl.join(f.B, { room: f.room, round: second.id,
    clientId: uuid() });
  await bl.vote(f.B, { room: f.room, round: second.id,
    clientId: uuid(), choice: "true" });
  await assert.rejects(bl.leave(f.A,
    { room: f.room, round: second.id }), code("unavailable"));
  // Non-host leave removes own vote.
  assert.equal((await bl.leave(f.B,
    { room: f.room, round: second.id })).left, true);
  st = await bl.state(f.A, { room: f.room, round: second.id });
  assert.equal(st.voteCount, 0);
  await assert.rejects(bl.end(f.B,
    { room: f.room, round: second.id }), code("unavailable"));
  assert.equal((await bl.end(f.A,
    { room: f.room, round: second.id })).state, "ended");
  assert.equal((await bl.end(f.A,
    { room: f.room, round: second.id })).ended, false);
  const row = (await f.query(
    "SELECT statement, truth FROM orbit_bluff_rounds WHERE id=$1",
    [second.id]))[0];
  assert.deepEqual([row.statement, row.truth], [null, null]);
  // Expiry settles even on a refused op (pre-settle):
  // a non-participant member vote on an expired round
  // still purges its votes/statement.
  const third = await bl.open(f.A,
    { room: f.room, clientId: uuid(),
      statement: "third", truth: true, ttlSeconds: 300 });
  await bl.join(f.B, { room: f.room, round: third.id,
    clientId: uuid() });
  await bl.vote(f.B, { room: f.room, round: third.id,
    clientId: uuid(), choice: "bluff" });
  f.setNow(NOW + 301000);
  await assert.rejects(bl.vote(f.G,
    { room: f.room, round: third.id, clientId: uuid(),
      choice: "true" }), code("unavailable"));
  const trow = (await f.query(
    "SELECT state, statement FROM orbit_bluff_rounds WHERE id=$1",
    [third.id]))[0];
  assert.deepEqual([trow.state, trow.statement],
    ["expired", null]);
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_bluff_votes WHERE round_id=$1",
    [third.id]))[0].n, 0);
});

test("F40 time shield: body held until unlock, no preview leak, withdraw", async (t) => {
  const f = await fixture(t);
  const sh = f.s.timeShield;
  const unlockAt = NOW + 540_000;
  const post = { room: f.room, clientId: uuid(),
    label: "Match result spoiler",
    body: "Bangladesh won by 5 wickets", unlockAt };
  await assert.rejects(sh.post(f.E, post),
    code("unavailable"));
  await assert.rejects(sh.post(f.A,
    { ...post, clientId: uuid(), unlockAt: NOW - 1000 }),
    code("invalid_request")); // unlock must be future
  await assert.rejects(sh.post(f.A,
    { ...post, clientId: uuid(), preview: "x" }),
    code("invalid_request"));
  const made = await sh.post(f.A, post);
  assert.equal(made.state, "sealed");
  assert.equal(made.locked, true);
  assert.equal((await sh.post(f.A, post)).duplicate, true);
  await assert.rejects(sh.post(f.A,
    { ...post, body: "changed" }), code("id_conflict"));
  const sid = made.id;
  // List: metadata only, body never present pre-unlock
  // for others; author sees own body in state.
  const list = await sh.list(f.B, { room: f.room });
  assert.equal(list.shields.length, 1);
  assert.equal(list.shields[0].body, null);
  assert.equal(list.shields[0].locked, true);
  assert.equal(list.shields[0].label, post.label);
  assert.ok(!JSON.stringify(list).includes("wickets"));
  await assert.rejects(sh.list(f.E, { room: f.room }),
    code("unavailable"));
  let st = await sh.state(f.B, { room: f.room, shield: sid });
  assert.equal(st.body, null);
  assert.equal(st.locked, true);
  st = await sh.state(f.A, { room: f.room, shield: sid });
  assert.equal(st.body, post.body);
  await assert.rejects(sh.state(f.B,
    { room: f.room2, shield: sid }), code("unavailable"));
  // Early release is author-only.
  await assert.rejects(sh.release(f.B,
    { room: f.room, shield: sid }), code("unavailable"));
  const second = await sh.post(f.A,
    { room: f.room, clientId: uuid(), label: "early",
      body: "early body", unlockAt });
  assert.equal((await sh.release(f.A,
    { room: f.room, shield: second.id })).state, "released");
  st = await sh.state(f.B, { room: f.room, shield: second.id });
  assert.equal(st.body, "early body");
  assert.equal(st.locked, false);
  // Timestamp unlock: body appears for members at unlockAt.
  f.setNow(unlockAt);
  st = await sh.state(f.B, { room: f.room, shield: sid });
  assert.equal(st.locked, false);
  assert.equal(st.body, post.body);
  const list2 = await sh.list(f.C, { room: f.room });
  assert.ok(list2.shields.every((x) => x.body !== null));
  // Withdraw deletes the body everywhere, author-only,
  // idempotent, no membership needed for the author.
  await assert.rejects(sh.withdraw(f.B,
    { room: f.room, shield: sid }), code("unavailable"));
  assert.equal((await sh.withdraw(f.A,
    { room: f.room, shield: sid })).withdrawn, true);
  assert.equal((await sh.withdraw(f.A,
    { room: f.room, shield: sid })).withdrawn, false);
  st = await sh.state(f.B, { room: f.room, shield: sid });
  assert.equal(st.state, "withdrawn");
  assert.equal(st.body, null);
  const row = (await f.query(
    "SELECT body FROM orbit_shield_posts WHERE id=$1",
    [sid]))[0];
  assert.equal(row.body, null);
  // Retention expiry nulls the body (unlock + 7 d).
  f.setNow(unlockAt + 7 * 86400_000 + 1000);
  const B2 = await f.issue(f.b); // session aged out
  st = await sh.state(B2, { room: f.room, shield: second.id });
  assert.equal(st.state, "expired");
  assert.equal(st.body, null);
});

test("rpc flag-off uniform unavailable + zero writes; flag-on round-trip; privacy + cleanup", async (t) => {
  const f = await fixture(t);
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const op of ALL_OPS) {
    const r = await off(f.A, { version: 1, op, data: {} });
    assert.equal(r.status, 403, op);
    assert.equal(r.body.error.code, "unavailable", op);
  }
  for (const table of ["orbit_bluff_rounds",
      "orbit_bluff_participants", "orbit_bluff_votes",
      "orbit_shield_posts"])
    assert.equal(await f.rows(table), 0, table);
  const on = rpc(f.s, featureFlags(
    "f56_bluff_meter:on,f40_time_shield:on", "lab", false));
  const made = {};
  for (const [op, data] of [
    ["bluff_open", { room: f.room, clientId: uuid(),
      statement: "rpc round", truth: true, ttlSeconds: 300 }],
    ["shield_post", { room: f.room, clientId: uuid(),
      label: "rpc shield", body: "rpc body",
      unlockAt: NOW + 600_000 }],
  ]) {
    const r = await on(f.A, { version: 1, op, data });
    assert.equal(r.status, 200, op + JSON.stringify(r.body));
    made[op] = r.body.result.id;
  }
  const preview = await f.s.privacy.exportPreview(f.A);
  assert.ok(preview.categories.bluffRounds >= 1);
  assert.ok(preview.categories.shieldPosts >= 1);
  assert.equal(Object.keys(preview.categories).length, 90) // +layers/vault (B63-B);
  const deletion = await f.s.privacy.deletionPreview(f.A);
  for (const k of ["bluffRounds", "shieldPosts"])
    assert.equal(deletion.wouldDelete[k],
      preview.categories[k], k);
  assert.equal(Object.keys(deletion.wouldDelete).length, 81);
  const manifest =
    await f.s.privacy.exportManifestPreview(f.A);
  const picked = manifest.sections.flatMap(
    (s) => Object.keys(s.counts));
  for (const k of ["bluffRounds", "shieldPosts"])
    assert.ok(picked.includes(k), k);
  assert.equal(picked.length, 90);
  // Cleanup expires bluff past TTL + shield past
  // retention; tombstones reaped 30 d.
  f.setNow(NOW + 301000);
  let counts = await databaseCleanup(f.db,
    () => f.now()).runOnce();
  assert.equal(counts.bluffExpired, 1);
  // Backdate retention (cleanup refuses a clock far
  // ahead of the database clock).
  await f.query(
    "UPDATE orbit_shield_posts SET unlock_at=$1, expires_at=$2",
    [new Date(NOW), new Date(NOW + 300_000)]);
  counts = await databaseCleanup(f.db, () => f.now()).runOnce();
  assert.equal(counts.shieldExpired, 1);
  const old = new Date(NOW - 31 * 86400_000);
  await f.query(
    "UPDATE orbit_bluff_rounds SET terminal_at=$1", [old]);
  await f.query(
    "UPDATE orbit_shield_posts SET terminal_at=$1", [old]);
  counts = await databaseCleanup(f.db, () => f.now()).runOnce();
  assert.equal(counts.bluffReaped, 1);
  assert.equal(counts.shieldReaped, 1);
});
