// B06 scheduled messages: protected device-queue logic (pure).
// Content stays on device until due; an offline phone delays delivery.
// A job must never silently send to a changed group: room revision
// mismatch at dispatch marks it failed for user review.
// B9-B AE6: the pure device-queue helpers were unbounded and
// shape-unsafe while the service queue caps envelope at
// 16384, ids are uuids and sendAt at now+366 d: scheduleJob
// accepted a 100k id, a 1M envelope and a sendAt 100 years
// out (verified; retained on device, never due), and
// dueJobs/cancelJob/dispatchDecision crashed with TypeError
// on null/non-array input instead of failing closed.
const PURE_MAX_AHEAD_MS = 366 * 86400_000;
const pureId = (v) => typeof v === "string" && v.length >= 1 &&
  v.length <= 128;
// B55-C: the pure helpers re-read job/input/roomState getter
// fields across validation and use (a flipping rev validated
// one revision and dispatched against another; throwing
// getters crashed raw instead of the pinned refusals -- all
// verified). Snapshot each field exactly once; unreadable
// input fails closed with the existing pinned outcome.
const pureSnap = (obj, fields) => {
  try {
    if (!obj || typeof obj !== "object") return null;
    const out = {};
    for (const f of fields) out[f] = obj[f];
    return out;
  } catch { return null; }
};
export function scheduleJob(input, now = Date.now()) {
  const snap = pureSnap(input,
    ["id", "room", "rev", "clientId", "envelope", "sendAt"]);
  if (!snap) throw new Error("invalid_job");
  const { id, room, rev, clientId, envelope, sendAt } = snap;
  // B26-B AV5: envelope was any <=16384-char string and rev any
  // integer, so a non-base64url envelope (refused by the
  // service queue and delivery at dispatch) or an
  // unsafe-integer rev minted a device job that could never
  // dispatch or match a room revision. Charset mirrors
  // scheduledEnvelopeOk below (canonical round-trip stays a
  // service-side check; short opaque placeholders remain valid
  // here); rev must be a safe integer like every other stamp.
  if (![id,room,clientId].every(pureId) ||
      typeof envelope !== "string" || envelope.length < 1 ||
      envelope.length > 16384 || !/^[A-Za-z0-9_-]+$/.test(envelope))
    throw new Error("invalid_job");
  if (!Number.isSafeInteger(rev) || rev < 1) throw new Error("invalid_job");
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(sendAt) ||
      sendAt <= now || sendAt - now > PURE_MAX_AHEAD_MS)
    throw new Error("invalid_time");
  return { id, room, rev, clientId, envelope, sendAt, status: "pending" };
}

export function dueJobs(jobs, now = Date.now()) {
  if (!Array.isArray(jobs) || jobs.length > 10000 ||
      !Number.isFinite(now)) return [];
  return jobs
    .map((j) => ({ job: j, snap: pureSnap(j, ["status", "sendAt"]) }))
    .filter(({ snap }) => snap && snap.status === "pending" &&
      Number.isSafeInteger(snap.sendAt) && snap.sendAt <= now)
    .sort((a, b) => a.snap.sendAt - b.snap.sendAt)
    .map(({ job }) => job);
}

/// Decide dispatch outcome against current room state.
export function dispatchDecision(job, roomState, now = Date.now()) {
  const snap = pureSnap(job, ["status", "sendAt", "room", "rev"]);
  if (!snap) return { action: "fail", reason: "invalid_time" };
  if (snap.status !== "pending") return { action: "skip" };
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(snap.sendAt))
    return { action: "fail", reason: "invalid_time" };
  if (now < snap.sendAt) return { action: "skip" };
  const room = pureSnap(roomState,
    ["room", "closed", "member", "rev"]);
  // B35-C BE1: BB5 pinned the revision shape, but room equality
  // was raw -- job.room === roomState.room === undefined (or
  // ""/123/huge on both sides) decided send for a job bound to
  // no real room. The room id takes the scheduleJob shape.
  if (!room || !pureId(snap.room) || room.room !== snap.room || room.closed !== false || room.member !== true) {
    return { action: "fail", reason: "unavailable" };
  }
  // B32-B BB5: rev equality was the only check, so a shapeless
  // revision on both sides (undefined, "3", 0, unsafe integer)
  // decided send for a job that can never match a real room
  // revision (scheduleJob/rescheduleJob require safe rev >= 1).
  if (!Number.isSafeInteger(snap.rev) || snap.rev < 1 ||
      !Number.isSafeInteger(room.rev) || room.rev < 1 ||
      room.rev !== snap.rev) {
    return { action: "fail", reason: "roster_changed" };
  }
  return { action: "send" };
}

export function cancelJob(job) {
  let snap = null;
  try {
    if (job && typeof job === "object") snap = { ...job };
  } catch { snap = null; }
  return snap?.status === "pending"
    ? { ...snap, status: "cancelled" } : job;
}

export function rescheduleJob(job, sendAt, now = Date.now()) {
  let snap = null;
  try {
    if (job && typeof job === "object") snap = { ...job };
  } catch { snap = null; }
  if (snap?.status !== "pending") throw new Error("not_pending");
  job = snap;
  // B31-B BA5: only status was checked, so a shapeless pending
  // object (no id/room/clientId, a non-base64url envelope, an
  // unsafe rev) was rescheduled and retained as a device job
  // that could never dispatch -- the scheduleJob shape rules
  // (AE6/AV5) apply to the job being rescheduled too.
  if (![job.id, job.room, job.clientId].every(pureId) ||
      typeof job.envelope !== "string" || job.envelope.length < 1 ||
      job.envelope.length > 16384 ||
      !/^[A-Za-z0-9_-]+$/.test(job.envelope) ||
      !Number.isSafeInteger(job.rev) || job.rev < 1)
    throw new Error("invalid_job");
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(sendAt) ||
      sendAt <= now || sendAt - now > PURE_MAX_AHEAD_MS)
    throw new Error("invalid_time");
  return { ...job, sendAt };
}

// --- B06 session-bound protected queue (appended; pure logic above kept) ---
import { randomUUID as scheduledUuid } from "node:crypto";
import { delivery, NetworkFailure as ScheduledFailure } from "./delivery.mjs";
import {
  ISO_WITH_OFFSET_RE,
  MAX_AHEAD_366D_MS,
  parseIsoInstantMs,
  parseIsoWithOffsetMs,
} from "./time.mjs";
const scheduledUuidOk = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const scheduledEnvelopeOk = (v) =>
  typeof v === "string" && v.length > 0 && v.length <= 16384 &&
  /^[A-Za-z0-9_-]+$/.test(v) &&
  Buffer.from(v, "base64url").toString("base64url") === v;
const scheduledCheck = (c, code = "invalid_request") => {
  if (!c) throw new ScheduledFailure(code);
};
// D8 Option A: sendAt is ISO-8601 with offset only. The grammar,
// offset bounds, calendar round-trip and window now live in the
// shared time.mjs helper (INT-next9-A) so sendAt / muteUntil /
// startsAt cannot drift; these aliases keep the D8 exports and
// behaviour byte-identical for existing callers/tests.
export const MAX_SEND_AHEAD_MS = MAX_AHEAD_366D_MS;
export const SEND_AT_RE = ISO_WITH_OFFSET_RE;
// Returns the epoch-ms instant, or null for ANY rejection (callers
// map null to the existing invalid_request). Window unchanged:
// strictly future, <= now + 366 days, against the single nowMs
// read passed in by the caller.
export function parseSendAt(value, nowMs) {
  return parseIsoWithOffsetMs(value, nowMs, MAX_SEND_AHEAD_MS);
}
const scheduledOne = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
const scheduledView = (row) => ({
  id: row.id, room: row.room_id, rev: row.revision,
  clientId: row.client_id, sendAt: row.send_at, status: row.status,
  attempts: row.attempts, failure: row.failure,
});

export const MAX_SCHEDULED_ATTEMPTS=5;
export function scheduledQueue(database, resolve, clock = Date.now) {
  // B55-C: database.transaction was re-read per op (swapping
  // it after wiring retargeted schedule/list/dispatchDue,
  // verified EVIL; sessions passes a frozen facade, direct
  // construction must pin too), a throwing/non-function clock
  // crashed schedule/dispatchDue raw (verified), the resolved
  // principal was re-read per use (a flipping accountId took
  // the advisory lock as one account and inserted as another,
  // verified), and schedule data fields were re-read inside
  // the transaction (a flipping envelope/room stored values
  // validation never saw). Pin transaction (intrinsic bind)
  // + resolve, normalize a broken clock to NaN (every window
  // check fails closed; dispatchDue keeps its pinned
  // invalid-clock refusal), snapshot principal + data once.
  let pinnedTx = null;
  try {
    // B63-C: array/function database pinned its
    // transaction; plain-object database only.
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  const resolveFn = typeof resolve === "function" ? resolve : null;
  const transact = (fn) => {
    // dispatchDue without credentialsFor needs no resolve
    // (worker path); ops that resolve check it themselves.
    scheduledCheck(pinnedTx !== null, "unavailable");
    return pinnedTx(fn);
  };
  const readClock = () => {
    if (typeof clock !== "function") return NaN;
    try { return clock(); } catch { return NaN; }
  };
  const snapPrincipal = (raw) => {
    let principal;
    try {
      principal = { accountId: raw?.accountId,
        deviceId: raw?.deviceId };
    } catch { principal = {}; }
    return principal;
  };
  const resolvePrincipal = async (db, access) => {
    scheduledCheck(resolveFn !== null, "sign_in");
    const principal = snapPrincipal(await resolveFn(db, access));
    scheduledCheck(scheduledUuidOk(principal.accountId) &&
      scheduledUuidOk(principal.deviceId), "sign_in");
    return principal;
  };
  const snapData = (data, fields) => {
    try {
      if (!data || typeof data !== "object" ||
          Array.isArray(data)) scheduledCheck(false);
      const out = {};
      for (const f of fields) out[f] = data[f];
      return out;
    } catch (e) {
      if (e instanceof ScheduledFailure) throw e;
      scheduledCheck(false);
    }
  };
  async function memberRoom(db, principal, room) {
    const r = await scheduledOne(db,
      "SELECT revision FROM orbit_rooms WHERE id=$1 AND NOT closed", [room]);
    scheduledCheck(r, "unavailable");
    const member = await scheduledOne(db,
      `SELECT joined_after FROM orbit_members
       WHERE room_id=$1 AND account_id=$2 AND active`,
      [room, principal.accountId]);
    scheduledCheck(member, "unavailable");
    return { revision: r.revision, floor: member.joined_after };
  }
  async function schedule(access, rawData) {
    const data = snapData(rawData,
      ["room", "clientId", "envelope", "reply", "sendAt"]);
    scheduledCheck(scheduledUuidOk(data.room) &&
      scheduledUuidOk(data.clientId) && scheduledEnvelopeOk(data.envelope) &&
      (data.reply === undefined || data.reply === null || scheduledUuidOk(data.reply)));
    // D8: validated here, before the transaction/auth resolution,
    // preserving schedule's existing error ordering.
    const nowMs = readClock();
    scheduledCheck(Number.isFinite(nowMs));
    // B13-B AI1: grammar only here. The future window was
    // enforced before the clientId replay lookup below, so an
    // exact lost-response retry arriving after sendAt failed
    // invalid_request instead of returning duplicate:true --
    // pushing clients to mint a new clientId and double-send.
    // Window is enforced after the replay return, for new jobs.
    const sendAtMs = parseIsoInstantMs(data.sendAt);
    scheduledCheck(sendAtMs !== null);
    const sendAt = new Date(sendAtMs);
    return transact(async (db) => {
      const principal = await resolvePrincipal(db, access);
      // B-F6: serialize the pending-cap count per account so
      // concurrent schedules cannot both pass below the cap.
      await db.query(
        "SELECT pg_advisory_xact_lock(246187107, hashtext($1))",
        [principal.accountId]);
      // B22-B AR3: the clientId replay lookup sat below both
      // the pending-cap count and memberRoom(), so an exact
      // lost-response retry after leaving the room (or room
      // closure) failed unavailable although the job was
      // already stored, pushing clients to mint a new clientId
      // and double-send if they rejoin. The row is
      // account-scoped and every field must match exactly, so
      // replaying it leaks nothing new; conflicting reuse is
      // id_conflict, and a genuinely new job keeps the cap +
      // membership checks below. (Idempotent retry / conflict
      // detection also precedes reply validation, as before,
      // and a settled job's envelope is nulled (B-F6) so
      // equality on it only applies while pending/sending.)
      const prior = await scheduledOne(db,
        "SELECT * FROM orbit_scheduled WHERE account_id=$1 AND client_id=$2",
        [principal.accountId, data.clientId]);
      if (prior) {
        scheduledCheck(prior.room_id === data.room &&
          (prior.envelope === null || prior.envelope === data.envelope) &&
          (prior.reply ?? null) === (data.reply ?? null) &&
          prior.device_id === principal.deviceId &&
          new Date(prior.send_at).getTime() === sendAt.getTime(),
          "id_conflict");
        return { ...scheduledView(prior), duplicate: true };
      }
      // B10-B AF3: sendAt is capped at now+366 d when scheduled,
      // but jobs scheduled while the clock was stepped forward
      // stayed pending (envelope retained, cap slots burned)
      // for years after correction -- 100 such jobs made every
      // sane schedule rate_limited (verified). Future-dated
      // rows beyond the whole cap (+60 s skew) do not count
      // toward the cap; dispatchDue settles them failed.
      // B12-B AH2: a pending job whose room revision moved,
      // whose room closed, whose owner was removed or whose
      // device was revoked can never dispatch (delivery
      // re-checks revision/membership, dispatch re-checks the
      // device; revision only moves forward, closed rooms
      // never reopen, revoked devices never un-revoke), yet
      // it burned a cap slot until its send_at -- up to
      // 366 days (verified: 100 doomed jobs rate_limited
      // every fresh schedule, dispatchDue returned []).
      // Count only viable jobs; dispatchDue settles doomed
      // pending jobs visibly below.
      const pending = await scheduledOne(db,
        `SELECT count(*)::int AS n FROM orbit_scheduled j
         JOIN orbit_rooms r ON r.id=j.room_id AND NOT r.closed
           AND r.revision=j.revision
         JOIN orbit_members m ON m.room_id=j.room_id
           AND m.account_id=j.account_id AND m.active
         JOIN orbit_devices d ON d.id=j.device_id
           AND d.account_id=j.account_id AND d.revoked_at IS NULL
         WHERE j.account_id=$1 AND j.status IN ('pending','sending')
           AND j.send_at<=$2`,
        [principal.accountId,
         new Date(nowMs + MAX_SEND_AHEAD_MS + 60_000)]);
      scheduledCheck(pending.n < 100, "rate_limited");
      const { revision: rev, floor } =
        await memberRoom(db, principal, data.room);
      scheduledCheck(sendAtMs > nowMs &&
        sendAtMs <= nowMs + MAX_SEND_AHEAD_MS);
      // B-F6: validate the reply target now, not at dispatch.
      if (data.reply != null)
        scheduledCheck(await scheduledOne(db,
          `SELECT id FROM orbit_events WHERE room_id=$1 AND id=$2
             AND seq>$3 AND kind='message'
             AND NOT EXISTS (SELECT 1 FROM orbit_events d
               WHERE d.room_id=$1 AND d.target=$2 AND d.kind='delete')`,
          [data.room, data.reply, floor]), "bad_reply");
      const row = await scheduledOne(db,
        `INSERT INTO orbit_scheduled(id,account_id,device_id,room_id,revision,
           client_id,envelope,reply,send_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT(account_id,client_id) DO NOTHING RETURNING *`,
        [scheduledUuid(), principal.accountId, principal.deviceId, data.room,
         rev, data.clientId, data.envelope, data.reply ?? null, sendAt]);
      if (!row) {
        const existing = await scheduledOne(db,
          "SELECT * FROM orbit_scheduled WHERE account_id=$1 AND client_id=$2",
          [principal.accountId, data.clientId]);
        scheduledCheck(existing && existing.room_id === data.room &&
          existing.envelope === data.envelope &&
          (existing.reply ?? null) === (data.reply ?? null) &&
          existing.device_id === principal.deviceId &&
          new Date(existing.send_at).getTime() === sendAt.getTime(),
          "id_conflict");
        return { ...scheduledView(existing), duplicate: true };
      }
      return { ...scheduledView(row), duplicate: false };
    });
  }
  async function mutate(access, rawData, work) {
    const data = snapData(rawData, ["id", "sendAt"]);
    scheduledCheck(scheduledUuidOk(data.id));
    return transact(async (db) => {
      const principal = await resolvePrincipal(db, access);
      const row = await scheduledOne(db,
        "SELECT * FROM orbit_scheduled WHERE id=$1 AND account_id=$2 FOR UPDATE",
        [data.id, principal.accountId]);
      scheduledCheck(row, "unavailable");
      return work(db, row, principal);
    });
  }
  const reschedule = (access, data) => mutate(access, data, async (db, row, principal) => {
    // B21-B AQ1: AK3's replay sat below the pending/sending
    // status check, so an exact retry landing after the job
    // settled (sent/cancelled/failed) failed unavailable
    // although the stored send_at already equalled the
    // requested instant. Same-instant replay returns the
    // stored view truthfully (status included, never revived)
    // whatever the status; a different instant on a settled
    // job keeps the unavailable below.
    const settledReplayMs = parseIsoInstantMs(data.sendAt);
    if (!["pending", "sending"].includes(row.status)) {
      scheduledCheck(settledReplayMs !== null &&
        settledReplayMs === +row.send_at, "unavailable");
      return scheduledView(row);
    }
    // B15-B AK3: reschedule was not desired-state -- an exact
    // lost-response retry arriving after the new sendAt (or
    // after a roster move) failed invalid_request /
    // roster_changed although the job already sat at that
    // instant, and a same-instant retry that did land reset
    // the attempt budget and cleared any dispatch claim.
    // Grammar-parse only: an instant equal to the stored
    // send_at is a no-op replay (attempts/claim untouched).
    // Anything else falls through to the existing membership,
    // roster and future-window checks in their old order.
    const replayMs = parseIsoInstantMs(data.sendAt);
    if (replayMs !== null && replayMs === +row.send_at)
      return scheduledView(row);
    // B-F6: reschedule revalidates membership and roster revision;
    // a job for a changed roster must be reviewed, not silently
    // moved. (Dispatch rechecks again.)
    const { revision } = await memberRoom(db, principal, row.room_id);
    scheduledCheck(revision === row.revision, "roster_changed");
    // D8: validated here, after resolve + row lock + membership +
    // roster-revision check, preserving reschedule's existing
    // error ordering (unavailable/roster_changed mask a bad sendAt).
    const sendAtMs = parseSendAt(data.sendAt, readClock());
    scheduledCheck(sendAtMs !== null);
    const sendAt = new Date(sendAtMs);
    // B5-B AA6: reschedule kept the old attempts/failure, so a
    // job the user explicitly moved after 4 transient failures
    // terminally retry_exhausted on its next single failure
    // (and listed as pending+internal_error meanwhile). A
    // user reschedule is a fresh dispatch budget.
    return scheduledView(await scheduledOne(db,
      `UPDATE orbit_scheduled SET send_at=$2,status='pending',
         attempts=0,failure=NULL,
         claim_id=NULL,claimed_at=NULL,next_attempt_at=NULL
         WHERE id=$1 RETURNING *`,
      [row.id, sendAt]));
  });
  const cancel = (access, data) => mutate(access, data, async (db, row) => {
    if (!["pending", "sending"].includes(row.status)) return scheduledView(row);
    return scheduledView(await scheduledOne(db,
      `UPDATE orbit_scheduled SET status='cancelled',envelope=NULL,
         settled_at=clock_timestamp(),
         claim_id=NULL,claimed_at=NULL,next_attempt_at=NULL
         WHERE id=$1 RETURNING *`,
      [row.id]));
  });
  async function list(access) {
    return transact(async (db) => {
      const principal = await resolvePrincipal(db, access);
      const { rows } = await db.query(
        // B19-B AO6: pending ordered send_at DESC returned the
        // furthest-future jobs first and, past 100 pending rows
        // (doomed/legacy rows accumulate until dispatch sweeps
        // them), hid the nearest-due job entirely. Pending is
        // nearest-first; settled stays most-recent-first.
        `SELECT * FROM orbit_scheduled WHERE account_id=$1
         ORDER BY (status IN ('pending','sending')) DESC,
           CASE WHEN status IN ('pending','sending')
             THEN send_at END ASC,
           send_at DESC, id
         LIMIT 100`,
        [principal.accountId]);
      return rows.map(scheduledView);
    });
  }
  async function dispatchDue(credentialsFor, now) {
    // Recover unfinished claims left by older workers. The existing sender +
    // clientId constraint makes replay safe if an earlier append committed.
    // Deferral applies to pending retries only; 'sending' /
    // sent-inflight recovery is immediate (a crashed claim must
    // not wait out a backoff meant for a pending job).
    // B11-B AG4: AF3 bounded send_at, but a next_attempt_at
    // stamped while the clock was stepped forward parked a due
    // job pending (envelope retained, cap slot burned) for
    // years after correction (verified dispatchDue returned
    // []). No legit deferral exceeds the 15-minute backoff cap
    // (MLS defer is 60 s), so a stamp further out (+60 s skew)
    // is a broken clock and the job is due now.
    const due = `send_at <= $1
      AND ((status='pending' AND attempts < ${MAX_SCHEDULED_ATTEMPTS}
             AND (next_attempt_at IS NULL OR next_attempt_at <= $1
                  OR next_attempt_at > $1 + interval '16 minutes'))
      OR status='sending' OR (status='sent' AND failure='inflight'))`;
    // B3-B: non-finite clock/now made cutoff an Invalid Date
    // and the due query failed opaquely every tick; refuse
    // like reminders.claimDue (worker stage isolation surfaces
    // it, no job state is touched).
    // B55-C: one clock reading per dispatchDue entry (the
    // default argument plus finite/min checks read it three
    // times, so a flipping clock cut off against a reading
    // the finite check never saw).
    const clockNow = readClock();
    if (now === undefined) now = clockNow;
    if (!Number.isFinite(now) || !Number.isFinite(clockNow))
      throw new Error("invalid clock");
    const cutoff = new Date(Math.min(now, clockNow));
    // B10-B AF3: settle future-dated pending jobs (see schedule)
    // visibly as failed/invalid_clock, envelope dropped, in
    // bounded batches -- never silently sent years late and
    // never retained pending forever. A legit job can only be
    // caught by a backward clock step larger than the 60 s
    // skew after scheduling near the 366 d horizon (the same
    // fail-closed bound AE1/AE2 accept); it shows in list().
    const future = await transact(db => db.query(
      `UPDATE orbit_scheduled SET status='failed',
         failure='invalid_clock',envelope=NULL,
         settled_at=clock_timestamp(),
         claim_id=NULL,claimed_at=NULL,next_attempt_at=NULL
       WHERE id IN (SELECT id FROM orbit_scheduled
         WHERE status='pending' AND send_at>$1
         ORDER BY send_at,id LIMIT 50)
       RETURNING id`,
      [new Date(cutoff.getTime() + MAX_SEND_AHEAD_MS + 60_000)]));
    // B12-B AH2: settle deterministically doomed pending jobs
    // (see schedule cap) now, in bounded batches, instead of
    // retaining their envelopes and cap slots until send_at.
    // A job that could still send is untouched: revision
    // match + open room + active member + live device is
    // exactly the dispatch viability set.
    const doomed = await transact(db => db.query(
      `UPDATE orbit_scheduled j SET status='failed',
         failure=CASE WHEN EXISTS (SELECT 1 FROM orbit_rooms r
             WHERE r.id=j.room_id AND NOT r.closed
               AND r.revision<>j.revision)
           THEN 'roster_changed' ELSE 'unavailable' END,
         envelope=NULL,settled_at=clock_timestamp(),
         claim_id=NULL,claimed_at=NULL,next_attempt_at=NULL
       WHERE j.id IN (SELECT j2.id FROM orbit_scheduled j2
         WHERE j2.status='pending' AND NOT EXISTS (
           SELECT 1 FROM orbit_rooms r
           JOIN orbit_members m ON m.room_id=r.id
             AND m.account_id=j2.account_id AND m.active
           JOIN orbit_devices d ON d.id=j2.device_id
             AND d.account_id=j2.account_id AND d.revoked_at IS NULL
           WHERE r.id=j2.room_id AND NOT r.closed
             AND r.revision=j2.revision)
         ORDER BY j2.send_at,j2.id LIMIT 50)
       RETURNING j.id, j.failure`));
    const { rows } = await transact(db => db.query(
      `SELECT id,attempts,send_at::text AS send_at FROM orbit_scheduled WHERE ${due} ORDER BY send_at,id LIMIT 50`,
      [cutoff]));
    const results = future.rows.map(({ id }) =>
      ({ id, status: "failed", failure: "invalid_clock" }));
    for (const { id, failure } of doomed.rows)
      results.push({ id, status: "failed", failure });
    for (const { id,attempts,send_at } of rows) {
      try {
        const result = await transact(async db => {
          const job = await scheduledOne(db,
            `SELECT * FROM orbit_scheduled WHERE ${due} AND id=$2
             FOR UPDATE SKIP LOCKED`, [cutoff, id]);
          if (!job) return;
          let outcome;
          try {
            // REV-02: credentialsFor is optional. The deployed server
            // has no user access token to supply, which previously
            // left scheduled dispatch unwired there. Without it the
            // worker acts as the job's own account/device after
            // revalidating that the device is not revoked; delivery
            // send still rechecks membership, revision and blocks.
            let principal;
            if (credentialsFor) {
              scheduledCheck(resolveFn !== null, "unavailable");
              principal = snapPrincipal(await resolveFn(db, await credentialsFor({ ...job })));
            } else {
              const device = await scheduledOne(db,
                `SELECT account_id FROM orbit_devices
                 WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL`,
                [job.device_id, job.account_id]);
              scheduledCheck(device, "unavailable");
              principal = { accountId: job.account_id, deviceId: job.device_id };
            }
            scheduledCheck(principal.accountId === job.account_id &&
              principal.deviceId === job.device_id, "unavailable");
            // B-F6: an MLS-suspended room defers the job (retryable)
            // instead of terminally failing it; the rekey commit
            // clears suspension and a later tick sends.
            const mls = await scheduledOne(db,
              "SELECT suspended FROM orbit_mls_groups WHERE room_id=$1",
              [job.room_id]);
            if (mls?.suspended) {
              // B3-B: suspension is not a dispatch failure and
              // must not burn attempts -- previously 5 worker
              // ticks (~25 s at the 5 s default) terminally
              // failed the job and nulled its envelope while
              // the rekey was still pending (verified), and
              // suspended jobs head-of-line blocked the
              // LIMIT 50 due scan for every later job. Defer
              // 60 s via next_attempt_at (migration 032);
              // attempts/envelope untouched, a later tick
              // after the rekey commit sends.
              outcome = { id, status: "pending", failure: "mls_suspended" };
              await db.query(
                `UPDATE orbit_scheduled SET status='pending',
                   failure='mls_suspended',
                   next_attempt_at=$2,
                   claim_id=NULL,claimed_at=NULL WHERE id=$1`,
                [id, new Date(cutoff.getTime() + 60_000)]);
              return outcome;
            }
            // Reuse the normal send checks and room lock. Append and completion
            // must commit together even if the process dies between statements.
            if (job.envelope === null) {
              // Settled job re-dispatched for inflight recovery:
              // the envelope was dropped on settle (B-F6), so
              // duplicate detection is by sender+clientId event.
              const priorEvent = await scheduledOne(db,
                `SELECT id FROM orbit_events
                 WHERE sender=$1 AND client_id=$2 AND room_id=$3`,
                [job.account_id, job.client_id, job.room_id]);
              scheduledCheck(priorEvent, "invalid_request");
              outcome = { id, status: "sent", duplicate: true };
              await db.query(
                `UPDATE orbit_scheduled SET attempts=attempts+1,
                   status='sent',failure=NULL,
                   settled_at=clock_timestamp(),
                   claim_id=NULL,claimed_at=NULL,next_attempt_at=NULL
                   WHERE id=$1`, [id]);
              return outcome;
            }
            const writer = delivery({ transaction: work => work(db) });
            const sent = await writer.send(principal, {
              room: job.room_id, rev: job.revision, clientId: job.client_id,
              envelope: job.envelope, ...(job.reply ? { reply: job.reply } : {}),
            });
            outcome = { id, status: "sent", duplicate: sent.duplicate };
          } catch (error) {
            if (!(error instanceof ScheduledFailure) ||
                !["roster_changed","unavailable","id_conflict","bad_reply",
                  "sign_in","invalid_request"].includes(error.code)) throw error;
            outcome = { id, status: "failed", failure: error.code };
          }
          // B-F6: settled jobs (sent/failed) drop the envelope;
          // metadata stays for the owner list until retention.
          await db.query(
            `UPDATE orbit_scheduled SET attempts=attempts+1,status=$2,
               failure=$3,envelope=NULL,settled_at=clock_timestamp(),
               claim_id=NULL,claimed_at=NULL,next_attempt_at=NULL
               WHERE id=$1`,
            [id, outcome.status, outcome.failure ?? null]);
          return outcome;
        });
        if (result) results.push(result);
      } catch {
        // The event transaction failed. Count a bounded retry only if the
        // same job is still due and unchanged. A concurrent success, cancel,
        // reschedule or an ambiguous commit must not be overwritten.
        let state;
        try {
          // B3-B: bounded exponential backoff (30 s doubling,
          // 15 min cap) via next_attempt_at; without it a
          // transient internal error exhausted all 5 attempts
          // in 5 worker ticks (~25 s) and nulled the envelope.
          const backoffMs = Math.min(30_000 * 2 ** attempts, 900_000);
          const retryClock = readClock();
          const retryAt = new Date(Math.max(cutoff.getTime(),
            Number.isFinite(retryClock) ? retryClock : cutoff.getTime()) + backoffMs);
          state=await transact(db=>scheduledOne(db,
            `UPDATE orbit_scheduled SET attempts=attempts+1,
               status=CASE WHEN attempts+1 >= $4 THEN 'failed' ELSE 'pending' END,
               failure=CASE WHEN attempts+1 >= $4 THEN 'retry_exhausted' ELSE 'internal_error' END,
               envelope=CASE WHEN attempts+1 >= $4 THEN NULL ELSE envelope END,
               settled_at=CASE WHEN attempts+1 >= $4 THEN clock_timestamp() ELSE settled_at END,
               next_attempt_at=CASE WHEN attempts+1 >= $4 THEN NULL ELSE $5::timestamptz END,
               claim_id=NULL,claimed_at=NULL WHERE id=$1 AND attempts=$2 AND send_at=$3
               AND status IN ('pending','sending') RETURNING status,failure`,
            [id,attempts,send_at,MAX_SCHEDULED_ATTEMPTS,retryAt]));
        } catch {
          // If even the failure record cannot commit, retain the old state.
        }
        if (state) results.push({id,...state});
        else results.push({id,status:"pending",failure:"internal_error"});
      }
    }
    return results;
  }
  return { schedule, reschedule, cancel, list, dispatchDue };
}
