// B56-A adversarial: F28/F35/F33/F34 (B55-B) residuals.
// Embedded PGlite only; flags/gates unchanged, 0/56.
// All text server-readable plaintext; base64 is not
// encryption. No production/crypto/auth/capacity claim.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";

const code = (c) => (e) => e.code === c;
const NOW = Date.UTC(2026, 11, 28, 5, 0);
const EMOJI = "\u{1F600}"; // 1 code point, 2 UTF-16 units
const LONE = "bad\uD800";

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b, c, d, e] = [uuid(), uuid(), uuid(), uuid(),
    uuid()];
  const dev = new Map([a, b, c, d, e].map((id) =>
    [id, uuid()]));
  const room = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of [a, b, c, d, e]) {
      await q.query(
        "INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c, d])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
  });
  const s = sessions(db, () => now);
  const issue = async (id) => (await s.issue(
    { issuer: "test", subject: id,
      deviceId: dev.get(id) })).access;
  const [A, B, C, D, E] = await Promise.all(
    [issue(a), issue(b), issue(c), issue(d), issue(e)]);
  const rows = async (table) => (await db.transaction((q) =>
    q.query(`SELECT count(*)::int AS n FROM ${table}`)))
    .rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, c, d, e, A, B, C, D, E, room,
    rows, query, setNow: (v) => { now = v; } };
}

test("BB56-1 text caps count code points, lone surrogates refused (F28/F35/F33/F34)", async (t) => {
  const f = await fixture(t);
  const sw = f.s.addaSwitch, g = f.s.whoSaidIt,
    j = f.s.insideJoke, mic = f.s.passTheMic;
  // At the DB char_length cap in code points: accepted.
  const made = await sw.propose(f.A, { room: f.room,
    clientId: uuid(), topic: EMOJI.repeat(80),
    threshold: 2, ttlSeconds: 3600 });
  assert.equal(made.topic, EMOJI.repeat(80));
  await assert.rejects(sw.propose(f.A, { room: f.room,
    clientId: uuid(), topic: EMOJI.repeat(81),
    threshold: 2, ttlSeconds: 3600 }),
    code("invalid_request")); // one code point over
  await sw.cancel(f.A, { room: f.room, proposal: made.id });
  await assert.rejects(sw.propose(f.A, { room: f.room,
    clientId: uuid(), topic: LONE, threshold: 2,
    ttlSeconds: 3600 }), code("invalid_request"));
  const entry = await j.propose(f.A, { room: f.room,
    clientId: uuid(), term: EMOJI.repeat(60),
    meaning: EMOJI.repeat(280), subject: null });
  assert.equal(entry.term, EMOJI.repeat(60));
  await assert.rejects(j.propose(f.A, { room: f.room,
    clientId: uuid(), term: LONE, meaning: "x",
    subject: null }), code("invalid_request"));
  const said = await g.open(f.A, { room: f.room,
    clientId: uuid(), ttlSeconds: 3600 });
  await g.join(f.B, { room: f.room, session: said.id,
    clientId: uuid() });
  assert.equal((await g.submit(f.A, { room: f.room,
    session: said.id, clientId: uuid(),
    quote: EMOJI.repeat(280) })).submitted, true);
  await assert.rejects(g.submit(f.B, { room: f.room,
    session: said.id, clientId: uuid(), quote: LONE }),
    code("invalid_request"));
  const m = await mic.open(f.A, { room: f.room,
    clientId: uuid(), ttlSeconds: 3600 });
  await mic.join(f.B, { room: f.room, session: m.id,
    clientId: uuid() });
  await mic.start(f.A, { room: f.room, session: m.id });
  assert.equal((await mic.pass(f.A, { room: f.room,
    session: m.id, clientId: uuid(),
    note: EMOJI.repeat(500) })).duplicate, false);
  await assert.rejects(mic.pass(f.B, { room: f.room,
    session: m.id, clientId: uuid(), note: LONE }),
    code("invalid_request"));
});

test("BB56-2/4 who-said-it candidates order + host leave", async (t) => {
  const f = await fixture(t);
  const g = f.s.whoSaidIt, mic = f.s.passTheMic;
  const byId = new Map([[f.a, f.A], [f.b, f.B], [f.c, f.C]]);
  const sorted = [f.a, f.b, f.c].sort();
  const said = await g.open(f.A, { room: f.room,
    clientId: uuid(), ttlSeconds: 3600 });
  await g.join(f.B, { room: f.room, session: said.id,
    clientId: uuid() });
  await g.join(f.C, { room: f.room, session: said.id,
    clientId: uuid() });
  // Submit in reverse sorted order: submission order must
  // not be recoverable from candidates + round (that pair
  // named the current author exactly).
  for (const id of [...sorted].reverse())
    await g.submit(byId.get(id), { room: f.room,
      session: said.id, clientId: uuid(),
      quote: `quote-${id}` });
  await g.start(f.A, { room: f.room, session: said.id });
  await t.test("candidates carry no submission order",
    async () => {
      const st = await g.state(f.B, { room: f.room,
        session: said.id });
      assert.deepEqual(st.candidates, sorted);
      assert.equal(st.round, 1);
      assert.notEqual(st.candidates[st.round - 1],
        sorted[2]); // round-1 author is first submitter
    });
  await t.test("said host cannot leave a live game hostless",
    async () => {
      await assert.rejects(g.leave(f.A, { room: f.room,
        session: said.id }), code("unavailable"));
      // Host exit remains: end works, quotes deleted.
      assert.equal((await g.end(f.A, { room: f.room,
        session: said.id })).state, "ended");
      assert.equal(await f.rows("orbit_said_quotes"), 0);
    });
  await t.test("mic host cannot leave a live session hostless",
    async () => {
      const m = await mic.open(f.A, { room: f.room,
        clientId: uuid(), ttlSeconds: 3600 });
      await mic.join(f.B, { room: f.room, session: m.id,
        clientId: uuid() });
      await mic.start(f.A, { room: f.room, session: m.id });
      await assert.rejects(mic.leave(f.A, { room: f.room,
        session: m.id }), code("unavailable"));
      assert.equal((await mic.leave(f.B, { room: f.room,
        session: m.id })).left, true);
      assert.equal((await mic.end(f.A, { room: f.room,
        session: m.id })).state, "finished");
    });
});

test("BB56-3 refused op on expired row still expires it (votes/quotes/notes gone)", async (t) => {
  const f = await fixture(t);
  const sw = f.s.addaSwitch, g = f.s.whoSaidIt,
    mic = f.s.passTheMic;
  const prop = await sw.propose(f.A, { room: f.room,
    clientId: uuid(), topic: "Games", threshold: 3,
    ttlSeconds: 60 });
  await sw.vote(f.B, { room: f.room, proposal: prop.id,
    clientId: uuid() });
  f.setNow(NOW + 61_000);
  await assert.rejects(sw.vote(f.C, { room: f.room,
    proposal: prop.id, clientId: uuid() }),
    code("unavailable"));
  // Checked directly, before any state op could settle it:
  // the refusal must not roll the expiry back.
  assert.equal(await f.rows("orbit_switch_votes"), 0);
  assert.equal((await f.query(
    "SELECT state FROM orbit_switch_proposals WHERE id=$1",
    [prop.id]))[0].state, "expired");
  const said = await g.open(f.A, { room: f.room,
    clientId: uuid(), ttlSeconds: 300 });
  await g.submit(f.A, { room: f.room, session: said.id,
    clientId: uuid(), quote: "expire me" });
  const m = await mic.open(f.A, { room: f.room,
    clientId: uuid(), ttlSeconds: 300 });
  await mic.join(f.B, { room: f.room, session: m.id,
    clientId: uuid() });
  await mic.start(f.A, { room: f.room, session: m.id });
  await mic.pass(f.A, { room: f.room, session: m.id,
    clientId: uuid(), note: "expire me" });
  f.setNow(NOW + 61_000 + 301_000);
  // Non-participant member state read is refused, but the
  // expired session's quotes must still be deleted.
  await assert.rejects(g.state(f.D, { room: f.room,
    session: said.id }), code("unavailable"));
  assert.equal(await f.rows("orbit_said_quotes"), 0);
  assert.equal((await f.query(
    "SELECT state FROM orbit_said_sessions WHERE id=$1",
    [said.id]))[0].state, "expired");
  await assert.rejects(mic.pass(f.B, { room: f.room,
    session: m.id, clientId: uuid(), note: "late" }),
    code("unavailable"));
  const notes = await f.query(
    "SELECT note FROM orbit_mic_turns WHERE session_id=$1",
    [m.id]);
  assert.ok(notes.every((n) => n.note === null));
  assert.equal((await f.query(
    "SELECT state FROM orbit_mic_sessions WHERE id=$1",
    [m.id]))[0].state, "expired");
});

test("BB56-5/6 joke subject in privacy counts; switch replay ownVoted", async (t) => {
  const f = await fixture(t);
  await t.test("subject-only joke entry counted for subject",
    async () => {
      await f.s.insideJoke.propose(f.A, { room: f.room,
        clientId: uuid(), term: "Cha Captain",
        meaning: "Tea first", subject: f.b });
      const preview = await f.s.privacy.exportPreview(f.B);
      assert.ok(preview.categories.jokeEntries >= 1,
        JSON.stringify(preview.categories));
      const deletion =
        await f.s.privacy.deletionPreview(f.B);
      assert.equal(deletion.wouldDelete.jokeEntries,
        preview.categories.jokeEntries);
    });
  await t.test("propose replay reports proposer's own vote",
    async () => {
      const propose = { room: f.room, clientId: uuid(),
        topic: "Games", threshold: 3, ttlSeconds: 3600 };
      const made = await f.s.addaSwitch.propose(f.A, propose);
      assert.equal(made.ownVoted, true);
      const replay = await f.s.addaSwitch.propose(f.A, propose);
      assert.equal(replay.duplicate, true);
      assert.equal(replay.state, "open");
      assert.equal(replay.ownVoted, true);
    });
});
