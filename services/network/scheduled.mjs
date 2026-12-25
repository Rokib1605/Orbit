// B06 scheduled messages: protected device-queue logic (pure).
// Content stays on device until due; an offline phone delays delivery.
// A job must never silently send to a changed group: room revision
// mismatch at dispatch marks it failed for user review.
export function scheduleJob({ id, room, rev, clientId, envelope, sendAt }, now = Date.now()) {
  if (![id,room,clientId,envelope].every(v=>typeof v==="string" && v.length)) throw new Error("invalid_job");
  if (!Number.isInteger(rev) || rev < 1) throw new Error("invalid_job");
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(sendAt) || sendAt <= now) throw new Error("invalid_time");
  return { id, room, rev, clientId, envelope, sendAt, status: "pending" };
}

export function dueJobs(jobs, now = Date.now()) {
  return jobs
    .filter((j) => j.status === "pending" && j.sendAt <= now)
    .sort((a, b) => a.sendAt - b.sendAt);
}

/// Decide dispatch outcome against current room state.
export function dispatchDecision(job, roomState, now = Date.now()) {
  if (job.status !== "pending") return { action: "skip" };
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(job.sendAt))
    return { action: "fail", reason: "invalid_time" };
  if (now < job.sendAt) return { action: "skip" };
  if (!roomState || roomState.room !== job.room || roomState.closed !== false || roomState.member !== true) {
    return { action: "fail", reason: "unavailable" };
  }
  if (roomState.rev !== job.rev) {
    return { action: "fail", reason: "roster_changed" };
  }
  return { action: "send" };
}

export function cancelJob(job) {
  return job.status === "pending" ? { ...job, status: "cancelled" } : job;
}

export function rescheduleJob(job, sendAt, now = Date.now()) {
  if (job.status !== "pending") throw new Error("not_pending");
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(sendAt) || sendAt <= now) throw new Error("invalid_time");
  return { ...job, sendAt };
}

// --- B06 session-bound protected queue (appended; pure logic above kept) ---
import { randomUUID as scheduledUuid } from "node:crypto";
import { delivery, NetworkFailure as ScheduledFailure } from "./delivery.mjs";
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
const scheduledOne = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
const scheduledView = (row) => ({
  id: row.id, room: row.room_id, rev: row.revision,
  clientId: row.client_id, sendAt: row.send_at, status: row.status,
  attempts: row.attempts, failure: row.failure,
});

export const MAX_SCHEDULED_ATTEMPTS=5;
export function scheduledQueue(database, resolve, clock = Date.now) {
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
  async function schedule(access, data) {
    scheduledCheck(data && scheduledUuidOk(data.room) &&
      scheduledUuidOk(data.clientId) && scheduledEnvelopeOk(data.envelope) &&
      (data.reply === undefined || data.reply === null || scheduledUuidOk(data.reply)));
    const sendAt = new Date(data.sendAt);
    scheduledCheck(Number.isFinite(sendAt.getTime()) && sendAt.getTime() > clock() &&
      sendAt.getTime() <= clock() + 366 * 86400_000);
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      // B-F6: serialize the pending-cap count per account so
      // concurrent schedules cannot both pass below the cap.
      await db.query(
        "SELECT pg_advisory_xact_lock(246187107, hashtext($1))",
        [principal.accountId]);
      const pending = await scheduledOne(db,
        `SELECT count(*)::int AS n FROM orbit_scheduled
         WHERE account_id=$1 AND status IN ('pending','sending')`,
        [principal.accountId]);
      if (pending.n >= 100) {
        const existing = await scheduledOne(db,
          "SELECT id FROM orbit_scheduled WHERE account_id=$1 AND client_id=$2",
          [principal.accountId, data.clientId]);
        scheduledCheck(existing, "rate_limited");
      }
      const { revision: rev, floor } =
        await memberRoom(db, principal, data.room);
      // Idempotent retry / conflict detection precedes reply
      // validation: a conflicting reuse of clientId is id_conflict
      // even if its (different) reply target is also invalid, and a
      // settled job's envelope is nulled (B-F6) so equality on it
      // only applies while the job is still pending/sending.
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
  async function mutate(access, data, work) {
    scheduledCheck(data && scheduledUuidOk(data.id));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const row = await scheduledOne(db,
        "SELECT * FROM orbit_scheduled WHERE id=$1 AND account_id=$2 FOR UPDATE",
        [data.id, principal.accountId]);
      scheduledCheck(row, "unavailable");
      return work(db, row, principal);
    });
  }
  const reschedule = (access, data) => mutate(access, data, async (db, row, principal) => {
    scheduledCheck(["pending", "sending"].includes(row.status), "unavailable");
    // B-F6: reschedule revalidates membership and roster revision;
    // a job for a changed roster must be reviewed, not silently
    // moved. (Dispatch rechecks again.)
    const { revision } = await memberRoom(db, principal, row.room_id);
    scheduledCheck(revision === row.revision, "roster_changed");
    const sendAt = new Date(data.sendAt);
    scheduledCheck(Number.isFinite(sendAt.getTime()) && sendAt.getTime() > clock() &&
      sendAt.getTime() <= clock() + 366 * 86400_000);
    return scheduledView(await scheduledOne(db,
      `UPDATE orbit_scheduled SET send_at=$2,status='pending',
         claim_id=NULL,claimed_at=NULL WHERE id=$1 RETURNING *`,
      [row.id, sendAt]));
  });
  const cancel = (access, data) => mutate(access, data, async (db, row) => {
    if (!["pending", "sending"].includes(row.status)) return scheduledView(row);
    return scheduledView(await scheduledOne(db,
      `UPDATE orbit_scheduled SET status='cancelled',envelope=NULL,
         settled_at=clock_timestamp(),
         claim_id=NULL,claimed_at=NULL WHERE id=$1 RETURNING *`,
      [row.id]));
  });
  async function list(access) {
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const { rows } = await db.query(
        `SELECT * FROM orbit_scheduled WHERE account_id=$1
         ORDER BY (status IN ('pending','sending')) DESC, send_at DESC
         LIMIT 100`,
        [principal.accountId]);
      return rows.map(scheduledView);
    });
  }
  async function dispatchDue(credentialsFor, now = clock()) {
    // Recover unfinished claims left by older workers. The existing sender +
    // clientId constraint makes replay safe if an earlier append committed.
    const due = `send_at <= $1 AND ((status='pending' AND attempts < ${MAX_SCHEDULED_ATTEMPTS})
      OR status='sending' OR (status='sent' AND failure='inflight'))`;
    const cutoff = new Date(Math.min(now, clock()));
    const { rows } = await database.transaction(db => db.query(
      `SELECT id,attempts,send_at::text AS send_at FROM orbit_scheduled WHERE ${due} ORDER BY send_at,id LIMIT 50`,
      [cutoff]));
    const results = [];
    for (const { id,attempts,send_at } of rows) {
      try {
        const result = await database.transaction(async db => {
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
              principal = await resolve(db, await credentialsFor({ ...job }));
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
              outcome = { id, status: "pending", failure: "mls_suspended" };
              await db.query(
                `UPDATE orbit_scheduled SET attempts=attempts+1,
                   status=CASE WHEN attempts+1 >= $2 THEN 'failed'
                               ELSE 'pending' END,
                   failure=CASE WHEN attempts+1 >= $2
                                THEN 'retry_exhausted'
                                ELSE 'mls_suspended' END,
                   envelope=CASE WHEN attempts+1 >= $2 THEN NULL
                                 ELSE envelope END,
                   settled_at=CASE WHEN attempts+1 >= $2
                                   THEN clock_timestamp() ELSE settled_at END,
                   claim_id=NULL,claimed_at=NULL WHERE id=$1`,
                [id, MAX_SCHEDULED_ATTEMPTS]);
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
                   claim_id=NULL,claimed_at=NULL WHERE id=$1`, [id]);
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
               claim_id=NULL,claimed_at=NULL WHERE id=$1`,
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
          state=await database.transaction(db=>scheduledOne(db,
            `UPDATE orbit_scheduled SET attempts=attempts+1,
               status=CASE WHEN attempts+1 >= $4 THEN 'failed' ELSE 'pending' END,
               failure=CASE WHEN attempts+1 >= $4 THEN 'retry_exhausted' ELSE 'internal_error' END,
               envelope=CASE WHEN attempts+1 >= $4 THEN NULL ELSE envelope END,
               settled_at=CASE WHEN attempts+1 >= $4 THEN clock_timestamp() ELSE settled_at END,
               claim_id=NULL,claimed_at=NULL WHERE id=$1 AND attempts=$2 AND send_at=$3
               AND status IN ('pending','sending') RETURNING status,failure`,
            [id,attempts,send_at,MAX_SCHEDULED_ATTEMPTS]));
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
