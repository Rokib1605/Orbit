// Synthetic reminder planning plus a durable worker. OS dispatch is pending.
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
const jobId = (plan,a,offset) => `meetup:${plan.id}:r${plan.revision}:${a.accountId}:${offset}`;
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
    const jobs = planReminders(plan, attendees, clock());
    return database.transaction(async (db) => {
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
    return database.transaction(async db => {
      const { rows } = await db.query(
        `UPDATE orbit_reminder_jobs SET status='claimed', claimed_at=$1
         WHERE job_id IN (SELECT job_id FROM orbit_reminder_jobs
           WHERE at <= $1 AND (status='pending' OR
             (status='claimed' AND claimed_at <= $2))
           ORDER BY at,job_id LIMIT 100 FOR UPDATE SKIP LOCKED)
         RETURNING job_id AS "jobId", plan_id AS "planId", revision,
           account_id AS "accountId", offset_minutes AS "offsetMinutes",
           at, claimed_at AS "claimedAt"`, [new Date(now), lease]);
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
