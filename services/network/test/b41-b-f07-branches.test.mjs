// B41-B IQ-09/F07 parallel-chat branch threads (flag
// p3_parallel_chat, default OFF, migration 036). Embedded
// PGlite only; no real-PG, device, or two-phone claim,
// 0/56 promoted. Branch metadata/envelopes are plaintext-
// labelled lab data until P01 + P02 per-branch MLS groups.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";

const env = (s) => Buffer.from(s).toString("base64url");
const code = (c) => (e) => e.code === c;

async function fixture(t) {
  const db = await testDatabase(t);
  const [a, b, c] = [uuid(), uuid(), uuid()];
  const dev = new Map([[a, uuid()], [b, uuid()], [c, uuid()]]);
  const room = uuid();
  await db.transaction(async (q) => {
    for (const id of [a, b, c]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
  });
  const s = sessions(db);
  const issue = async (svc, id) => (await svc.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const A = await issue(s, a), B = await issue(s, b),
    C = await issue(s, c);
  const anchor = (await s.delivery.send(A, { room, rev: 1,
    clientId: uuid(), envelope: env("anchor") })).event;
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  return { db, s, a, b, c, dev, room, A, B, C, anchor, issue, rows };
}
const create = (f, access = f.A, over = {}) =>
  f.s.branches.create(access, { room: f.room, rev: 1,
    clientId: uuid(), anchor: f.anchor.id, ...over });

test("p3_parallel_chat flag: default off everywhere, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(parseFlags("p3_parallel_chat:on")
    .get("p3_parallel_chat"), true);
  const ops = ["branch_create", "branch_list", "branch_close",
    "branch_send", "branch_sync", "branch_history"];
  for (const mode of ["lab", "staging", "production"])
    for (const ack of [false, true]) {
      const f = featureFlags("", mode, ack);
      assert.equal(f.enabled("p3_parallel_chat"), false, mode);
      for (const op of ops)
        assert.equal(f.opEnabled(op), false, `${mode} ${op}`);
    }
  for (const op of ops) {
    assert.equal(featureFlags("p3_parallel_chat:on", "lab", false)
      .opEnabled(op), true, op);
    assert.equal(featureFlags("p3_parallel_chat:on", "staging", false)
      .opEnabled(op), false, op);
    assert.equal(featureFlags("p3_parallel_chat:on", "staging", true)
      .opEnabled(op), true, op);
    for (const mode of ["production", "unknown"])
      assert.equal(featureFlags("p3_parallel_chat:on", mode, true)
        .opEnabled(op), false, `${mode} ${op}`);
  }
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "x",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  assert.throws(() => loadConfig({ ...staging,
    ADDA_FLAGS: "p3_parallel_chat:on" }),
    /p3_parallel_chat in staging requires ADDA_SYNTHETIC_DATA=1/);
  assert.throws(() => loadConfig({ ...staging,
    ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
    ADDA_FLAGS: "p3_parallel_chat:on" }), /p3_parallel_chat/);
});

test("create/send/sync/history: own seq log, main log untouched, replay + conflict, restart persistence", async (t) => {
  const f = await fixture(t);
  const clientId = uuid();
  const made = await create(f, f.A, { clientId });
  assert.equal(made.duplicate, false);
  assert.equal(made.branch.room, f.room);
  assert.equal(made.branch.anchor, f.anchor.id);
  assert.equal(made.branch.createdBy, f.a);
  assert.equal(made.branch.closed, false);
  assert.equal(made.branch.lastSeq, 0);
  const branch = made.branch.branch;
  // Exact create replay dedupes; same clientId, other anchor conflicts.
  assert.deepEqual(await create(f, f.A, { clientId }),
    { branch: made.branch, duplicate: true });
  const other = (await f.s.delivery.send(f.A, { room: f.room, rev: 1,
    clientId: uuid(), envelope: env("second") })).event;
  await assert.rejects(create(f, f.A,
    { clientId, anchor: other.id }), code("id_conflict"));
  // B (member who can see the anchor) lists and posts; seq is
  // branch-local and the main room cursor does not move.
  const listed = await f.s.branches.list(f.B, { room: f.room });
  assert.equal(listed.branches.length, 1);
  assert.equal(listed.more, false);
  const sendId = uuid();
  const sent = await f.s.branches.send(f.B, { room: f.room, branch,
    rev: 1, clientId: sendId, envelope: env("branch one") });
  assert.equal(sent.duplicate, false);
  assert.equal(sent.event.seq, 1);
  assert.equal(sent.event.kind, "message");
  assert.equal(sent.event.branch, branch);
  const reply = await f.s.branches.send(f.A, { room: f.room, branch,
    rev: 1, clientId: uuid(), envelope: env("branch two"),
    reply: sent.event.id });
  assert.equal(reply.event.seq, 2);
  assert.equal(reply.event.reply, sent.event.id);
  assert.deepEqual(await f.s.branches.send(f.B, { room: f.room,
    branch, rev: 1, clientId: sendId, envelope: env("branch one") }),
    { event: sent.event, duplicate: true });
  await assert.rejects(f.s.branches.send(f.B, { room: f.room, branch,
    rev: 1, clientId: sendId, envelope: env("changed") }),
    code("id_conflict"));
  const page = await f.s.branches.sync(f.B,
    { room: f.room, branch, after: 0, limit: 1 });
  assert.deepEqual(page.events.map((e) => e.seq), [1]);
  assert.equal(page.next, 1);
  assert.equal(page.more, true);
  assert.equal(page.closed, false);
  const hist = await f.s.branches.history(f.A,
    { room: f.room, branch, limit: 1 });
  assert.deepEqual(hist.events.map((e) => e.seq), [2]);
  assert.equal(hist.nextBefore, 2);
  assert.equal(hist.more, true);
  await assert.rejects(f.s.branches.sync(f.A,
    { room: f.room, branch, after: 99 }), code("cursor_ahead"));
  // Main sync sees only the two main messages, no branch events.
  const main = await f.s.delivery.sync(f.A, { room: f.room });
  assert.deepEqual(main.events.map((e) => e.seq), [1, 2]);
  assert.equal(await f.rows("orbit_branch_events"), 2);
  // Restart: fresh sessions over the same DB still read the log.
  const s2 = sessions(f.db);
  const B2 = await f.issue(s2, f.b);
  const again = await s2.branches.sync(B2, { room: f.room, branch });
  assert.deepEqual(again.events.map((e) => e.seq), [1, 2]);
  // Privacy counts: own branches/events, retained, manifest pick.
  const exp = await f.s.privacy.exportPreview(f.A);
  assert.equal(exp.categories.branchesCreated, 1);
  assert.equal(exp.categories.branchEventsSent, 1);
  const del = await f.s.privacy.deletionPreview(f.A);
  assert.equal(del.retainedOrAnonymized.branchesCreated, 1);
  assert.equal(del.retainedOrAnonymized.branchEventsSent, 1);
  const man = await f.s.privacy.exportManifestPreview(f.A);
  const section = man.sections.find(
    (x) => x.name === "messages_and_activity");
  assert.equal(section.counts.branchesCreated, 1);
  assert.equal(section.counts.branchEventsSent, 1);
  const picked = man.sections.flatMap((x) => Object.keys(x.counts));
  assert.deepEqual([...picked].sort(),
    Object.keys(man.categories).sort());
});

test("authorization: non-member, late joiner, removed member, wrong room, bad anchor, stale rev, extra fields", async (t) => {
  const f = await fixture(t);
  const { branch } = (await create(f)).branch;
  // C is not a member at all.
  await assert.rejects(f.s.branches.list(f.C, { room: f.room }),
    code("unavailable"));
  await assert.rejects(f.s.branches.sync(f.C,
    { room: f.room, branch }), code("unavailable"));
  await assert.rejects(create(f, f.C), code("unavailable"));
  // C joins after the anchor (joined_after = room last_seq):
  // branch is invisible and indistinguishable from unknown.
  await f.db.transaction((q) => q.query(
    `INSERT INTO orbit_members(room_id,account_id,joined_after)
     VALUES($1,$2,1)`, [f.room, f.c]));
  assert.deepEqual(await f.s.branches.list(f.C, { room: f.room }),
    { branches: [], more: false });
  await assert.rejects(f.s.branches.sync(f.C,
    { room: f.room, branch }), code("unavailable"));
  await assert.rejects(f.s.branches.send(f.C, { room: f.room, branch,
    rev: 1, clientId: uuid(), envelope: env("late") }),
    code("unavailable"));
  await assert.rejects(create(f, f.C), code("unavailable"));
  // Unknown branch and wrong-room branch: same unavailable.
  await assert.rejects(f.s.branches.sync(f.A,
    { room: f.room, branch: uuid() }), code("unavailable"));
  const room2 = uuid();
  await f.db.transaction(async (q) => {
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room2, f.a]);
    await q.query(
      "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
      [room2, f.a]);
  });
  await assert.rejects(f.s.branches.sync(f.A,
    { room: room2, branch }), code("unavailable"));
  // Deleted anchor, non-message anchor, unknown anchor.
  const doomed = (await f.s.delivery.send(f.A, { room: f.room, rev: 1,
    clientId: uuid(), envelope: env("doomed") })).event;
  await f.s.delivery.delete(f.A, { room: f.room, rev: 1,
    clientId: uuid(), target: doomed.id });
  await assert.rejects(create(f, f.A, { anchor: doomed.id }),
    code("unavailable"));
  await assert.rejects(create(f, f.A, { anchor: uuid() }),
    code("unavailable"));
  // Stale rev, extra actor field, bad envelope, bad reply.
  await assert.rejects(create(f, f.A, { rev: 9 }),
    code("roster_changed"));
  await assert.rejects(f.s.branches.create(f.A, { room: f.room, rev: 1,
    clientId: uuid(), anchor: f.anchor.id, accountId: f.b }),
    code("invalid_request"));
  await assert.rejects(f.s.branches.send(f.A, { room: f.room, branch,
    rev: 1, clientId: uuid(), envelope: "not canonical!" }),
    code("invalid_request"));
  await assert.rejects(f.s.branches.send(f.A, { room: f.room, branch,
    rev: 1, clientId: uuid(), envelope: env("x"), reply: uuid() }),
    code("bad_reply"));
  await assert.rejects(f.s.branches.send(f.A, { room: f.room, branch,
    rev: 1, clientId: uuid(), envelope: env("x"),
    reply: f.anchor.id }), code("bad_reply"));
  // Removed member loses branch access immediately.
  await f.db.transaction((q) => q.query(
    `UPDATE orbit_members SET active=false
     WHERE room_id=$1 AND account_id=$2`, [f.room, f.b]));
  await assert.rejects(f.s.branches.sync(f.B,
    { room: f.room, branch }), code("unavailable"));
  assert.equal(await f.rows("orbit_branches"), 1);
  assert.equal(await f.rows("orbit_branch_events"), 0);
});

test("close: creator/owner only, idempotent, closed readable but not writable, replay after close", async (t) => {
  const f = await fixture(t);
  const { branch } = (await create(f, f.B)).branch;
  const sendId = uuid();
  const sent = await f.s.branches.send(f.B, { room: f.room, branch,
    rev: 1, clientId: sendId, envelope: env("before close") });
  // C (late member, cannot see anchor) cannot close; a member
  // who can see it but is neither creator nor owner cannot
  // either -- here B is creator, A is owner, so use C only.
  await f.db.transaction((q) => q.query(
    `INSERT INTO orbit_members(room_id,account_id,joined_after)
     VALUES($1,$2,1)`, [f.room, f.c]));
  await assert.rejects(f.s.branches.close(f.C,
    { room: f.room, branch }), code("unavailable"));
  const closed = await f.s.branches.close(f.A,
    { room: f.room, branch });
  assert.equal(closed.branch.closed, true);
  assert.ok(closed.branch.closedAt);
  assert.deepEqual(await f.s.branches.close(f.B,
    { room: f.room, branch }), closed);
  await assert.rejects(f.s.branches.send(f.B, { room: f.room, branch,
    rev: 1, clientId: uuid(), envelope: env("after close") }),
    code("unavailable"));
  // Exact lost-response retry still dedupes after close.
  assert.deepEqual(await f.s.branches.send(f.B, { room: f.room, branch,
    rev: 1, clientId: sendId, envelope: env("before close") }),
    { event: sent.event, duplicate: true });
  const page = await f.s.branches.sync(f.B, { room: f.room, branch });
  assert.equal(page.closed, true);
  assert.deepEqual(page.events.map((e) => e.seq), [1]);
  // Closing never deletes the anchor or main thread.
  const main = await f.s.delivery.sync(f.A, { room: f.room });
  assert.deepEqual(main.events.map((e) => e.id), [f.anchor.id]);
});

test("open-branch cap and MLS suspension fail closed; list/sync/close stay available", async (t) => {
  const f = await fixture(t);
  const { branch } = (await create(f)).branch;
  await f.db.transaction(async (q) => {
    for (let i = 0; i < 99; i++)
      await q.query(`INSERT INTO orbit_branches(id,room_id,
          anchor_event_id,created_by,creator_device,client_id,
          revision) VALUES($1,$2,$3,$4,$5,$6,1)`,
        [uuid(), f.room, f.anchor.id, f.a, f.dev.get(f.a), uuid()]);
  });
  await assert.rejects(create(f), code("rate_limited"));
  await f.s.branches.close(f.A, { room: f.room, branch });
  const reopened = await create(f);
  assert.equal(reopened.duplicate, false);
  // Suspended MLS group: create/send unavailable, reads fine.
  await f.db.transaction((q) => q.query(
    `INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash,suspended)
     VALUES($1,1,'x',true)`, [f.room]));
  await assert.rejects(create(f), code("unavailable"));
  await assert.rejects(f.s.branches.send(f.A,
    { room: f.room, branch: reopened.branch.branch, rev: 1,
      clientId: uuid(), envelope: env("suspended") }),
    code("unavailable"));
  assert.equal((await f.s.branches.list(f.A, { room: f.room }))
    .branches.length, 100);
  assert.equal((await f.s.branches.sync(f.A,
    { room: f.room, branch })).closed, true);
});

test("rpc: flag off is uniform unavailable with zero writes; flag on round-trips; mood wiring present", async (t) => {
  const f = await fixture(t);
  const call = (handler, op, data) => handler(f.A,
    { version: 1, op, data });
  const off = rpc(f.s, featureFlags("", "lab", false));
  for (const [op, data] of [
    ["branch_create", { room: f.room, rev: 1, clientId: uuid(),
      anchor: f.anchor.id }],
    ["branch_create", { bogus: true }],
    ["branch_list", { room: f.room }],
    ["branch_send", { room: f.room, branch: uuid(), rev: 1,
      clientId: uuid(), envelope: env("x") }],
  ]) {
    const res = await call(off, op, data);
    assert.equal(res.status, 403, op);
    assert.equal(res.body.error.code, "unavailable", op);
  }
  assert.equal(await f.rows("orbit_branches"), 0);
  const on = rpc(f.s,
    featureFlags("p3_parallel_chat:on", "lab", false));
  const made = await call(on, "branch_create", { room: f.room, rev: 1,
    clientId: uuid(), anchor: f.anchor.id });
  assert.equal(made.status, 200);
  const branch = made.body.result.branch.branch;
  const sent = await call(on, "branch_send", { room: f.room, branch,
    rev: 1, clientId: uuid(), envelope: env("via rpc") });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.result.event.seq, 1);
  const extra = await call(on, "branch_send", { room: f.room, branch,
    rev: 1, clientId: uuid(), envelope: env("x"), accountId: f.b });
  assert.equal(extra.body.error.code, "invalid_request");
  // B40 stage fold dropped sessions mood wiring; restored here.
  assert.deepEqual(await f.s.mood.set(f.A,
    { scope: "self", mood: "calm" }),
    { scope: "self", room: null, mood: "calm", version: 1 });
  assert.equal((await f.s.mood.list(f.A)).self.mood, "calm");
});
