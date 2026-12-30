// Synthetic reminder planning plus a durable worker. OS dispatch is pending.
import { createHash } from "node:crypto";
import { inQuietHours, dhakaMinutes } from "./availability.mjs";

// MB05: defer a reminder that lands in Asia/Dhaka quiet hours to the
// end of the quiet window, unless that would pass the meetup start
// (then keep original time so the reminder is not lost silently).
export function deferForQuietHours(at, startsAt, quietStart, quietEnd) {
  if (quietStart == null || quietEnd == null ||
      !inQuietHours(at, quietStart, quietEnd)) return at;
  const nowMin = dhakaMinutes(at);
  let waitMin = quietEnd - nowMin;
  if (waitMin <= 0) waitMin += 1440;
  const deferred = at + waitMin * 60000;
  return deferred < startsAt ? deferred : at;
}
const offsets = [30,10];
const eligible = attendee => attendee?.going === true && attendee?.muted === false &&
  attendee.active !== false && typeof attendee.accountId === "string" && attendee.accountId.length>0;
const validPlan = plan => typeof plan?.id === "string" && plan.id.length>0 &&
  Number.isSafeInteger(plan.revision) && plan.revision>0 &&
  Number.isSafeInteger(plan.startsAt) && plan.confirmed===true && plan.cancelled===false;
// B-F8: deterministic dedup id without embedding the account id
// in plaintext in job rows/logs.
const jobId = (plan,a,offset) => "meetup:" + createHash("sha256")
  .update(`${plan.id}:r${plan.revision}:${a.accountId}:${offset}`)
  .digest("base64url");
export function planReminders(plan,attendees,now=Date.now()) {
  if (!validPlan(plan) || !Number.isFinite(now)) return [];
  const jobs=[];
  for (const offsetMinutes of offsets) {
    const at=plan.startsAt-offsetMinutes*60_000;
    if (at<=now) continue;
    // Ambiguous duplicated recipients must not receive a reminder.
    for (const a of attendees) {
      if (!eligible(a) || attendees.filter(x=>x?.accountId===a.accountId).length!==1) continue;
      jobs.push({jobId:jobId(plan,a,offsetMinutes),planId:plan.id,revision:plan.revision,accountId:a.accountId,offsetMinutes,at});
    }
  }
  return jobs.sort((a,b)=>a.at-b.at || a.jobId.localeCompare(b.jobId));
}
export function reminderStillValid(job,plan,attendee,now=Date.now()) {
  if (!validPlan(plan) || !eligible(attendee) || !job || !Number.isFinite(now) ||
      !offsets.includes(job.offsetMinutes)) return false;
  const at=plan.startsAt-job.offsetMinutes*60_000;
  // Only dispatch within the corresponding window, never after it expires.
  const until=job.offsetMinutes===30 ? plan.startsAt-10*60_000 : plan.startsAt;
  return job.planId===plan.id && job.revision===plan.revision &&
    job.accountId===attendee.accountId && job.at===at &&
    job.jobId===jobId(plan,attendee,job.offsetMinutes) && now>=at && now<until;
}
export function dhakaLabel(utcMs) {
  return new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Dhaka",weekday:"short",day:"numeric",
    month:"short",year:"numeric",hour:"numeric",minute:"2-digit",hour12:true}).format(new Date(utcMs));
}

// --- A08 durable claim/dedup worker (pure planner above kept) ---
// Jobs persist with deterministic IDs; claiming is atomic so two
// workers cannot own the same live lease. OS push dispatch is out of
// scope: claimDue returns jobs for the notification layer to send,
// then markSent/markSkipped settle them.
export function reminderWorker(database, clock = Date.now) {
  async function enqueue(plan, attendees) {
    let jobs = planReminders(plan, attendees, clock());
    return database.transaction(async (db) => {
      // B-F8: when the plan names a real meetup, validate against
      // the database instead of trusting the caller: meetup must
      // exist, be uncancelled, start at the planned time, and each
      // attendee must be an active member who RSVP'd going.
      // Non-uuid synthetic plans keep planner-only behaviour.
      if (/^[a-f0-9-]{36}$/.test(plan?.id ?? "")) {
        const { rows: [meetup] } = await db.query(
          `SELECT room_id,starts_at,cancelled_at,revision
           FROM orbit_meetups WHERE id=$1`, [plan.id]);
        if (!meetup || meetup.cancelled_at ||
            +meetup.starts_at !== plan.startsAt) jobs = [];
        else {
          const valid = [];
          for (const job of jobs) {
            const { rows } = await db.query(
              `SELECT 1 FROM orbit_members m
               JOIN orbit_meetup_rsvps r
                 ON r.meetup_id=$1 AND r.account_id=m.account_id AND r.going
               WHERE m.room_id=$2 AND m.account_id=$3 AND m.active`,
              [plan.id, meetup.room_id, job.accountId]);
            if (rows.length) valid.push(job);
          }
          jobs = valid;
        }
      }
      let inserted = 0;
      for (const job of jobs) {
        const { rows } = await db.query(
          `INSERT INTO orbit_reminder_jobs(job_id,plan_id,revision,
             account_id,offset_minutes,at)
           VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(job_id) DO NOTHING
           RETURNING job_id`,
          [job.jobId, job.planId, job.revision, job.accountId,
           job.offsetMinutes, new Date(job.at)],
        );
        inserted += rows.length;
      }
      return { planned: jobs.length, inserted };
    });
  }

  // A lease can be reclaimed after a crash. claimed_at is the fencing value
  // for each job. The notification provider must deduplicate by jobId too.
  async function claimDue(now = clock()) {
    const lease = new Date(now - 60_000);
    // B-F8: never claim long-past reminders after downtime. The
    // widest dispatch window is 20 minutes (30-min offset until
    // the 10-min offset); older jobs are settled as skipped.
    const windowStart = new Date(now - 20 * 60_000);
    return database.transaction(async db => {
      await db.query(
        `UPDATE orbit_reminder_jobs SET status='skipped'
         WHERE at < $1 AND (status='pending' OR
           (status='claimed' AND claimed_at <= $2))`,
        [windowStart, lease]);
      const { rows } = await db.query(
        `UPDATE orbit_reminder_jobs SET status='claimed', claimed_at=$1
         WHERE job_id IN (SELECT job_id FROM orbit_reminder_jobs
           WHERE at <= $1 AND at >= $3 AND (status='pending' OR
             (status='claimed' AND claimed_at <= $2))
           ORDER BY at,job_id LIMIT 100 FOR UPDATE SKIP LOCKED)
         RETURNING job_id AS "jobId", plan_id AS "planId", revision,
           account_id AS "accountId", offset_minutes AS "offsetMinutes",
           at, claimed_at AS "claimedAt"`, [new Date(now), lease, windowStart]);
      // The pure planner and reminderStillValid use epoch milliseconds.
      return rows.map(row => ({ ...row, at: +row.at, claimedAt: +row.claimedAt }));
    });
  }

  async function settle(job, status) {
    if (!Number.isSafeInteger(job?.claimedAt)) return false;
    return database.transaction(async db => {
      const { rows } = await db.query(
        `UPDATE orbit_reminder_jobs SET status=$2
         WHERE job_id=$1 AND status='claimed' AND claimed_at=$3 RETURNING job_id`,
        [job.jobId, status, new Date(job.claimedAt)]);
      return rows.length === 1;
    });
  }

  return {
    enqueue,
    claimDue,
    markSent: job => settle(job, "sent"),
    markSkipped: job => settle(job, "skipped"),
  };
}
