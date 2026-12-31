// B62-B CP01-CP20 audit gap: F03 Double Lock (CP07-08)
// coordination backend behind registered flag p3_double_lock
// (default OFF every mode incl. lab, staging synthetic-ack
// opt-in only, production/unknown forced off + startup-
// refused). Coordination ONLY: no encryption, no content
// gating, no plaintext-fallback claim; cryptographic
// enforcement remains blocked on P01+P02 (MLS) + owner
// promotion. 0/56 promoted. Embedded PGlite only.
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
const OPS = ["double_lock_opt_in", "double_lock_state",
  "double_lock_unlock", "double_lock_relock",
  "double_lock_revoke"];
const NOW = Date.UTC(2026, 11, 29, 0, 0);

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
    const pair = (x, y) => x < y ? [x, y] : [y, x];
    await q.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
      pair(a, b));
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
  const [A, B, C, D] = await Promise.all(
    [issue(a), issue(b), issue(c), issue(d)]);
  const query = async (sql, p = []) =>
    (await db.transaction((q) => q.query(sql, p))).rows;
  const rev = async (r) => (await query(
    "SELECT revision FROM orbit_rooms WHERE id=$1", [r]))[0].revision;
  return { db, s, a, b, c, d, A, B, C, D, room, direct, query, issue,
    rev, setNow: (v) => { now = v; }, now: () => now };
}

test("flags: p3_double_lock default off, lab/staging-ack opt-in, production forced off + startup-refused", () => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B)
  assert.equal(parseFlags("p3_double_lock:on")
    .get("p3_double_lock"), true);
  for (const mode of ["lab", "staging", "production"])
    for (const ack of [false, true]) {
      const fl = featureFlags("", mode, ack);
      assert.equal(fl.enabled("p3_double_lock"), false, mode);
      for (const op of OPS)
        assert.equal(fl.opEnabled(op), false, `${mode} ${op}`);
    }
  for (const op of OPS) {
    assert.equal(featureFlags("p3_double_lock:on", "lab", false)
      .opEnabled(op), true, op);
    assert.equal(featureFlags("p3_double_lock:on", "staging", false)
      .opEnabled(op), false, op);
    assert.equal(featureFlags("p3_double_lock:on", "staging", true)
      .opEnabled(op), true, op);
    for (const mode of ["production", "unknown"])
      assert.equal(featureFlags("p3_double_lock:on", mode, true)
        .opEnabled(op), false, `${mode} ${op}`);
  }
  const staging = { ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.invalid:5432/adda?sslmode=require",
    OIDC_ISSUER: "https://idp.invalid", OIDC_CLIENT_ID: "x",
    OIDC_CLIENT_SECRET: "y",
    OIDC_REDIRECT_URI: "https://idp.invalid/auth/callback" };
  assert.throws(() => loadConfig({ ...staging,
    ADDA_FLAGS: "p3_double_lock:on" }),
    /p3_double_lock in staging requires ADDA_SYNTHETIC_DATA=1/);
  assert.throws(() => loadConfig({ ...staging,
    ADDA_MODE: "production", ADDA_SYNTHETIC_DATA: "1",
    ADDA_FLAGS: "p3_double_lock:on" }), /p3_double_lock/);
});

test("mutual opt-in locks only when every member consents; unlock needs every consent fresh; relock/revoke/expiry", async (t) => {
  const f = await fixture(t);
  const dl = f.s.doubleLock;
  assert.ok(dl, "doubleLock facade wired in sessions");
  const r = await f.rev(f.direct);
  let st = await dl.state(f.A, { room: f.direct });
  assert.deepEqual([st.state, st.consentCount, st.memberCount,
    st.ownConsent, st.unlockUntil], ["none", 0, 2, false, null]);
  // Outsider + stale revision + shapeless refused uniformly.
  await assert.rejects(dl.state(f.D, { room: f.direct }),
    code("unavailable"));
  await assert.rejects(dl.optIn(f.A, { room: f.direct, rev: r + 9 }),
    code("roster_changed"));
  await assert.rejects(dl.optIn(f.A, { room: f.direct }),
    code("invalid_request"));
  await assert.rejects(dl.unlock(f.A, { room: f.direct }),
    code("unavailable"));
  st = await dl.optIn(f.A, { room: f.direct, rev: r });
  assert.deepEqual([st.state, st.consentCount, st.ownConsent],
    ["pending", 1, true]);
  // Idempotent re-opt-in.
  st = await dl.optIn(f.A, { room: f.direct, rev: r });
  assert.equal(st.consentCount, 1);
  st = await dl.optIn(f.B, { room: f.direct, rev: r });
  assert.deepEqual([st.state, st.consentCount], ["locked", 2]);
  // One approval is not an unlock.
  st = await dl.unlock(f.A, { room: f.direct });
  assert.deepEqual([st.state, st.unlockApprovals, st.unlockUntil],
    ["locked", 1, null]);
  // Stale approval (>5 min) does not count toward B's approval.
  f.setNow(NOW + 6 * 60_000);
  f.A = await f.issue(f.a); f.B = await f.issue(f.b);
  st = await dl.unlock(f.B, { room: f.direct });
  assert.deepEqual([st.state, st.unlockApprovals], ["locked", 1]);
  st = await dl.unlock(f.A, { room: f.direct });
  assert.equal(st.state, "unlocked");
  assert.equal(st.unlockUntil,
    new Date(NOW + 6 * 60_000 + 15 * 60_000).toISOString());
  // One-side relock ends the window immediately.
  st = await dl.relock(f.B, { room: f.direct });
  assert.deepEqual([st.state, st.unlockUntil, st.unlockApprovals],
    ["locked", null, 0]);
  // Unlock again, then let the window expire on its own.
  await dl.unlock(f.A, { room: f.direct });
  st = await dl.unlock(f.B, { room: f.direct });
  assert.equal(st.state, "unlocked");
  f.setNow(NOW + 6 * 60_000 + 16 * 60_000);
  f.A = await f.issue(f.a); f.B = await f.issue(f.b);
  st = await dl.state(f.A, { room: f.direct });
  assert.deepEqual([st.state, st.unlockUntil], ["locked", null]);
  // One-side revoke drops back to pending, approvals cleared.
  await dl.unlock(f.A, { room: f.direct });
  st = await dl.revoke(f.B, { room: f.direct });
  assert.deepEqual([st.state, st.consentCount, st.ownConsent,
    st.unlockApprovals], ["pending", 1, false, 0]);
  st = await dl.revoke(f.A, { room: f.direct });
  assert.deepEqual([st.state, st.consentCount], ["none", 0]);
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_double_locks"))[0].n, 0);
});

test("roster change resets consent; group needs all members; direct block refuses; rpc flag gate", async (t) => {
  const f = await fixture(t);
  const dl = f.s.doubleLock;
  const r = await f.rev(f.room);
  await dl.optIn(f.A, { room: f.room, rev: r });
  await dl.optIn(f.B, { room: f.room, rev: r });
  let st = await dl.state(f.C, { room: f.room });
  assert.deepEqual([st.state, st.consentCount, st.memberCount],
    ["pending", 2, 3]);
  st = await dl.optIn(f.C, { room: f.room, rev: r });
  assert.equal(st.state, "locked");
  // Roster revision bump: prior consent never carries over.
  await f.query(
    "UPDATE orbit_rooms SET revision=revision+1 WHERE id=$1",
    [f.room]);
  st = await dl.state(f.A, { room: f.room });
  assert.deepEqual([st.state, st.consentCount], ["none", 0]);
  // Direct-room block either way refuses uniformly.
  const rd = await f.rev(f.direct);
  await f.query(
    "INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
    [f.b, f.a]);
  await assert.rejects(dl.optIn(f.A, { room: f.direct, rev: rd }),
    code("unavailable"));
  await assert.rejects(dl.state(f.A, { room: f.direct }),
    code("unavailable"));
  // RPC: flag off = unavailable, flag on (lab) dispatches.
  const off = rpc(f.s, featureFlags("", "lab", false));
  const denied = await off(f.A, { version: 1,
    op: "double_lock_state", data: { room: f.room } });
  assert.equal(denied.status, 403, JSON.stringify(denied.body));
  const on = rpc(f.s,
    featureFlags("p3_double_lock:on", "lab", false));
  const viaRpc = await on(f.A, { version: 1,
    op: "double_lock_state", data: { room: f.room } });
  assert.equal(viaRpc.status, 200, JSON.stringify(viaRpc.body));
  assert.equal(viaRpc.body.result.state, "none");
  const extra = await on(f.A, { version: 1,
    op: "double_lock_state", data: { room: f.room, extra: 1 } });
  assert.equal(extra.status, 400, JSON.stringify(extra.body));
});

test("privacy counts own consents; cleanup reaps stale pending locks only", async (t) => {
  const f = await fixture(t);
  const dl = f.s.doubleLock;
  const r = await f.rev(f.direct);
  await dl.optIn(f.A, { room: f.direct, rev: r });
  const preview = await f.s.privacy.exportPreview(f.A);
  assert.equal(preview.categories.doubleLockConsents, 1);
  const deletion = await f.s.privacy.deletionPreview(f.A);
  assert.equal(deletion.wouldDelete.doubleLockConsents, 1);
  const manifest = await f.s.privacy.exportManifestPreview(f.A);
  const section = manifest.sections.find(
    (s) => s.name === "messages_and_activity");
  assert.equal(section.counts.doubleLockConsents, 1);
  // Fresh pending lock survives cleanup; 91-day-old is reaped.
  let counts = await databaseCleanup(f.db, () => f.now()).runOnce();
  assert.equal(counts.doubleLockReaped, 0);
  // Backdate (cleanup refuses a JS clock ahead of DB clock).
  await f.query(
    "UPDATE orbit_double_locks SET created_at=$1, updated_at=$1",
    [new Date(NOW - 91 * 86400_000)]);
  counts = await databaseCleanup(f.db, () => f.now()).runOnce();
  assert.equal(counts.doubleLockReaped, 1);
  assert.equal((await f.query(
    "SELECT count(*)::int AS n FROM orbit_double_lock_consents"))[0].n,
    0);
});
