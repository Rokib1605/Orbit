// B51-B F12 Blind Typing (f12_blind_typing, migration 051) +
// F19 Interactive Messages (f19_interactive, migration 052).
// Embedded PGlite only; no real-PG/device/push/two-phone claim,
// 0/56 promoted. Contract b3-c-contracts sections 4 + 6 (pri 8
// + 10, last of that batch after F01 in B50-B). F12: mutual
// opt-in direct-room blind rounds, commit escrow, atomic
// reveal as normal messages or neither, revoke/timeout
// discards both, typing suppressed in-round. Lab commits are
// server-readable base64 envelopes (plaintext-labelled, NOT
// blind to the server, base64 is not encryption) until the
// P02 hard gate (MLS commit/reveal, no plaintext fallback).
// F19: versioned payload lives INSIDE the opaque envelope;
// the server never parses it. interactive_send appends an
// ordered interactive event, interactive_respond one result
// event per account per target. Lab envelopes plaintext-
// labelled until P02.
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
const BLIND_OPS = ["blind_open", "blind_state", "blind_commit",
  "blind_revoke"];
const INTER_OPS = ["interactive_send", "interactive_respond"];
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const MIN = 60000;
const env = (text) => Buffer.from(text).toString("base64url");

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b, c] = [uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c].map((id) => [id, uuid()]));
  const dev2 = uuid(); // a's second device
  const direct = uuid(), group = uuid();
  let now = NOW;
  await db.transaction(async (q) => {
    for (const id of [a, b, c]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query(
      "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [dev2, a]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)",
      [direct, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [direct, id]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [group, a]);
    for (const id of [a, b, c])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [group, id]);
  });
  const s = sessions(db, () => now);
  const issue = async (id, deviceId = dev.get(id)) => (await s.issue(
    { issuer: "test", subject: id, deviceId })).access;
  const [A, B, C, A2] = await Promise.all(
    [issue(a), issue(b), issue(c), issue(a, dev2)]);
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  return { db, s, a, b, c, A, B, C, A2, direct, group, rows,
    query, issue, dev, setNow: (v) => { now = v; } };
}
const open = (f, access, clientId, over = {}) =>
  f.s.blind.open(access,
    { room: f.direct, rev: 1, clientId, ...over });
const bstate = (f, access, over = {}) =>
  f.s.blind.state(access, { room: f.direct, ...over });
const commit = (f, access, round, clientId, text, over = {}) =>
  f.s.blind.commit(access, { room: f.direct, round, rev: 1,
    clientId, envelope: env(text), ...over });

test("flags: f12_blind_typing + f19_interactive default off, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B)
  for (const [flag, ops] of [["f12_blind_typing", BLIND_OPS],
      ["f19_interactive", INTER_OPS]]) {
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
    OIDC_CLIENT_SECRET: "secret",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  for (const flag of ["f12_blind_typing", "f19_interactive"]) {
    assert.throws(() => loadConfig({ ...staging,
      ADDA_FLAGS: `${flag}:on` }),
      new RegExp(`${flag} in staging requires ADDA_SYNTHETIC_DATA=1`));
    assert.throws(() => loadConfig({ ...staging,
      ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
      ADDA_FLAGS: `${flag}:on` }), new RegExp(flag));
  }
});

test("F12 mutual opt-in + atomic reveal: neither draft visible before both commit, both land seq-ordered, escrow deleted", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await bstate(f, f.A),
    { room: f.direct, round: null, rev: null, state: "off",
      expiresAt: null, ownCommitted: false,
      peerCommitted: false, events: null });
  const openA = uuid(), openB = uuid();
  const first = await open(f, f.A, openA);
  assert.equal(first.state, "waiting_peer");
  assert.equal(first.duplicate, false);
  assert.equal(Date.parse(first.expiresAt), NOW + 5 * MIN);
  // Peer is invited (round existence is the one allowed leak);
  // initiator replay is duplicate, a second distinct open
  // from either side before consent completes conflicts.
  assert.equal((await bstate(f, f.B)).state, "invited");
  assert.equal((await bstate(f, f.B)).round, first.round);
  assert.equal((await open(f, f.A, openA)).duplicate, true);
  await assert.rejects(open(f, f.A, uuid()), code("id_conflict"));
  // Commit before mutual consent is unavailable.
  await assert.rejects(commit(f, f.A, first.round, uuid(), "early"),
    code("unavailable"));
  f.setNow(NOW + MIN);
  const second = await open(f, f.B, openB);
  assert.equal(second.state, "composing");
  assert.equal(second.round, first.round);
  // Round clock runs 5 min from mutual consent.
  assert.equal(Date.parse(second.expiresAt), NOW + 6 * MIN);
  assert.equal((await open(f, f.B, openB)).duplicate, true);
  await assert.rejects(open(f, f.B, uuid()), code("id_conflict"));
  // A commits: B learns only that A committed -- no envelope,
  // no length, nothing in sync/history.
  const commitA = uuid(), commitB = uuid();
  const c1 = await commit(f, f.A, first.round, commitA, "blind A");
  assert.deepEqual(
    { state: c1.state, duplicate: c1.duplicate, events: c1.events },
    { state: "committed", duplicate: false, events: null });
  const seenB = await bstate(f, f.B);
  assert.equal(seenB.state, "composing");
  assert.equal(seenB.peerCommitted, true);
  assert.equal(seenB.ownCommitted, false);
  assert.equal(JSON.stringify(seenB).includes(env("blind A")), false);
  const syncB = await f.s.delivery.sync(f.B, { room: f.direct });
  assert.equal(syncB.events.length, 0);
  // Exact replay duplicate; different payload / new clientId
  // for a second commit conflict.
  assert.equal((await commit(f, f.A, first.round, commitA,
    "blind A")).duplicate, true);
  await assert.rejects(commit(f, f.A, first.round, commitA, "changed"),
    code("id_conflict"));
  await assert.rejects(commit(f, f.A, first.round, uuid(), "again"),
    code("id_conflict"));
  // B commits: atomic reveal, both normal messages, escrow gone.
  const c2 = await commit(f, f.B, first.round, commitB, "blind B!");
  assert.equal(c2.state, "revealed");
  assert.equal(c2.events.length, 2);
  assert.deepEqual(c2.events.map((e) => e.seq), [1, 2]);
  assert.deepEqual(c2.events.map((e) => e.sender), [f.a, f.b]);
  assert.deepEqual(c2.events.map((e) => e.clientId),
    [commitA, commitB]);
  assert.equal(await f.rows("orbit_blind_commits"), 0);
  const syncA = await f.s.delivery.sync(f.A, { room: f.direct });
  assert.deepEqual(syncA.events.map((e) => e.kind),
    ["message", "message"]);
  assert.deepEqual(syncA.events.map((e) => e.envelope),
    [env("blind A"), env("blind B!")]);
  // Both sides poll the same revealed result; commit replay
  // after reveal returns it instead of duplicating messages.
  for (const access of [f.A, f.B]) {
    const st = await bstate(f, access);
    assert.equal(st.state, "revealed");
    assert.deepEqual(st.events, c2.events);
  }
  const replay = await commit(f, f.B, first.round, commitB, "blind B!");
  assert.equal(replay.duplicate, true);
  assert.deepEqual(replay.events, c2.events);
  assert.equal(await f.rows("orbit_events"), 2);
  // A fresh round may open after reveal.
  const next = await open(f, f.B, uuid());
  assert.equal(next.state, "waiting_peer");
  assert.notEqual(next.round, first.round);
  // Consent clientId reuse across rounds conflicts too.
  await assert.rejects(open(f, f.A, openA), code("id_conflict"));
  assert.equal((await open(f, f.A, uuid())).state, "composing");
});

test("F12 revoke/timeout/block/roster: discards both drafts, neither revealed, typing suppressed in-round", async (t) => {
  const f = await fixture(t);
  // Typing works before a round, is suppressed during one
  // (set is a no-op, room_state shows no typing), returns after.
  await f.s.presence.setTyping(f.A, { room: f.direct });
  assert.deepEqual(
    (await f.s.presence.roomState(f.B, { room: f.direct })).typing,
    [f.a]);
  const r1 = await open(f, f.A, uuid());
  await open(f, f.B, uuid());
  await f.s.presence.setTyping(f.A, { room: f.direct });
  assert.deepEqual(
    (await f.s.presence.roomState(f.B, { room: f.direct })).typing,
    []);
  await commit(f, f.A, r1.round, uuid(), "secret A");
  // B revokes mid-round: both discarded, escrow deleted,
  // commit into the dead round unavailable, revoke idempotent.
  assert.deepEqual(await f.s.blind.revoke(f.B, { room: f.direct }),
    { room: f.direct, revoked: true });
  assert.deepEqual(await f.s.blind.revoke(f.B, { room: f.direct }),
    { room: f.direct, revoked: false });
  assert.equal((await bstate(f, f.A)).state, "discarded");
  assert.equal(await f.rows("orbit_blind_commits"), 0);
  assert.equal(await f.rows("orbit_events"), 0);
  await assert.rejects(commit(f, f.B, r1.round, uuid(), "late B"),
    code("unavailable"));
  // Non-participant revoke discards nothing and reveals nothing.
  const r2 = await open(f, f.A, uuid());
  assert.deepEqual(await f.s.blind.revoke(f.C, { room: f.direct }),
    { room: f.direct, revoked: false });
  assert.equal((await bstate(f, f.A)).state, "waiting_peer");
  // Timeout: pending round dies at 5 min, escrow/state discarded.
  f.setNow(NOW + 5 * MIN);
  const freshA = await f.issue(f.a), freshB = await f.issue(f.b);
  assert.equal((await bstate(f, freshA)).state, "discarded");
  // Opening after discard starts a NEW round (B initiator
  // now); open never joins a terminal round.
  const reopened = await open(f, freshB, uuid());
  assert.equal(reopened.state, "waiting_peer");
  assert.notEqual(reopened.round, r2.round);
  // Block mid-round discards and refuses open/commit.
  const r3 = await bstate(f, freshB);
  assert.equal(r3.state, "waiting_peer");
  await open(f, freshA, uuid());
  await commit(f, freshA, r3.round, uuid(), "blocked A");
  await f.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
    [f.b, f.a]);
  assert.equal((await bstate(f, freshA)).state, "discarded");
  assert.equal(await f.rows("orbit_blind_commits"), 0);
  await assert.rejects(open(f, freshA, uuid()), code("unavailable"));
  await f.query("DELETE FROM orbit_blocks");
  // Roster change retires a live round.
  const r4 = await open(f, freshA, uuid());
  await open(f, freshB, uuid());
  await f.query("UPDATE orbit_rooms SET revision=2 WHERE id=$1",
    [f.direct]);
  assert.equal((await bstate(f, freshA)).state, "discarded");
  await assert.rejects(
    commit(f, freshA, r4.round, uuid(), "stale", { rev: 2 }),
    code("unavailable"));
});

test("F12 audience/validation: group/non-member/closed/second-device collapse, exact fields, envelope grammar", async (t) => {
  const f = await fixture(t);
  await assert.rejects(open(f, f.A, uuid(), { room: f.group }),
    code("unavailable"));
  await assert.rejects(bstate(f, f.A, { room: f.group }),
    code("unavailable"));
  await assert.rejects(open(f, f.C, uuid()), code("unavailable"));
  await assert.rejects(bstate(f, f.C), code("unavailable"));
  await assert.rejects(open(f, f.A, uuid(), { room: uuid() }),
    code("unavailable"));
  await assert.rejects(open(f, f.A, uuid(), { rev: 2 }),
    code("roster_changed"));
  const r = await open(f, f.A, uuid());
  // Second device of the initiator did not consent: off, and
  // cannot commit; peer consent is device-bound too.
  assert.equal((await bstate(f, f.A2)).state, "off");
  await open(f, f.B, uuid());
  await assert.rejects(commit(f, f.A2, r.round, uuid(), "wrong dev"),
    code("unavailable"));
  // Closed room unavailable.
  await f.query("UPDATE orbit_rooms SET closed=true WHERE id=$1",
    [f.direct]);
  await assert.rejects(bstate(f, f.A), code("unavailable"));
  await f.query("UPDATE orbit_rooms SET closed=false WHERE id=$1",
    [f.direct]);
  // Validation: exact fields + canonical envelope grammar.
  for (const bad of [
    { room: f.direct, rev: 1 },
    { room: f.direct, rev: 1, clientId: uuid(), extra: 1 },
    { room: "nope", rev: 1, clientId: uuid() },
    { room: f.direct, rev: 0, clientId: uuid() },
    { room: f.direct, rev: 1, clientId: "nope" },
  ]) await assert.rejects(f.s.blind.open(f.A, bad),
    code("invalid_request"));
  for (const badEnv of ["", "not canonical!!", "a".repeat(16385),
      42, null])
    await assert.rejects(commit(f, f.A, r.round, uuid(), "x",
      { envelope: badEnv }), code("invalid_request"));
  // Getter flip: envelope snapshot once.
  let reads = 0;
  const flip = { room: f.direct, round: r.round, rev: 1,
    clientId: uuid(),
    get envelope() { return reads++ === 0 ? env("flipped") : env("other"); } };
  const done = await f.s.blind.commit(f.A, flip);
  assert.equal(done.state, "committed");
  const stored = await f.query(
    "SELECT envelope FROM orbit_blind_commits WHERE round_id=$1",
    [r.round]);
  assert.equal(stored[0].envelope, env("flipped"));
});

test("F19 interactive send/respond: opaque envelope events, one result per account, replay/conflict, blocked stub, delete+compaction", async (t) => {
  const f = await fixture(t);
  const payload = env(JSON.stringify({ v: 1, kind: "choice",
    fallback: "Pick one", options: ["yes", "no"] }));
  const sendId = uuid();
  const sent = await f.s.delivery.interactiveSend(f.A,
    { room: f.direct, rev: 1, clientId: sendId, envelope: payload });
  assert.equal(sent.duplicate, false);
  assert.equal(sent.event.kind, "interactive");
  assert.equal(sent.event.envelope, payload);
  // Exact replay duplicate; same clientId other payload conflict.
  assert.equal((await f.s.delivery.interactiveSend(f.A,
    { room: f.direct, rev: 1, clientId: sendId,
      envelope: payload })).duplicate, true);
  await assert.rejects(f.s.delivery.interactiveSend(f.A,
    { room: f.direct, rev: 1, clientId: sendId,
      envelope: env("other") }), code("id_conflict"));
  // Server never parses: a non-JSON envelope is equally opaque
  // (client renders fallback/unsupported; never executed).
  const opaque = await f.s.delivery.interactiveSend(f.A,
    { room: f.direct, rev: 1, clientId: uuid(),
      envelope: env("not json at all") });
  assert.equal(opaque.event.kind, "interactive");
  // B responds once; replay duplicate, same answer under a new
  // clientId returns the existing result, a changed answer
  // conflicts (v1: no change for any kind).
  const target = sent.event.id;
  const answer = env(JSON.stringify({ v: 1, choice: "yes" }));
  const resId = uuid();
  const res = await f.s.delivery.interactiveRespond(f.B,
    { room: f.direct, rev: 1, clientId: resId, target,
      envelope: answer });
  assert.equal(res.event.kind, "interactive_result");
  assert.equal(res.event.target, target);
  assert.equal((await f.s.delivery.interactiveRespond(f.B,
    { room: f.direct, rev: 1, clientId: resId, target,
      envelope: answer })).duplicate, true);
  const again = await f.s.delivery.interactiveRespond(f.B,
    { room: f.direct, rev: 1, clientId: uuid(), target,
      envelope: answer });
  assert.equal(again.duplicate, true);
  assert.equal(again.event.id, res.event.id);
  await assert.rejects(f.s.delivery.interactiveRespond(f.B,
    { room: f.direct, rev: 1, clientId: uuid(), target,
      envelope: env(JSON.stringify({ v: 1, choice: "no" })) }),
    code("id_conflict"));
  // A (author) may also respond; results converge via sync.
  await f.s.delivery.interactiveRespond(f.A,
    { room: f.direct, rev: 1, clientId: uuid(), target,
      envelope: answer });
  const sync = await f.s.delivery.sync(f.A, { room: f.direct });
  assert.deepEqual(sync.events.map((e) => e.kind),
    ["interactive", "interactive", "interactive_result",
     "interactive_result"]);
  // Responding to a plain message / result / unknown target is
  // unavailable; rev mismatch roster_changed.
  const plain = await f.s.delivery.send(f.A,
    { room: f.direct, rev: 1, clientId: uuid(),
      envelope: env("plain") });
  await assert.rejects(f.s.delivery.interactiveRespond(f.B,
    { room: f.direct, rev: 1, clientId: uuid(),
      target: plain.event.id, envelope: answer }),
    code("unavailable"));
  await assert.rejects(f.s.delivery.interactiveRespond(f.B,
    { room: f.direct, rev: 2, clientId: uuid(),
      target: opaque.event.id, envelope: answer }),
    code("roster_changed"));
  // Blocked sender's result arrives as a hidden stub.
  await f.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
    [f.a, f.b]);
  const syncBlocked = await f.s.delivery.sync(f.A,
    { room: f.direct });
  const stub = syncBlocked.events.find((e) => e.seq === res.event.seq);
  assert.deepEqual(stub, { room: f.direct, seq: res.event.seq,
    rev: 1, kind: "hidden" });
  await f.query("DELETE FROM orbit_blocks");
  // Author deletes the interactive message; respond after
  // delete unavailable; cleanup compacts both envelopes 30d
  // after the tombstone.
  await f.s.delivery.delete(f.A,
    { room: f.direct, rev: 1, clientId: uuid(), target });
  await f.s.delivery.delete(f.A,
    { room: f.direct, rev: 1, clientId: uuid(),
      target: opaque.event.id });
  await assert.rejects(f.s.delivery.interactiveRespond(f.B,
    { room: f.direct, rev: 1, clientId: uuid(),
      target: opaque.event.id, envelope: answer }),
    code("unavailable"));
  await f.query(
    `UPDATE orbit_events SET created_at=$1 WHERE kind='delete'`,
    [new Date(NOW - 31 * 24 * 60 * MIN)]);
  const counts = await databaseCleanup(f.db, () => NOW).runOnce();
  assert.ok(counts.eventsCompacted >= 2);
  const left = await f.query(
    `SELECT kind, envelope FROM orbit_events
     WHERE id=$1 OR target=$1 ORDER BY seq`, [target]);
  assert.ok(left.every((e) => e.kind === "delete" ||
    e.envelope === null), JSON.stringify(left));
});

test("F12+F19 rpc flag-off uniform unavailable + zero writes, flag-on round-trip; privacy + cleanup wiring", async (t) => {
  const f = await fixture(t);
  const call = (flags, access, op, data) =>
    rpc(f.s, flags)(access, { version: 1, op, data });
  const off = featureFlags("", "lab", false);
  for (const [op, params] of [
    ["blind_open", { room: f.direct, rev: 1, clientId: uuid() }],
    ["blind_state", { room: f.direct }],
    ["blind_commit", { room: f.direct, round: uuid(), rev: 1,
      clientId: uuid(), envelope: env("x") }],
    ["blind_revoke", { room: f.direct }],
    ["interactive_send", { room: f.direct, rev: 1,
      clientId: uuid(), envelope: env("x") }],
    ["interactive_respond", { room: f.direct, rev: 1,
      clientId: uuid(), target: uuid(), envelope: env("x") }],
  ]) {
    const res = await call(off, f.A, op, params);
    assert.equal(res.status, 403, op);
    assert.equal(res.body.error.code, "unavailable", op);
  }
  assert.equal(await f.rows("orbit_blind_rounds"), 0);
  assert.equal(await f.rows("orbit_events"), 0);
  const on = featureFlags(
    "f12_blind_typing:on,f19_interactive:on", "lab", false);
  const r1 = await call(on, f.A, "blind_open",
    { room: f.direct, rev: 1, clientId: uuid() });
  assert.equal(r1.status, 200, JSON.stringify(r1));
  assert.equal(r1.body.result.state, "waiting_peer");
  const bad = await call(on, f.A, "blind_state",
    { room: f.direct, extra: 1 });
  assert.equal(bad.status, 400);
  const sent = await call(on, f.A, "interactive_send",
    { room: f.direct, rev: 1, clientId: uuid(),
      envelope: env("card") });
  assert.equal(sent.status, 200, JSON.stringify(sent));
  assert.equal(sent.body.result.event.kind, "interactive");
  // Privacy: blind rounds counted (wouldDelete, manifest
  // partition); interactive events ride eventsSent (no new
  // category, reaction parity).
  const exp = await f.s.privacy.exportManifestPreview(f.A);
  assert.equal(exp.categories.blindRounds, 1);
  assert.equal(Object.keys(exp.categories).length, 90) // +layers/vault (B63-B) // +B52-B;
  const picked = exp.sections.flatMap((s) => Object.keys(s.counts));
  assert.equal(picked.filter((k) => k === "blindRounds").length, 1);
  assert.equal(picked.length, 90); // +B56-B // +B55-B // +B52-B
  const del = await f.s.privacy.deletionPreview(f.A);
  assert.equal(del.wouldDelete.blindRounds, 1);
  assert.equal(Object.keys(del.wouldDelete).length, 81) // +B52-B;
  // Cleanup: expired live round discarded + escrow deleted;
  // terminal tombstone older than 30d reaped, fresh kept.
  await open(f, f.B, uuid());
  await commit(f, f.A, r1.body.result.round, uuid(), "escrow");
  await f.query(
    `UPDATE orbit_blind_rounds SET created_at=$1, expires_at=$2
     WHERE id=$3`,
    [new Date(NOW - 10 * MIN), new Date(NOW - MIN),
     r1.body.result.round]);
  const counts = await databaseCleanup(f.db, () => NOW).runOnce();
  assert.equal(counts.blindCommitsExpired, 1);
  assert.equal(await f.rows("orbit_blind_commits"), 0);
  const round = await f.query(
    "SELECT state FROM orbit_blind_rounds WHERE id=$1",
    [r1.body.result.round]);
  assert.equal(round[0].state, "discarded");
  await f.query(
    `UPDATE orbit_blind_rounds SET terminal_at=$1 WHERE id=$2`,
    [new Date(NOW - 31 * 24 * 60 * MIN), r1.body.result.round]);
  const counts2 = await databaseCleanup(f.db, () => NOW).runOnce();
  assert.equal(counts2.blindRoundsReaped, 1);
  assert.equal(await f.rows("orbit_blind_rounds"), 0);
});
