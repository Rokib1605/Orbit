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
import { NetworkFailure as ScheduledFailure } from "./delivery.mjs";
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

export function scheduledQueue(database, resolve, deliveryApi, clock = Date.now) {
  async function memberRoom(db, principal, room) {
    const r = await scheduledOne(db,
      "SELECT revision FROM orbit_rooms WHERE id=$1 AND NOT closed", [room]);
    scheduledCheck(r, "unavailable");
    const member = await scheduledOne(db,
      "SELECT 1 FROM orbit_members WHERE room_id=$1 AND account_id=$2 AND active",
      [room, principal.accountId]);
    scheduledCheck(member, "unavailable");
    return r.revision;
  }
  async function schedule(access, data) {
    scheduledCheck(data && scheduledUuidOk(data.room) &&
      scheduledUuidOk(data.clientId) && scheduledEnvelopeOk(data.envelope) &&
      (data.reply === undefined || data.reply === null || scheduledUuidOk(data.reply)));
    const sendAt = new Date(data.sendAt);
    scheduledCheck(Number.isFinite(sendAt.getTime()) && sendAt.getTime() > clock());
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const rev = await memberRoom(db, principal, data.room);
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
      return work(db, row);
    });
  }
  const reschedule = (access, data) => mutate(access, data, async (db, row) => {
    scheduledCheck(["pending", "sending"].includes(row.status), "unavailable");
    const sendAt = new Date(data.sendAt);
    scheduledCheck(Number.isFinite(sendAt.getTime()) && sendAt.getTime() > clock());
    return scheduledView(await scheduledOne(db,
      `UPDATE orbit_scheduled SET send_at=$2,status='pending',
         claim_id=NULL,claimed_at=NULL WHERE id=$1 RETURNING *`,
      [row.id, sendAt]));
  });
  const cancel = (access, data) => mutate(access, data, async (db, row) => {
    if (!["pending", "sending"].includes(row.status)) return scheduledView(row);
    return scheduledView(await scheduledOne(db,
      `UPDATE orbit_scheduled SET status='cancelled',
         claim_id=NULL,claimed_at=NULL WHERE id=$1 RETURNING *`,
      [row.id]));
  });
  async function list(access) {
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const { rows } = await db.query(
        "SELECT * FROM orbit_scheduled WHERE account_id=$1 ORDER BY send_at",
        [principal.accountId]);
      return rows.map(scheduledView);
    });
  }
  async function dispatchDue(credentialsFor, now = clock()) {
    // Claim due jobs atomically; competing workers lose the claim.
    // Also recover 'sent'+inflight jobs (crash after gate, before ack):
    // resend dedupes on clientId, so delivery stays single.
    const claimId = scheduledUuid();
    const claimed = await database.transaction(async (db) => {
      const { rows } = await db.query(
        `UPDATE orbit_scheduled SET status='sending',claim_id=$2,
           claimed_at=clock_timestamp()
         WHERE id IN (SELECT id FROM orbit_scheduled
           WHERE (status='pending' AND send_at<=$1)
              OR (status='sent' AND failure='inflight')
           ORDER BY send_at LIMIT 50)
           AND ((status='pending' AND send_at<=$1)
             OR (status='sent' AND failure='inflight'))
         RETURNING *`,
        [new Date(now), claimId]);
      return rows;
    });
    const results = [];
    for (const job of claimed) {
      const fail = async (code, permanent) => {
        await database.transaction(async (db) => {
          await db.query(
            `UPDATE orbit_scheduled SET attempts=attempts+1,failure=$3,
               claim_id=NULL,claimed_at=NULL,
               status=CASE WHEN $4 THEN 'failed' ELSE 'pending' END
             WHERE id=$1 AND claim_id=$2 AND status='sending'`,
            [job.id, claimId, code, permanent]);
        });
        results.push({ id: job.id,
          status: permanent ? "failed" : "pending", failure: code });
      };
      try {
        const credential = credentialsFor(job);
        // Verify original account/device, membership, revision, device
        // not revoked — never send on another device's session.
        const verified = await database.transaction(async (db) => {
          const principal = await resolve(db, credential);
          if (principal.accountId !== job.account_id ||
              principal.deviceId !== job.device_id) return "unavailable";
          const device = await scheduledOne(db,
            "SELECT revoked_at FROM orbit_devices WHERE id=$1 AND account_id=$2",
            [job.device_id, job.account_id]);
          if (!device || device.revoked_at) return "unavailable";
          const room = await scheduledOne(db,
            "SELECT revision,closed FROM orbit_rooms WHERE id=$1", [job.room_id]);
          if (!room || room.closed) return "unavailable";
          if (room.revision !== job.revision) return "roster_changed";
          const member = await scheduledOne(db,
            `SELECT 1 FROM orbit_members WHERE room_id=$1 AND account_id=$2
             AND active`, [job.room_id, job.account_id]);
          return member ? null : "unavailable";
        });
        if (verified) { await fail(verified, true); continue; }
        // Gate: linearize against cancel/reschedule. If either landed
        // after claim, claim_id/status changed and gate fails -> no send.
        // If gate wins, cancel sees 'sent' and cannot cancel a sent job.
        const gated = await database.transaction(async (db) => {
          const row = await scheduledOne(db,
            `UPDATE orbit_scheduled SET status='sent',failure='inflight'
             WHERE id=$1 AND claim_id=$2 AND status='sending' RETURNING id`,
            [job.id, claimId]);
          return Boolean(row);
        });
        if (!gated) {
          results.push({ id: job.id, status: "skipped" });
          continue;
        }
        const sent = await deliveryApi.send(credential, {
          room: job.room_id, rev: job.revision, clientId: job.client_id,
          envelope: job.envelope,
          ...(job.reply ? { reply: job.reply } : {}),
        });
        await database.transaction(async (db) => {
          await db.query(
            `UPDATE orbit_scheduled SET attempts=attempts+1,failure=NULL,
               claim_id=NULL,claimed_at=NULL
             WHERE id=$1 AND claim_id=$2 AND status='sent'`,
            [job.id, claimId]);
        });
        results.push({ id: job.id, status: "sent", duplicate: sent.duplicate });
      } catch (error) {
        const code = error instanceof ScheduledFailure ? error.code : "internal_error";
        const permanent = ["roster_changed", "unavailable", "id_conflict",
          "bad_reply", "sign_in"].includes(code);
        // Post-gate failures: job is sent+inflight; revert for retry or
        // fail permanently, only while our claim still holds.
        await database.transaction(async (db) => {
          await db.query(
            `UPDATE orbit_scheduled SET attempts=attempts+1,failure=$3,
               claim_id=NULL,claimed_at=NULL,
               status=CASE WHEN $4 THEN 'failed' ELSE 'pending' END
             WHERE id=$1 AND claim_id=$2 AND status IN ('sending','sent')`,
            [job.id, claimId, code, permanent]);
        });
        results.push({ id: job.id,
          status: permanent ? "failed" : "pending", failure: code });
      }
    }
    return results;
  }
  return { schedule, reschedule, cancel, list, dispatchDue };
}
