// REV-07A: poll live-cap serialization, session family-cap
// serialization + eviction notice flag, concurrent-refresh
// grace, cleanup per-section chunking/try-lock skip.
// Embedded PGlite serializes transactions, so "concurrent" here
// is concurrent-ish sequential simulation: it proves the cap /
// grace / count semantics, NOT real-PostgreSQL lock contention.
// Real-PG proof (parallel creators/issues/rotates/cleanups on
// separate connections) remains owed; see NOTES-A.md.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { databaseCleanup } from "../cleanup.mjs";

const q = async (db, sql, p = []) =>
  (await db.transaction((c) => c.query(sql, p))).rows;
async function person(db) {
  const p = { accountId: uuid(), deviceId: uuid() };
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
      [p.accountId, p.accountId]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [p.deviceId, p.accountId]);
  });
  return p;
}
const issue = (s, p) =>
  s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId });

test("REV-07A poll cap: 100 exact, retry at cap idempotent", async (t) => {
  const db = await testDatabase(t);
  const p = await person(db);
  const room = uuid();
  await db.transaction(async (c) => {
    // PGlite supports the advisory locks this piece relies on.
    await c.query("SELECT pg_advisory_xact_lock(246187108, hashtext($1))", [room]);
    const { rows } = await c.query(
      "SELECT pg_try_advisory_xact_lock(246187110) AS locked");
    assert.equal(rows[0].locked, true);
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, p.accountId]);
    await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
      [room, p.accountId]);
    for (let i = 0; i < 99; i++)
      await c.query(
        `INSERT INTO orbit_polls(id,room_id,creator,question,options,revision)
         VALUES($1,$2,$3,'seed','["x","y"]',1)`,
        [uuid(), room, p.accountId]);
  });
  const s = sessions(db);
  const { access } = await issue(s, p);
  const mk = () => ({ poll: uuid(), room, rev: 1, question: "Q?",
    options: ["a", "b"] });
  const inputs = [mk(), mk()];
  const results = await Promise.allSettled(
    inputs.map((input) => s.polls.create(access, input)));
  const ok = results.filter((r) => r.status === "fulfilled");
  const limited = results.filter((r) => r.status === "rejected");
  assert.equal(ok.length, 1, "exactly one creator wins the last slot");
  assert.equal(limited.length, 1);
  assert.equal(limited[0].reason.code, "rate_limited");
  const live = await q(db,
    "SELECT count(*)::int AS n FROM orbit_polls WHERE room_id=$1 AND closed_at IS NULL",
    [room]);
  assert.equal(live[0].n, 100);
  // Idempotent retry of the winner at cap still succeeds.
  const winner = inputs[results.findIndex((r) => r.status === "fulfilled")];
  assert.equal((await s.polls.create(access, winner)).id, winner.poll);
  await assert.rejects(s.polls.create(access, mk()),
    (e) => e.code === "rate_limited");
  // Closing one frees a slot.
  await db.transaction((c) => c.query(
    "UPDATE orbit_polls SET closed_at=now() WHERE id=$1", [winner.poll]));
  assert.ok((await s.polls.create(access, mk())).id);
});

test("REV-07A session cap exact; eviction field flag-off/on", async (t) => {
  const db = await testDatabase(t);
  const p = await person(db);
  const s = sessions(db);
  const pairs = await Promise.all(
    Array.from({ length: 8 }, () => issue(s, p)));
  for (const pair of pairs)
    assert.deepEqual(Object.keys(pair).sort(),
      ["access", "accessUntil", "expiresAt", "refresh"],
      "flag off: exact old keys");
  const live = await q(db,
    `SELECT count(*)::int AS n FROM orbit_sessions
     WHERE account_id=$1 AND device_id=$2 AND ended_at IS NULL`,
    [p.accountId, p.deviceId]);
  assert.equal(live[0].n, 5, "family cap exact under parallel issue");
  // Flag on: additive evictedSessions, cap still exact.
  const flagged = sessions(db, Date.now, { evictionNotice: true });
  const ninth = await issue(flagged, p);
  assert.equal(ninth.evictedSessions, 1);
  const live2 = await q(db,
    `SELECT count(*)::int AS n FROM orbit_sessions
     WHERE account_id=$1 AND device_id=$2 AND ended_at IS NULL`,
    [p.accountId, p.deviceId]);
  assert.equal(live2[0].n, 5);
  const issued = await q(db,
    "SELECT count(*)::int AS n FROM orbit_security_audit WHERE event='session_issued'");
  assert.equal(issued[0].n, 9);
  // session_evicted rows are attempted under a savepoint; the
  // 029 CHECK rejects them until integration widens it, so
  // issuance must succeed either way (asserted above) and the
  // count is 0 on this schema, 4 once the migration lands.
  const evicted = await q(db,
    "SELECT count(*)::int AS n FROM orbit_security_audit WHERE event='session_evicted'");
  assert.ok([0, 4].includes(evicted[0].n));
});

test("REV-07A refresh grace: once per token, then reuse nukes", async (t) => {
  const db = await testDatabase(t);
  const p = await person(db);
  let now = Date.now();
  const s = sessions(db, () => now);

  // Concurrent-refresh simulation: winner rotates R0->R1, loser
  // replays R0 within grace and gets a fresh pair (R2); winner
  // presenting R1 within its grace also gets a fresh pair (R3).
  const first = await issue(s, p);
  const winner = await s.rotate(first.refresh);
  now += 5_000;
  const loser = await s.rotate(first.refresh);
  assert.ok(loser.refresh && loser.refresh !== winner.refresh);
  now += 1_000;
  const converged = await s.rotate(winner.refresh);
  assert.ok(converged.refresh);
  // Second replay of R0: bounded once, family nuked.
  await assert.rejects(s.rotate(first.refresh),
    (e) => e.code === "sign_in");
  await assert.rejects(s.rotate(converged.refresh),
    (e) => e.code === "sign_in");
  await assert.rejects(s.scope(converged.access),
    (e) => e.code === "sign_in");

  // After the grace window, replay nukes as before.
  const a = await issue(s, p);
  const b = await s.rotate(a.refresh);
  now += 11_000;
  await assert.rejects(s.rotate(a.refresh), (e) => e.code === "sign_in");
  await assert.rejects(s.rotate(b.refresh), (e) => e.code === "sign_in");

  // Immediate second replay (no winner convergence) also nukes:
  // grace is once per presented token, not per window.
  const c = await issue(s, p);
  await s.rotate(c.refresh);
  const graced = await s.rotate(c.refresh);
  assert.ok(graced.refresh);
  await assert.rejects(s.rotate(c.refresh), (e) => e.code === "sign_in");
  await assert.rejects(s.rotate(graced.refresh),
    (e) => e.code === "sign_in");

  const reuse = await q(db,
    "SELECT count(*)::int AS n FROM orbit_security_audit WHERE event='refresh_reuse'");
  assert.equal(reuse[0].n, 3);
  // refresh_grace audit attempted under savepoint; recorded
  // only once the 029 CHECK is widened (0 here, 3 after).
  const grace = await q(db,
    "SELECT count(*)::int AS n FROM orbit_security_audit WHERE event='refresh_grace'");
  assert.ok([0, 3].includes(grace[0].n));
});

test("REV-07A cleanup: sections, skip note, failure isolation", async (t) => {
  const db = await testDatabase(t);
  const p = await person(db);
  const room = uuid(), oldPoll = uuid();
  const old = new Date(Date.now() - 400 * 86400_000);
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, p.accountId]);
    // B20-A pin fix (AO1): closed_at=old makes this a closed-old
    // poll, so minimization (and the failure-isolation commit
    // proof below) still applies; a still-open old poll would
    // now be kept (pinned by rev06-adversarial + b19-b-adv AO1).
    await c.query(
      `INSERT INTO orbit_polls(id,room_id,creator,question,options,revision,created_at,closed_at)
       VALUES($1,$2,$3,'Secret?','["x","y"]',1,$4,$4)`,
      [oldPoll, room, p.accountId, old]);
    await c.query(
      "INSERT INTO orbit_invites(hash,issuer,expires_at) VALUES('h1',$1,$2)",
      [p.accountId, old]);
  });

  // Failure isolation: invites section throws, later sections
  // still commit, error rethrown with counts/failed attached.
  const flaky = {
    transaction: (work) => db.transaction((c) => work({
      query: (sql, params) =>
        typeof sql === "string" && sql.includes("DELETE FROM orbit_invites")
          ? Promise.reject(new Error("boom"))
          : c.query(sql, params),
    })),
  };
  await assert.rejects(databaseCleanup(flaky).runOnce(), (e) => {
    assert.deepEqual(e.cleanupFailed, ["invites"]);
    assert.equal(e.cleanupCounts.pollsMinimized, 1);
    assert.deepEqual(e.cleanupCounts.skipped, []);
    return true;
  });
  assert.equal((await q(db,
    "SELECT question FROM orbit_polls WHERE id=$1", [oldPoll]))[0].question,
    null, "poll section committed despite invites failure");
  assert.equal((await q(db, "SELECT hash FROM orbit_invites")).length, 1);

  // Clean run: original keys + additive skipped, idempotent.
  const counts = await databaseCleanup(db).runOnce();
  assert.equal(counts.invites, 1);
  assert.equal(counts.pollsMinimized, 0);
  assert.deepEqual(counts.skipped, []);
  for (const key of ["refresh", "sessionsExpired", "sessions",
    "keyPackages", "welcomes", "grants", "claimAudit", "pushTokens",
    "audit", "scheduledSettled", "attachments", "eventsCompacted",
    "pollVotes", "meetupsMinimized", "meetupRsvps", "refreshUsed",
    "reminderJobs", "rekeyDone", "attachmentRows",
    "closedRoomPrefs", "fairMeetsExpired"])  // B43-A: fairmeet expiry
    assert.equal(typeof counts[key], "number", key);
  const again = await databaseCleanup(db).runOnce();
  assert.equal(again.invites + again.pollsMinimized, 0);
  assert.deepEqual(again.skipped, []);

  // Skip logic (stub: embedded PGlite cannot hold the lock on a
  // second connection): every section reports 0 + skipped name.
  const lockedOut = {
    transaction: (work) => work({
      query: async () => ({ rows: [{ locked: false }], rowCount: 0 }),
    }),
  };
  const skipped = await databaseCleanup(lockedOut).runOnce();
  assert.equal(skipped.skipped.length, 60); // +messageLayers/vault (B63-B) // +doubleLock (B62-B) // +bluff/shield (B57-B) // +minute/table (B56-B) // +switch/said/joke/mic (B55-B) // +memory/search/glossary/drafts (B54-B) // +teleport (B52-B)  // +blind (B51-B) // +thoughts (B50-B) // +echo (B49-B)  // +pulse (B48-B) +focus (B47-B) +circles (B46-B)
  assert.equal(skipped.sessions + skipped.invites, 0);
});
