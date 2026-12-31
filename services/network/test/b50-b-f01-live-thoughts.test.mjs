// B50-B F01 Live Thoughts (f01_live_thoughts, migration 050).
// Embedded PGlite only; no real-PG/device/push/two-phone claim,
// 0/56 promoted. Contract b3-c-contracts section 3 (pri 7, next
// after F14/F20/F07 in that batch; F12/F19 remain). Mutual opt-in
// direct-room live drafts: consent rows persist (metadata only),
// draft text is process-memory only and never reaches the DB
// (no-persist rule), server-readable plaintext in lab only until
// P02 MLS ephemeral frames (hard gate, no plaintext fallback).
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
const OPS = ["thoughts_opt_in", "thoughts_state",
  "thoughts_update", "thoughts_revoke"];
const NOW = Date.UTC(2026, 11, 28, 4, 0);
const MIN = 60000;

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
const optIn = (f, access, over = {}) => f.s.thoughts.optIn(access,
  { room: f.direct, rev: 1, ...over });
const state = (f, access, over = {}) => f.s.thoughts.state(access,
  { room: f.direct, ...over });
const update = (f, access, over = {}) => f.s.thoughts.update(access,
  { room: f.direct, rev: 1, seq: 1, text: "draft one", ...over });

test("flags: f01_live_thoughts default off, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B) // +051/+052 (B51-B)
  assert.equal(parseFlags("f01_live_thoughts:on")
    .get("f01_live_thoughts"), true);
  for (const mode of ["lab", "staging", "production"])
    for (const ack of [false, true]) {
      const fl = featureFlags("", mode, ack);
      assert.equal(fl.enabled("f01_live_thoughts"), false, mode);
      for (const op of OPS)
        assert.equal(fl.opEnabled(op), false, `${mode} ${op}`);
    }
  for (const op of OPS) {
    assert.equal(featureFlags("f01_live_thoughts:on", "lab", false)
      .opEnabled(op), true, op);
    assert.equal(featureFlags("f01_live_thoughts:on", "staging",
      false).opEnabled(op), false, op);
    assert.equal(featureFlags("f01_live_thoughts:on", "staging",
      true).opEnabled(op), true, op);
    for (const mode of ["production", "unknown"])
      assert.equal(featureFlags("f01_live_thoughts:on", mode, true)
        .opEnabled(op), false, `${mode} ${op}`);
  }
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "y",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  assert.throws(() => loadConfig({ ...staging,
    ADDA_FLAGS: "f01_live_thoughts:on" }),
    /f01_live_thoughts in staging requires ADDA_SYNTHETIC_DATA=1/);
  assert.throws(() => loadConfig({ ...staging,
    ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
    ADDA_FLAGS: "f01_live_thoughts:on" }), /f01_live_thoughts/);
});

test("F01 mutual opt-in: one-sided consent shares nothing, both sides unlock live draft", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await state(f, f.A),
    { room: f.direct, state: "off", expiresAt: null, peerDraft: null });
  const first = await optIn(f, f.A);
  assert.equal(first.state, "waiting");
  assert.equal(first.room, f.direct);
  assert.equal(first.rev, 1);
  assert.equal(Date.parse(first.expiresAt), NOW + 10 * MIN);
  // B has not consented: B sees off (no oracle that A opted in),
  // A cannot publish a draft, B cannot read one.
  assert.equal((await state(f, f.B)).state, "off");
  await assert.rejects(update(f, f.A), code("unavailable"));
  assert.equal((await state(f, f.B)).peerDraft, null);
  // Second device of A did not consent on that device.
  assert.equal((await state(f, f.A2)).state, "off");
  const second = await optIn(f, f.B);
  assert.equal(second.state, "active");
  assert.equal((await state(f, f.A)).state, "active");
  // A publishes; B polls the live draft; A never sees own draft
  // echoed as peerDraft. Draft text is nowhere in the DB.
  assert.deepEqual(await update(f, f.A),
    { room: f.direct, seq: 1, duplicate: false });
  const seen = await state(f, f.B);
  assert.deepEqual(seen.peerDraft, { seq: 1, text: "draft one" });
  assert.equal((await state(f, f.A)).peerDraft, null);
  const dump = await f.query(
    `SELECT count(*)::int AS n FROM orbit_thought_consents`);
  assert.equal(dump[0].n, 2);
  // Parallel PostgreSQL fixtures share a database but have separate schemas.
  // Check every column of this fixture, including unexpected additions.
  const cols = await f.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema=current_schema() AND table_name='orbit_thought_consents' ORDER BY 1`);
  assert.deepEqual(cols.map((r) => r.column_name),
    ["account_id", "created_at", "device_id", "expires_at",
      "revision", "room_id"]);
  // Replay same seq+text is duplicate; same seq different text
  // and stale seq conflict; empty text clears the peer view.
  f.setNow(NOW + 1000);
  assert.deepEqual(await update(f, f.A),
    { room: f.direct, seq: 1, duplicate: true });
  await assert.rejects(update(f, f.A, { text: "changed" }),
    code("id_conflict"));
  assert.deepEqual(await update(f, f.A, { seq: 2, text: "" }),
    { room: f.direct, seq: 2, duplicate: false });
  assert.equal((await state(f, f.B)).peerDraft, null);
  await assert.rejects(update(f, f.A, { seq: 1, text: "old" }),
    code("id_conflict"));
});

test("F01 expiry, throttle, revoke: draft clears 30s after last update, consent dies at 10min, revoke is instant", async (t) => {
  const f = await fixture(t);
  await optIn(f, f.A); await optIn(f, f.B);
  await update(f, f.A);
  // <=4 updates/s: a distinct update 100ms later is rate_limited
  // and does not replace the draft.
  f.setNow(NOW + 100);
  await assert.rejects(update(f, f.A, { seq: 2, text: "fast" }),
    code("rate_limited"));
  assert.equal((await state(f, f.B)).peerDraft.text, "draft one");
  f.setNow(NOW + 250);
  await update(f, f.A, { seq: 2, text: "second" });
  // 30s after last update the peer view is clear, session live.
  f.setNow(NOW + 250 + 30000);
  const cleared = await state(f, f.B);
  assert.equal(cleared.state, "active");
  assert.equal(cleared.peerDraft, null);
  // B revokes: both sides off/waiting-free, drafts gone, A can
  // no longer publish; revoke is idempotent.
  assert.deepEqual(await f.s.thoughts.revoke(f.B,
    { room: f.direct }), { room: f.direct, revoked: true });
  assert.deepEqual(await f.s.thoughts.revoke(f.B,
    { room: f.direct }), { room: f.direct, revoked: false });
  assert.equal((await state(f, f.A)).state, "waiting");
  assert.equal((await state(f, f.B)).state, "off");
  await assert.rejects(update(f, f.A, { seq: 3 }),
    code("unavailable"));
  // Consent expiry: A's opt-in was at NOW for 10 minutes
  // (fresh access: the original session token also ages out).
  f.setNow(NOW + 10 * MIN);
  const freshA = await f.issue(f.a);
  assert.equal((await state(f, freshA)).state, "off");
  // Re-consent after expiry starts a fresh waiting window.
  const again = await optIn(f, freshA);
  assert.equal(again.state, "waiting");
  assert.equal(Date.parse(again.expiresAt), NOW + 20 * MIN);
});

test("F01 audience: group/non-member/blocked/closed/rev-mismatch collapse to unavailable, validation exact", async (t) => {
  const f = await fixture(t);
  // Groups are not offered in v1 (contract default).
  await assert.rejects(optIn(f, f.A, { room: f.group }),
    code("unavailable"));
  await assert.rejects(state(f, f.A, { room: f.group }),
    code("unavailable"));
  // Non-member and unknown room indistinguishable.
  await assert.rejects(optIn(f, f.C), code("unavailable"));
  await assert.rejects(state(f, f.C), code("unavailable"));
  await assert.rejects(optIn(f, f.A, { room: uuid() }),
    code("unavailable"));
  // Rev mismatch on opt-in/update is roster_changed.
  await assert.rejects(optIn(f, f.A, { rev: 2 }),
    code("roster_changed"));
  await optIn(f, f.A); await optIn(f, f.B);
  await assert.rejects(update(f, f.A, { rev: 2 }),
    code("roster_changed"));
  // Roster change retires live consent (rev stored on consent).
  await f.query("UPDATE orbit_rooms SET revision=2 WHERE id=$1",
    [f.direct]);
  assert.equal((await state(f, f.A)).state, "off");
  await assert.rejects(update(f, f.A, { rev: 2 }),
    code("unavailable"));
  await f.query("UPDATE orbit_rooms SET revision=1 WHERE id=$1",
    [f.direct]);
  // Block either way kills the session for both, no oracle.
  await update(f, f.A);
  assert.equal((await state(f, f.B)).peerDraft.text, "draft one");
  await f.query(
    "INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
    [f.b, f.a]);
  assert.equal((await state(f, f.A)).state, "off");
  assert.equal((await state(f, f.B)).state, "off");
  await assert.rejects(update(f, f.A, { seq: 2 }),
    code("unavailable"));
  await assert.rejects(optIn(f, f.A), code("unavailable"));
  await f.query("DELETE FROM orbit_blocks");
  // Closed room unavailable.
  await f.query("UPDATE orbit_rooms SET closed=true WHERE id=$1",
    [f.direct]);
  await assert.rejects(state(f, f.A), code("unavailable"));
  await f.query("UPDATE orbit_rooms SET closed=false WHERE id=$1",
    [f.direct]);
  // Validation: exact fields, seq/text grammar, getter flip.
  for (const bad of [
    { room: f.direct, rev: 1, seq: 0, text: "x" },
    { room: f.direct, rev: 1, seq: 1.5, text: "x" },
    { room: f.direct, rev: 1, seq: 9, text: "x".repeat(2001) },
    { room: f.direct, rev: 1, seq: 9, text: "bad\u202etext" },
    { room: f.direct, rev: 1, seq: 9, text: "ok", extra: 1 },
    { room: "nope", rev: 1, seq: 9, text: "ok" },
    { room: f.direct, rev: 0, seq: 9, text: "ok" },
  ]) await assert.rejects(f.s.thoughts.update(f.A, bad),
    code("invalid_request"), JSON.stringify(bad).slice(0, 60));
  let reads = 0;
  const flip = { room: f.direct, rev: 1, seq: 5,
    get text() { return reads++ === 0 ? "flipped-in" : "other"; } };
  f.setNow(NOW + 1000);
  await f.s.thoughts.update(f.A, flip);
  assert.equal((await state(f, f.B)).peerDraft.text, "flipped-in");
});

test("F01 rpc flag-off uniform unavailable + zero writes, flag-on round-trip; privacy + cleanup wiring", async (t) => {
  const f = await fixture(t);
  const call = (flags, access, op, data) =>
    rpc(f.s, flags)(access, { version: 1, op, data });
  const off = featureFlags("", "lab", false);
  for (const [op, params] of [
    ["thoughts_opt_in", { room: f.direct, rev: 1 }],
    ["thoughts_state", { room: f.direct }],
    ["thoughts_update",
      { room: f.direct, rev: 1, seq: 1, text: "x" }],
    ["thoughts_revoke", { room: f.direct }],
  ]) {
    const res = await call(off, f.A, op, params);
    assert.equal(res.status, 403, op);
    assert.equal(res.body.error.code, "unavailable", op);
  }
  assert.equal(await f.rows("orbit_thought_consents"), 0);
  const on = featureFlags("f01_live_thoughts:on", "lab", false);
  const r1 = await call(on, f.A, "thoughts_opt_in",
    { room: f.direct, rev: 1 });
  assert.equal(r1.status, 200, JSON.stringify(r1));
  assert.equal(r1.body.result.state, "waiting");
  const bad = await call(on, f.A, "thoughts_state",
    { room: f.direct, extra: 1 });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, "invalid_request");
  // Privacy: consent rows counted, wouldDelete, manifest picks.
  await optIn(f, f.B);
  const exp = await f.s.privacy.exportManifestPreview(f.A);
  assert.equal(exp.categories.thoughtConsents, 1);
  assert.equal(Object.keys(exp.categories).length, 90) // +layers/vault (B63-B) // +B52-B;
  const picked = exp.sections.flatMap((s) => Object.keys(s.counts));
  assert.equal(picked.filter((k) => k === "thoughtConsents").length, 1);
  assert.equal(picked.length, 90); // +B56-B // +B55-B // +B52-B
  const del = await f.s.privacy.deletionPreview(f.A);
  assert.equal(del.wouldDelete.thoughtConsents, 1);
  assert.equal(Object.keys(del.wouldDelete).length, 81) // +B52-B;
  // Cleanup: expired consent rows reaped, live rows kept.
  await f.query(
    `UPDATE orbit_thought_consents
     SET created_at=$1, expires_at=$2 WHERE account_id=$3`,
    [new Date(NOW - 11 * MIN), new Date(NOW - MIN), f.b]);
  const counts = await databaseCleanup(f.db, () => NOW).runOnce();
  assert.equal(counts.thoughtConsentsExpired, 1);
  assert.equal(await f.rows("orbit_thought_consents"), 1);
});
