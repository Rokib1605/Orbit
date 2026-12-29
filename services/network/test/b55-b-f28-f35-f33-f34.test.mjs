// B55-B F28 Adda Switch (pri36) + F35 Who Said It?
// (pri37) + F33 Inside Joke Dictionary (pri38) + F34
// Pass the Mic (pri39); F24 blocked design-only,
// skipped. Embedded PGlite only; no real-PG/device/
// two-phone/media/call claim, 0/56. F35 quotes are
// consent-submitted by their author only -- the server
// never reads message history/plaintext to source them,
// and results are session-only (deleted at end/expiry).
// F34 is a text turn token: no audio, no recording.
// All text server-readable plaintext until P01+P02.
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
  ["f28_adda_switch", ["switch_propose", "switch_state",
    "switch_vote", "switch_unvote", "switch_cancel"]],
  ["f35_who_said_it", ["said_open", "said_join",
    "said_submit", "said_start", "said_state",
    "said_guess", "said_reveal", "said_next",
    "said_leave", "said_end"]],
  ["f33_inside_joke", ["joke_propose", "joke_consent",
    "joke_list", "joke_withdraw"]],
  ["f34_pass_the_mic", ["mic_open", "mic_join",
    "mic_start", "mic_state", "mic_pass", "mic_leave",
    "mic_end"]],
];
const ALL_OPS = FLAGS.flatMap(([, ops]) => ops);
const NOW = Date.UTC(2026, 11, 28, 5, 0);

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b, c, d, e] = [uuid(), uuid(), uuid(), uuid(),
    uuid()];
  const dev = new Map([a, b, c, d, e].map((id) =>
    [id, uuid()]));
  const room = uuid(), room2 = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of [a, b, c, d, e]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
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
  const [A, B, C, D, E] = await Promise.all(
    [issue(a), issue(b), issue(c), issue(d), issue(e)]);
  const rows = async (table) => (await db.transaction((q) =>
    q.query(`SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, c, d, e, A, B, C, D, E, room,
    room2, rows, query, setNow: (v) => { now = v; },
    now: () => now };
}

test("flags: all four default off, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B)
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

test("F28 switch: private threshold/votes, isolation, unvote, cancel, expiry", async (t) => {
  const f = await fixture(t);
  const sw = f.s.addaSwitch;
  const propose = { room: f.room, clientId: uuid(),
    topic: "River stories", threshold: 3, ttlSeconds: 3600 };
  await assert.rejects(sw.propose(f.E, propose),
    code("unavailable")); // non-member, no oracle
  await assert.rejects(sw.propose(f.A,
    { ...propose, clientId: uuid(), threshold: 5 }),
    code("invalid_request")); // above member count
  await assert.rejects(sw.propose(f.A,
    { ...propose, clientId: uuid(), extra: 1 }),
    code("invalid_request"));
  const made = await sw.propose(f.A, propose);
  assert.equal(made.duplicate, false);
  assert.equal(made.state, "open");
  assert.equal((await sw.propose(f.A, propose)).duplicate,
    true);
  await assert.rejects(sw.propose(f.A,
    { ...propose, topic: "Other" }), code("id_conflict"));
  await assert.rejects(sw.propose(f.B,
    { ...propose, clientId: uuid() }), code("id_conflict"));
  // Threshold + vote count + voters are private: only the
  // proposer sees the threshold, nobody sees a count.
  const seenB = await sw.state(f.B, { room: f.room });
  assert.equal(seenB.proposal.topic, "River stories");
  assert.equal(seenB.proposal.threshold, null);
  assert.equal(seenB.proposal.votes, undefined);
  assert.equal(seenB.proposal.ownVoted, false);
  assert.equal((await sw.state(f.A, { room: f.room }))
    .proposal.threshold, 3);
  assert.equal(seenB.currentTopic, null);
  // Cross-room + non-member: uniform unavailable, no leak.
  await assert.rejects(sw.vote(f.B,
    { room: f.room2, proposal: made.id, clientId: uuid() }),
    code("unavailable"));
  await assert.rejects(sw.state(f.E, { room: f.room }),
    code("unavailable"));
  assert.equal((await sw.state(f.A, { room: f.room2 }))
    .proposal, null);
  // Proposer auto-voted (1/3); B votes (2/3), replay safe.
  const voteB = { room: f.room, proposal: made.id,
    clientId: uuid() };
  assert.equal((await sw.vote(f.B, voteB)).state, "open");
  assert.equal((await sw.vote(f.B, voteB)).duplicate, true);
  assert.equal((await sw.vote(f.B,
    { ...voteB, clientId: uuid() })).duplicate, true);
  assert.equal(await f.rows("orbit_switch_votes"), 2);
  // Unvote then re-vote; C reaches the threshold.
  assert.equal((await sw.unvote(f.B,
    { room: f.room, proposal: made.id })).removed, true);
  assert.equal((await sw.vote(f.B,
    { room: f.room, proposal: made.id, clientId: uuid() }))
    .state, "open");
  const switched = await sw.vote(f.C,
    { room: f.room, proposal: made.id, clientId: uuid() });
  assert.equal(switched.state, "switched");
  assert.equal(switched.votes, undefined);
  // Votes deleted at switch; topic is room-local current.
  assert.equal(await f.rows("orbit_switch_votes"), 0);
  const after = await sw.state(f.D, { room: f.room });
  assert.equal(after.proposal, null);
  assert.equal(after.currentTopic, "River stories");
  assert.equal((await sw.state(f.A, { room: f.room2 }))
    .currentTopic, null);
  await assert.rejects(sw.unvote(f.B,
    { room: f.room, proposal: made.id }), code("unavailable"));
  // Cancel + expiry paths.
  const second = await sw.propose(f.B,
    { room: f.room, clientId: uuid(), topic: "Games",
      threshold: 2, ttlSeconds: 60 });
  await assert.rejects(sw.cancel(f.A,
    { room: f.room, proposal: second.id }),
    code("unavailable")); // proposer only
  assert.equal((await sw.cancel(f.B,
    { room: f.room, proposal: second.id })).cancelled, true);
  assert.equal((await sw.cancel(f.B,
    { room: f.room, proposal: second.id })).cancelled, false);
  const third = await sw.propose(f.A,
    { room: f.room, clientId: uuid(), topic: "Food",
      threshold: 2, ttlSeconds: 60 });
  f.setNow(NOW + 61000);
  await assert.rejects(sw.vote(f.B,
    { room: f.room, proposal: third.id, clientId: uuid() }),
    code("unavailable"));
  assert.equal((await sw.state(f.A, { room: f.room }))
    .proposal, null);
});

test("F35 who said it: consented own quotes only, session-only results, withdrawal", async (t) => {
  const f = await fixture(t);
  const g = f.s.whoSaidIt;
  const open = { room: f.room, clientId: uuid(),
    ttlSeconds: 3600 };
  const made = await g.open(f.A, open);
  assert.equal(made.state, "collecting");
  assert.equal((await g.open(f.A, open)).duplicate, true);
  await assert.rejects(g.open(f.B,
    { ...open, clientId: uuid() }), code("id_conflict"));
  const sid = made.id;
  // Non-participant member + non-member: unavailable.
  await assert.rejects(g.state(f.D,
    { room: f.room, session: sid }), code("unavailable"));
  await assert.rejects(g.join(f.E,
    { room: f.room, session: sid, clientId: uuid() }),
    code("unavailable"));
  await g.join(f.B, { room: f.room, session: sid,
    clientId: uuid() });
  await g.join(f.C, { room: f.room, session: sid,
    clientId: uuid() });
  // Quotes are own-word submissions only: no author field
  // is accepted, so nobody can submit for someone else.
  await assert.rejects(g.submit(f.B,
    { room: f.room, session: sid, clientId: uuid(),
      quote: "not mine", author: f.c }),
    code("invalid_request"));
  const subA = { room: f.room, session: sid,
    clientId: uuid(), quote: "Cha first, adda later" };
  await g.submit(f.A, subA);
  assert.equal((await g.submit(f.A, subA)).duplicate, true);
  await assert.rejects(g.submit(f.A,
    { ...subA, quote: "changed" }), code("id_conflict"));
  await assert.rejects(g.submit(f.A,
    { ...subA, clientId: uuid(), quote: "second" }),
    code("id_conflict")); // one quote per author
  await g.submit(f.B, { room: f.room, session: sid,
    clientId: uuid(), quote: "River breeze wins" });
  // Start needs >=3 quotes; host only.
  await assert.rejects(g.start(f.A,
    { room: f.room, session: sid }), code("unavailable"));
  await g.submit(f.C, { room: f.room, session: sid,
    clientId: uuid(), quote: "Last train home" });
  await assert.rejects(g.start(f.B,
    { room: f.room, session: sid }), code("unavailable"));
  assert.equal((await g.start(f.A,
    { room: f.room, session: sid })).state, "playing");
  // Round 1 = A's quote, author hidden.
  let st = await g.state(f.B, { room: f.room, session: sid });
  assert.equal(st.currentQuote, "Cha first, adda later");
  assert.equal(st.author, undefined);
  assert.deepEqual(new Set(st.candidates),
    new Set([f.a, f.b, f.c]));
  const guessB = { room: f.room, session: sid,
    clientId: uuid(), guess: f.a };
  await g.guess(f.B, guessB);
  assert.equal((await g.guess(f.B, guessB)).duplicate, true);
  await assert.rejects(g.guess(f.B,
    { ...guessB, guess: f.c }), code("id_conflict"));
  await g.guess(f.C, { room: f.room, session: sid,
    clientId: uuid(), guess: f.b });
  const revealed = await g.reveal(f.A,
    { room: f.room, session: sid });
  assert.equal(revealed.author, f.a);
  assert.deepEqual(revealed.correct, [f.b]);
  // C leaves mid-game: unplayed own quote withdrawn.
  assert.equal((await g.leave(f.C,
    { room: f.room, session: sid })).left, true);
  await assert.rejects(g.state(f.C,
    { room: f.room, session: sid }), code("unavailable"));
  await g.next(f.A, { room: f.room, session: sid });
  st = await g.state(f.A, { room: f.room, session: sid });
  assert.equal(st.currentQuote, "River breeze wins");
  await g.guess(f.A, { room: f.room, session: sid,
    clientId: uuid(), guess: f.b });
  await g.reveal(f.A, { room: f.room, session: sid });
  const finished = await g.next(f.A,
    { room: f.room, session: sid });
  assert.equal(finished.state, "finished");
  const scores = Object.fromEntries(
    finished.scores.map((s) => [s.account, s.score]));
  assert.equal(scores[f.a], 1);
  assert.equal(scores[f.b], 1);
  // Session-only: quotes + guesses deleted at finish.
  assert.equal(await f.rows("orbit_said_quotes"), 0);
  assert.equal(await f.rows("orbit_said_guesses"), 0);
  st = await g.state(f.A, { room: f.room, session: sid });
  assert.equal(st.state, "finished");
  assert.equal(st.currentQuote, null);
  assert.equal(st.scores, null);
  // End + expiry also delete quotes.
  const again = await g.open(f.A,
    { room: f.room, clientId: uuid(), ttlSeconds: 300 });
  await g.submit(f.A, { room: f.room, session: again.id,
    clientId: uuid(), quote: "gone soon" });
  assert.equal((await g.end(f.A,
    { room: f.room, session: again.id })).state, "ended");
  assert.equal(await f.rows("orbit_said_quotes"), 0);
  const third = await g.open(f.A,
    { room: f.room, clientId: uuid(), ttlSeconds: 300 });
  await g.submit(f.A, { room: f.room, session: third.id,
    clientId: uuid(), quote: "expire me" });
  f.setNow(NOW + 301000);
  st = await g.state(f.A, { room: f.room, session: third.id });
  assert.equal(st.state, "expired");
  assert.equal(await f.rows("orbit_said_quotes"), 0);
});

test("F33 joke dictionary: consent to add, withdrawal removes everywhere", async (t) => {
  const f = await fixture(t);
  const j = f.s.insideJoke;
  // Subject entry: only the subject can consent-activate.
  const propose = { room: f.room, clientId: uuid(),
    term: "Cha Captain", meaning: "Always orders tea first",
    subject: f.b };
  const made = await j.propose(f.A, propose);
  assert.equal(made.state, "pending");
  assert.equal((await j.propose(f.A, propose)).duplicate,
    true);
  await assert.rejects(j.propose(f.A,
    { ...propose, meaning: "changed" }), code("id_conflict"));
  await assert.rejects(j.propose(f.C,
    { ...propose, clientId: uuid(), term: "cha captain" }),
    code("id_conflict")); // term clash, case-insensitive
  await assert.rejects(j.propose(f.A,
    { ...propose, clientId: uuid(), term: "Self",
      subject: f.a }), code("invalid_request"));
  await assert.rejects(j.propose(f.A,
    { ...propose, clientId: uuid(), term: "Ghost",
      subject: f.e }), code("unavailable"));
  // Proposer/other member cannot consent for the subject.
  await assert.rejects(j.consent(f.A,
    { room: f.room, entry: made.id, clientId: uuid() }),
    code("unavailable"));
  await assert.rejects(j.consent(f.C,
    { room: f.room, entry: made.id, clientId: uuid() }),
    code("unavailable"));
  const consentB = { room: f.room, entry: made.id,
    clientId: uuid() };
  assert.equal((await j.consent(f.B, consentB)).state,
    "active");
  assert.equal((await j.consent(f.B, consentB)).duplicate,
    true);
  // Cross-room + non-member isolation.
  await assert.rejects(j.list(f.E, { room: f.room }),
    code("unavailable"));
  assert.equal((await j.list(f.A, { room: f.room2 }))
    .entries.length, 0);
  assert.equal((await j.list(f.D, { room: f.room }))
    .entries.length, 1);
  // Unrelated member cannot withdraw; subject can, and
  // withdrawal removes everywhere (text nulled, unlisted).
  await assert.rejects(j.withdraw(f.D,
    { room: f.room, entry: made.id }), code("unavailable"));
  assert.equal((await j.withdraw(f.B,
    { room: f.room, entry: made.id })).withdrawn, true);
  assert.equal((await j.withdraw(f.B,
    { room: f.room, entry: made.id })).withdrawn, false);
  assert.equal((await j.list(f.A, { room: f.room }))
    .entries.length, 0);
  const row = (await f.query(
    "SELECT term, meaning, state FROM orbit_joke_entries WHERE id=$1",
    [made.id]))[0];
  assert.deepEqual([row.term, row.meaning, row.state],
    [null, null, "withdrawn"]);
  assert.equal(await f.rows("orbit_joke_consents"), 0);
  // Term freed after withdrawal; no-subject entry needs a
  // second member's consent, proposer cannot self-consent.
  const again = await j.propose(f.C,
    { room: f.room, clientId: uuid(), term: "Cha Captain",
      meaning: "Tea first, always", subject: null });
  await assert.rejects(j.consent(f.C,
    { room: f.room, entry: again.id, clientId: uuid() }),
    code("unavailable"));
  assert.equal((await j.consent(f.D,
    { room: f.room, entry: again.id, clientId: uuid() }))
    .state, "active");
  // Consenter withdrawal also removes everywhere.
  assert.equal((await j.withdraw(f.D,
    { room: f.room, entry: again.id })).withdrawn, true);
  assert.equal((await j.list(f.A, { room: f.room }))
    .entries.length, 0);
});

test("F34 pass the mic: turn order enforced, partial participation, no recording", async (t) => {
  const f = await fixture(t);
  const mic = f.s.passTheMic;
  const open = { room: f.room, clientId: uuid(),
    ttlSeconds: 3600 };
  const made = await mic.open(f.A, open);
  assert.equal(made.state, "lobby");
  assert.equal((await mic.open(f.A, open)).duplicate, true);
  await assert.rejects(mic.open(f.B,
    { ...open, clientId: uuid() }), code("id_conflict"));
  const sid = made.id;
  // Partial participation: D never joins and cannot see
  // the session; start needs >=2 participants.
  await assert.rejects(mic.start(f.A,
    { room: f.room, session: sid }), code("unavailable"));
  await mic.join(f.B, { room: f.room, session: sid,
    clientId: uuid() });
  await mic.join(f.C, { room: f.room, session: sid,
    clientId: uuid() });
  await assert.rejects(mic.state(f.D,
    { room: f.room, session: sid }), code("unavailable"));
  await assert.rejects(mic.start(f.B,
    { room: f.room, session: sid }), code("unavailable"));
  assert.equal((await mic.start(f.A,
    { room: f.room, session: sid })).state, "live");
  let st = await mic.state(f.B, { room: f.room, session: sid });
  assert.deepEqual(st.order, [f.a, f.b, f.c]);
  assert.equal(st.current, f.a);
  // No surprise recording: a recording field is refused.
  await assert.rejects(mic.pass(f.A,
    { room: f.room, session: sid, clientId: uuid(),
      note: "hi", recording: true }),
    code("invalid_request"));
  // Only the holder can pass.
  await assert.rejects(mic.pass(f.B,
    { room: f.room, session: sid, clientId: uuid(),
      note: "me first" }), code("unavailable"));
  const passA = { room: f.room, session: sid,
    clientId: uuid(), note: "Opening adda" };
  const passed = await mic.pass(f.A, passA);
  assert.equal(passed.current, f.b);
  assert.equal((await mic.pass(f.A, passA)).duplicate, true);
  await assert.rejects(mic.pass(f.A,
    { ...passA, note: "changed" }), code("id_conflict"));
  await mic.pass(f.B, { room: f.room, session: sid,
    clientId: uuid(), note: "" });
  st = await mic.state(f.C, { room: f.room, session: sid });
  assert.equal(st.current, f.c);
  assert.equal(st.notes.length, 2);
  assert.equal(st.notes[0].note, "Opening adda");
  // Holder leaving advances the turn; rotation wraps.
  assert.equal((await mic.leave(f.C,
    { room: f.room, session: sid })).left, true);
  st = await mic.state(f.A, { room: f.room, session: sid });
  assert.equal(st.current, f.a);
  assert.deepEqual(st.order, [f.a, f.b]);
  // End nulls notes at rest; repeat end idempotent.
  assert.equal((await mic.end(f.A,
    { room: f.room, session: sid })).state, "finished");
  assert.equal((await mic.end(f.A,
    { room: f.room, session: sid })).ended, false);
  const notes = await f.query(
    "SELECT note FROM orbit_mic_turns WHERE session_id=$1",
    [sid]);
  assert.ok(notes.every((n) => n.note === null));
  // Expiry path.
  const again = await mic.open(f.A,
    { room: f.room, clientId: uuid(), ttlSeconds: 300 });
  await mic.join(f.B, { room: f.room, session: again.id,
    clientId: uuid() });
  await mic.start(f.A, { room: f.room, session: again.id });
  await mic.pass(f.A, { room: f.room, session: again.id,
    clientId: uuid(), note: "expire me" });
  f.setNow(NOW + 301000);
  st = await mic.state(f.A, { room: f.room, session: again.id });
  assert.equal(st.state, "expired");
  assert.equal(st.notes.length, 0);
});

test("rpc flag-off uniform unavailable + zero writes; flag-on round-trip; privacy + cleanup", async (t) => {
  const f = await fixture(t);
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const op of ALL_OPS) {
    const r = await off(f.A, { version: 1, op, data: {} });
    assert.equal(r.status, 403, op);
    assert.equal(r.body.error.code, "unavailable", op);
  }
  for (const table of ["orbit_switch_proposals",
      "orbit_switch_votes", "orbit_said_sessions",
      "orbit_said_participants", "orbit_said_quotes",
      "orbit_said_guesses", "orbit_joke_entries",
      "orbit_joke_consents", "orbit_mic_sessions",
      "orbit_mic_participants", "orbit_mic_turns"])
    assert.equal(await f.rows(table), 0, table);
  const on = rpc(f.s, featureFlags(
    "f28_adda_switch:on,f35_who_said_it:on," +
    "f33_inside_joke:on,f34_pass_the_mic:on",
    "lab", false));
  const made = {};
  for (const [op, data] of [
    ["switch_propose", { room: f.room, clientId: uuid(),
      topic: "Games", threshold: 2, ttlSeconds: 60 }],
    ["said_open", { room: f.room, clientId: uuid(),
      ttlSeconds: 300 }],
    ["joke_propose", { room: f.room, clientId: uuid(),
      term: "Cha Captain", meaning: "Tea first",
      subject: null }],
    ["mic_open", { room: f.room, clientId: uuid(),
      ttlSeconds: 300 }],
  ]) {
    const r = await on(f.A, { version: 1, op, data });
    assert.equal(r.status, 200, op + JSON.stringify(r.body));
    made[op] = r.body.result.id;
  }
  const preview = await f.s.privacy.exportPreview(f.A);
  assert.ok(preview.categories.switchProposals >= 1);
  assert.ok(preview.categories.saidSessions >= 1);
  assert.ok(preview.categories.jokeEntries >= 1);
  assert.ok(preview.categories.micSessions >= 1);
  const deletion = await f.s.privacy.deletionPreview(f.A);
  for (const k of ["switchProposals", "saidSessions",
      "jokeEntries", "micSessions"])
    assert.equal(deletion.wouldDelete[k],
      preview.categories[k], k);
  const manifest =
    await f.s.privacy.exportManifestPreview(f.A);
  const picked = manifest.sections.flatMap(
    (s) => Object.keys(s.counts));
  for (const k of ["switchProposals", "saidSessions",
      "jokeEntries", "micSessions"])
    assert.ok(picked.includes(k), k);
  // Cleanup: switch/said/mic expire past TTL (quotes and
  // notes removed), joke withdrawn, tombstones reaped 30d.
  await f.s.insideJoke.withdraw(f.A,
    { room: f.room, entry: made.joke_propose });
  f.setNow(NOW + 301000);
  let counts = await databaseCleanup(f.db,
    () => f.now()).runOnce();
  assert.equal(counts.switchExpired, 1);
  assert.equal(counts.saidExpired, 1);
  assert.equal(counts.micExpired, 1);
  const old = new Date(NOW - 31 * 86400_000);
  for (const table of ["orbit_switch_proposals",
      "orbit_said_sessions", "orbit_mic_sessions"])
    await f.query(`UPDATE ${table} SET terminal_at=$1`, [old]);
  await f.query(
    "UPDATE orbit_joke_entries SET terminal_at=$1", [old]);
  counts = await databaseCleanup(f.db, () => f.now()).runOnce();
  assert.equal(counts.switchReaped, 1);
  assert.equal(counts.saidReaped, 1);
  assert.equal(counts.jokeReaped, 1);
  assert.equal(counts.micReaped, 1);
});
