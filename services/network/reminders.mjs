// Synthetic reminder planning plus a durable worker. OS dispatch is pending.
// B1-A wiring (flag f26_reminders, default OFF everywhere, staging
// synthetic-ack only, production forced off): syncMeetupReminders
// enqueues/invalidates inside the meetup/poll transaction,
// validateReminderJob rechecks meetup/RSVP/mute/quiet at dispatch,
// and createReminderDispatcher sends a content-free wake-up via a
// SYNTHETIC provider only. Push tokens are hashed-only and real
// FCM/APNs are absent: no push delivery, no 30-min notification and
// no 10-min OS alarm is proven or promised by this wiring.
import { createHash } from "node:crypto";
import { inQuietHours, dhakaMinutes } from "./availability.mjs";

// MB05: defer a reminder that lands in Asia/Dhaka quiet hours to the
// end of the quiet window, unless that would pass the meetup start
// (then keep original time so the reminder is not lost silently).
export function deferForQuietHours(at, startsAt, quietStart, quietEnd) {
  // B25-B AU3: a non-finite/out-of-Date-range `at` returned
  // NaN verbatim (AS4 fixed the availability helpers; this
  // sibling was missed). Null signals invalid; an invalid
  // startsAt still keeps the original time below, so a
  // reminder is never lost silently.
  if (!Number.isFinite(at) || Math.abs(at) > 8.64e15) return null;
  if (quietStart == null || quietEnd == null ||
      !inQuietHours(at, quietStart, quietEnd)) return at;
  const nowMin = dhakaMinutes(at);
  let waitMin = quietEnd - nowMin;
  if (waitMin <= 0) waitMin += 1440;
  // B31-B BA2: the wait is minute-granular (dhakaMinutes drops
  // seconds), so adding it to the un-floored instant landed the
  // deferral up to 59.999 s past the quiet window end -- and
  // against a start inside that spill it was discarded entirely,
  // leaving the reminder inside quiet hours. Floor first, like
  // availability.quietWindowEndsAt.
  const deferred = Math.floor(at / 60000) * 60000 + waitMin * 60000;
  return deferred < startsAt ? deferred : at;
}
const offsets = [30,10];
const eligible = attendee => attendee?.going === true && attendee?.muted === false &&
  attendee.active !== false && typeof attendee.accountId === "string" &&
  attendee.accountId.length>0 && attendee.accountId.length<=128;
// B8-B AD3: plan.id/accountId were unbounded and attendees was
// scanned with filter() per attendee -- 20k attendees took
// ~11.5 s (quadratic) and minted 40k jobs; a non-array crashed
// with a TypeError. Rooms cap at 32 members, so 512 attendees
// is generous headroom; ids bound like every other dedup key.
const MAX_PLAN_ATTENDEES = 512;
const validPlan = plan => typeof plan?.id === "string" && plan.id.length>0 &&
  plan.id.length<=128 &&
  Number.isSafeInteger(plan.revision) && plan.revision>0 &&
  Number.isSafeInteger(plan.startsAt) && plan.confirmed===true && plan.cancelled===false;
// B-F8: deterministic dedup id without embedding the account id
// in plaintext in job rows/logs.
// B26-B AV1: the hash input was colon-joined free-form ids, so
// plan "x:r1:y" rev2 acct "z" and plan "x" rev1 acct "y:r2:z"
// minted the identical jobId and the second job deduped away
// on ON CONFLICT(job_id). Hash a JSON tuple: unambiguous for
// any id bytes. (Existing rows re-key on next sync: the keep
// list is recomputed with the new ids, stale rows invalidate.)
const jobId = (plan,a,offset) => "meetup:" + createHash("sha256")
  .update(JSON.stringify([plan.id, plan.revision, a.accountId, offset]))
  .digest("base64url");
export function planReminders(plan,attendees,now=Date.now()) {
  // B53-C: plan/attendee fields were re-read across
  // validation, counting and job minting, so a flipping
  // getter validated one plan/account and minted jobs for
  // another. Snapshot exactly once; unreadable = no jobs.
  try {
    plan = plan && typeof plan === "object" ? {
      id: plan.id, revision: plan.revision,
      startsAt: plan.startsAt, confirmed: plan.confirmed,
      cancelled: plan.cancelled } : plan;
    if (Array.isArray(attendees))
      attendees = attendees.map((a) => a &&
        typeof a === "object" ? { accountId: a.accountId,
          going: a.going, muted: a.muted, active: a.active } : a);
  } catch { return []; }
  // B10-B AF4: startsAt was unbounded here, so a plan 100 years
  // out minted reminder jobs a century ahead (verified); the
  // meetup service caps startsAt at now+366 d, and a plan
  // minted under a stepped clock must not outlive that cap
  // (+60 s skew) after correction either.
  if (!validPlan(plan) || !Number.isFinite(now) ||
      plan.startsAt - now > 366 * 86400_000 + 60_000 ||
      !Array.isArray(attendees) ||
      attendees.length>MAX_PLAN_ATTENDEES) return [];
  // One counting pass (was a filter() scan per attendee).
  const counts=new Map();
  for (const a of attendees)
    if (typeof a?.accountId==="string")
      counts.set(a.accountId,(counts.get(a.accountId)??0)+1);
  const jobs=[];
  for (const offsetMinutes of offsets) {
    const at=plan.startsAt-offsetMinutes*60_000;
    if (at<=now) continue;
    // Ambiguous duplicated recipients must not receive a reminder.
    for (const a of attendees) {
      if (!eligible(a) || counts.get(a.accountId)!==1) continue;
      jobs.push({jobId:jobId(plan,a,offsetMinutes),planId:plan.id,revision:plan.revision,accountId:a.accountId,offsetMinutes,at});
    }
  }
  return jobs.sort((a,b)=>a.at-b.at || a.jobId.localeCompare(b.jobId));
}
export function reminderStillValid(job,plan,attendee,now=Date.now()) {
  // B53-C: snapshot job/plan/attendee once (planReminders
  // parity); a flipping getter must not validate one
  // job/account and dispatch another. Unreadable = false.
  try {
    job = job && typeof job === "object" ? {
      jobId: job.jobId, planId: job.planId,
      revision: job.revision, accountId: job.accountId,
      offsetMinutes: job.offsetMinutes, at: job.at } : job;
    plan = plan && typeof plan === "object" ? {
      id: plan.id, revision: plan.revision,
      startsAt: plan.startsAt, confirmed: plan.confirmed,
      cancelled: plan.cancelled } : plan;
    attendee = attendee && typeof attendee === "object" ? {
      accountId: attendee.accountId, going: attendee.going,
      muted: attendee.muted, active: attendee.active } : attendee;
  } catch { return false; }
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
  // B25-B AU3: NaN/Infinity/string threw an opaque RangeError
  // from Intl; fail closed with null like dhakaMinutes (AS4).
  if (!Number.isFinite(utcMs) || Math.abs(utcMs) > 8.64e15)
    return null;
  return new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Dhaka",weekday:"short",day:"numeric",
    month:"short",year:"numeric",hour:"numeric",minute:"2-digit",hour12:true}).format(new Date(utcMs));
}

// --- A08 durable claim/dedup worker (pure planner above kept) ---
// Jobs persist with deterministic IDs; claiming is atomic so two
// workers cannot own the same live lease. OS push dispatch is out of
// scope: claimDue returns jobs for the notification layer to send,
// then markSent/markSkipped settle them.
export function reminderWorker(database, clock = Date.now) {
  // B53-C: database.transaction was re-read per op (swap
  // after wiring retargeted enqueue/claim/settle, verified)
  // and a throwing/non-function clock crashed claimDue raw
  // instead of the pinned invalid-clock refusal. Pin
  // transaction exactly once (intrinsic bind); unreadable
  // wiring fails ops visibly (worker stage isolation
  // surfaces it), never silently. Clock readings that
  // throw/non-number are the NaN broken clock.
  let pinnedTx = null;
  try {
    // B63-C: array/function database pinned its
    // transaction; plain-object database only.
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  const transact = (fn) => {
    if (pinnedTx === null)
      throw new Error("reminder database unavailable");
    return pinnedTx(fn);
  };
  const readClock = () => {
    try {
      const value = typeof clock === "function" ? clock() : NaN;
      return typeof value === "number" ? value : NaN;
    } catch { return NaN; }
  };
  // B53-C: job fence fields were re-read between the
  // claimedAt check and the settle/defer/failure query, so
  // a flipping getter settled a job the fence never saw.
  const snapJob = (job) => {
    try {
      // B63-C: array/function job fence settled a job.
      return job && typeof job === "object" &&
        !Array.isArray(job) ? {
        jobId: job.jobId, claimedAt: job.claimedAt, at: job.at,
        offsetMinutes: job.offsetMinutes,
        attempts: job.attempts } : null;
    } catch { return null; }
  };
  async function enqueue(plan, attendees) {
    let jobs = planReminders(plan, attendees, readClock());
    return transact(async (db) => {
      // B-F8: when the plan names a real meetup, validate against
      // the database instead of trusting the caller: meetup must
      // exist, be uncancelled, start at the planned time, and each
      // attendee must be an active member who RSVP'd going.
      // Non-uuid synthetic plans keep planner-only behaviour.
      // B53-C: snapshot plan identity once for the
      // in-transaction revalidation (planner already
      // snapshotted its own copy for minting).
      let planId, planRevision, planStartsAt;
      try {
        planId = plan?.id; planRevision = plan?.revision;
        planStartsAt = plan?.startsAt;
      } catch { planId = null; }
      if (typeof planId === "string" &&
          /^[a-f0-9-]{36}$/.test(planId)) {
        const { rows: [meetup] } = await db.query(
          `SELECT m.room_id,m.starts_at,m.cancelled_at,m.revision,
             r.revision AS room_revision, r.closed
           FROM orbit_meetups m JOIN orbit_rooms r ON r.id=m.room_id
           WHERE m.id=$1`, [planId]);
        // B29-B AY5: revision was never checked here, so a
        // plan minted under an old roster revision (or for a
        // retired/closed room) inserted jobs
        // validateReminderJob can only skip at dispatch, while
        // planned/inserted reported success. Match
        // syncMeetupReminders: retired plans enqueue nothing.
        if (!meetup || meetup.cancelled_at || meetup.closed ||
            meetup.revision !== planRevision ||
            meetup.revision !== meetup.room_revision ||
            +meetup.starts_at !== planStartsAt) jobs = [];
        else {
          const valid = [];
          for (const job of jobs) {
            const { rows } = await db.query(
              `SELECT 1 FROM orbit_members m
               JOIN orbit_meetup_rsvps r
                 ON r.meetup_id=$1 AND r.account_id=m.account_id AND r.going
               WHERE m.room_id=$2 AND m.account_id=$3 AND m.active`,
              [planId, meetup.room_id, job.accountId]);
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
  async function claimDue(now = readClock()) {
    // B2-B W6: non-finite clock previously reached the DB as
    // Invalid Date; fail visibly (worker stage isolation
    // surfaces it) instead of claiming/skipping on garbage.
    if (!Number.isFinite(now)) throw new Error("invalid clock");
    const lease = new Date(now - 60_000);
    // B-F8: never claim long-past reminders after downtime. The
    // widest dispatch window is 20 minutes (30-min offset until
    // the 10-min offset); older jobs are settled as skipped.
    const windowStart = new Date(now - 20 * 60_000);
    // B11-B AG5: a claimed_at stamped while the clock was
    // stepped forward never satisfies the 60 s lease-reclaim
    // test after correction, so the job stayed 'claimed' for
    // years -- never reclaimed, never stale-skipped, and
    // cleanup only reaps sent/skipped (verified both arms).
    // A claim stamp beyond now (+60 s skew) is a broken clock:
    // reclaimable like an expired lease. The claimed_at fence
    // still protects settle/defer once reclaimed (the stamp
    // is overwritten below).
    const futureLease = new Date(now + 60_000);
    return transact(async db => {
      // B1-A: a quiet-deferred / retry-backoff job (next_attempt_at
      // in the future) is neither stale-skipped nor claimed early.
      await db.query(
        `UPDATE orbit_reminder_jobs SET status='skipped',
           next_attempt_at=NULL
         WHERE at < $1 AND (next_attempt_at IS NULL OR
             next_attempt_at <= $3 OR
             next_attempt_at > at + (CASE WHEN offset_minutes=30
               THEN interval '20 minutes'
               ELSE interval '10 minutes' END))
           AND (status='pending' OR
           (status='claimed' AND (claimed_at <= $2
             OR claimed_at > $4)))`,
        [windowStart, lease, new Date(now), futureLease]);
      const { rows } = await db.query(
        `UPDATE orbit_reminder_jobs SET status='claimed', claimed_at=$1
         WHERE job_id IN (SELECT job_id FROM orbit_reminder_jobs
           WHERE at <= $1 AND at >= $3 AND
             (next_attempt_at IS NULL OR next_attempt_at <= $1) AND
             (status='pending' OR
             (status='claimed' AND (claimed_at <= $2
               OR claimed_at > $4)))
           ORDER BY at,job_id LIMIT 100 FOR UPDATE SKIP LOCKED)
         RETURNING job_id AS "jobId", plan_id AS "planId", revision,
           account_id AS "accountId", offset_minutes AS "offsetMinutes",
           at, claimed_at AS "claimedAt", attempts`,
        [new Date(now), lease, windowStart, futureLease]);
      // The pure planner and reminderStillValid use epoch milliseconds.
      return rows.map(row => ({ ...row, at: +row.at, claimedAt: +row.claimedAt }));
    });
  }

  async function settle(job, status) {
    job = snapJob(job);
    if (!Number.isSafeInteger(job?.claimedAt)) return false;
    return transact(async db => {
      const { rows } = await db.query(
        `UPDATE orbit_reminder_jobs SET status=$2, next_attempt_at=NULL
         WHERE job_id=$1 AND status='claimed' AND claimed_at=$3 RETURNING job_id`,
        [job.jobId, status, new Date(job.claimedAt)]);
      return rows.length === 1;
    });
  }

  // B1-A: release a claimed job back to pending for a later tick
  // (quiet-hours deferral). Attempts are NOT counted: deferral is
  // suppression policy, not a provider failure. Fenced by claimedAt
  // like settle(), so a stale worker cannot resurrect a settled job.
  async function defer(job, untilMs) {
    // B5-B AA4: defer accepted any safe-integer untilMs, so a
    // far-future deferral (verified +10 years) parked the job
    // pending forever: claimDue neither claims it (next_attempt
    // in future) nor stale-skips it (the skip required
    // next_attempt <= now), and cleanup only reaps
    // sent/skipped. A deferral is only meaningful inside the
    // dispatch window (validateReminderJob already bounds
    // deferUntil there); enforce the same bound here and in
    // the claimDue stale-skip below for pre-existing rows.
    job = snapJob(job);
    const windowMs = job?.offsetMinutes === 30 ? 20 * 60000
      : job?.offsetMinutes === 10 ? 10 * 60000 : null;
    if (!Number.isSafeInteger(job?.claimedAt) ||
        !Number.isSafeInteger(untilMs) || windowMs === null ||
        !Number.isFinite(job.at) || untilMs > job.at + windowMs)
      return false;
    return transact(async db => {
      const { rows } = await db.query(
        `UPDATE orbit_reminder_jobs SET status='pending',
           claimed_at=NULL, next_attempt_at=$3
         WHERE job_id=$1 AND status='claimed' AND claimed_at=$2
         RETURNING job_id`,
        [job.jobId, new Date(job.claimedAt), new Date(untilMs)]);
      return rows.length === 1;
    });
  }

  // B1-A bounded retries: a throwing notify() counts an attempt and
  // backs off (30s, 60s, 120s, ... capped 5m); at maxAttempts, or
  // when the backoff would land at/after the dispatch window end,
  // the job settles skipped instead of retrying forever. Returns
  // "retry" | "exhausted" | false (fence lost).
  async function recordFailure(job, now = readClock(), maxAttempts = 5) {
    job = snapJob(job);
    if (!Number.isSafeInteger(job?.claimedAt) ||
        !Number.isFinite(now) || !Number.isFinite(job.at) ||
        !offsets.includes(job.offsetMinutes) ||
        !Number.isInteger(maxAttempts) ||
        maxAttempts < 1 || maxAttempts > 10) return false;
    const attempts = (Number.isInteger(job.attempts) ? job.attempts : 0) + 1;
    const windowEnd = job.at + (job.offsetMinutes === 30 ? 20 : 10) * 60000;
    const nextAt = now + Math.min(300_000, 30_000 * 2 ** (attempts - 1));
    const exhausted = attempts >= maxAttempts || nextAt >= windowEnd;
    return transact(async db => {
      const { rows } = await db.query(
        `UPDATE orbit_reminder_jobs SET attempts=$3,
           status=$4, claimed_at=NULL, next_attempt_at=$5
         WHERE job_id=$1 AND status='claimed' AND claimed_at=$2
         RETURNING job_id`,
        [job.jobId, new Date(job.claimedAt), attempts,
         exhausted ? "skipped" : "pending",
         exhausted ? null : new Date(nextAt)]);
      return rows.length === 1 ? (exhausted ? "exhausted" : "retry") : false;
    });
  }

  return {
    enqueue,
    claimDue,
    defer,
    recordFailure,
    markSent: job => settle(job, "sent"),
    markSkipped: job => settle(job, "skipped"),
  };
}

// B1-A enqueue/invalidation sync, run INSIDE the caller's meetup /
// poll-convert transaction (db is the transaction client) so a
// meetup mutation and its reminder jobs commit or roll back
// together. Idempotent: deterministic job ids dedupe replays, a
// skipped job revives only when the attendee is going again and
// the offset is still in the future, a sent job never re-sends.
// Cancelled / past / roster-retired meetups and attendees who are
// no longer going/active have their pending+claimed jobs skipped
// (reschedule = cancel + create new id, so old jobs die here and
// the new meetup enqueues its own on RSVP). Chat mute and F09
// quiet are dispatch-time checks (validateReminderJob), not
// enqueue-time: muting after RSVP must suppress, unmuting before
// dispatch must not lose the reminder.
export async function syncMeetupReminders(db, meetupId, now = Date.now()) {
  const { rows: [meetup] } = await db.query(
    `SELECT m.id,m.room_id,m.starts_at,m.cancelled_at,m.revision,
       r.revision AS room_revision, r.closed
     FROM orbit_meetups m JOIN orbit_rooms r ON r.id=m.room_id
     WHERE m.id=$1`, [meetupId]);
  if (!meetup) return { planned: 0, inserted: 0, invalidated: 0 };
  const invalidate = async (extra, params) => {
    const { rows } = await db.query(
      `UPDATE orbit_reminder_jobs SET status='skipped',
         claimed_at=NULL, next_attempt_at=NULL
       WHERE plan_id=$1 AND status IN ('pending','claimed') ${extra}
       RETURNING job_id`, [meetupId, ...params]);
    return rows.length;
  };
  if (meetup.cancelled_at || meetup.closed ||
      !Number.isFinite(now) || +meetup.starts_at <= now ||
      // B10-B AF4: future-dated meetup (AF2) -- invalidate its
      // pending jobs instead of enqueuing more years out.
      +meetup.starts_at - now > 366 * 86400_000 + 60_000 ||
      meetup.revision !== meetup.room_revision)
    return { planned: 0, inserted: 0, invalidated: await invalidate("", []) };
  const { rows: going } = await db.query(
    `SELECT r.account_id FROM orbit_meetup_rsvps r
     JOIN orbit_members m ON m.room_id=$2 AND m.account_id=r.account_id
       AND m.active
     WHERE r.meetup_id=$1 AND r.going`, [meetupId, meetup.room_id]);
  const plan = { id: meetup.id, revision: meetup.revision,
    startsAt: +meetup.starts_at, confirmed: true, cancelled: false };
  // muted:false here by design (see header): dispatch rechecks.
  const jobs = planReminders(plan, going.map((r) => ({
    accountId: r.account_id, going: true, muted: false })), now);
  let inserted = 0;
  for (const job of jobs) {
    const { rows } = await db.query(
      `INSERT INTO orbit_reminder_jobs(job_id,plan_id,revision,
         account_id,offset_minutes,at)
       VALUES($1,$2,$3,$4,$5,$6)
       ON CONFLICT(job_id) DO UPDATE SET status='pending',
         claimed_at=NULL, next_attempt_at=NULL, attempts=0, at=EXCLUDED.at
         WHERE orbit_reminder_jobs.status='skipped'
       RETURNING job_id, (xmax = 0) AS fresh`,
      [job.jobId, job.planId, job.revision, job.accountId,
       job.offsetMinutes, new Date(job.at)]);
    if (rows[0]?.fresh) inserted++;
  }
  // Anyone no longer going/active, or a stale revision/time job,
  // loses pending+claimed reminders for this meetup.
  // B2-B W4: keep every going attendee's deterministic job ids
  // for BOTH offsets, not only the future jobs planReminders
  // returned. Previously an unrelated RSVP/create-replay sync
  // inside the 30-min window (at <= now, so the 30m job was not
  // re-planned) invalidated a pending deferred/backoff 30m job
  // for attendees who were still going. In-window jobs settle
  // via claimDue/validate; this only stops sync killing them.
  const keep = going.flatMap((r) => offsets.map((offset) =>
    jobId(plan, { accountId: r.account_id }, offset)));
  const invalidated = await invalidate(
    keep.length ? "AND NOT (job_id = ANY($2::text[]))" : "",
    keep.length ? [keep] : []);
  return { planned: jobs.length, inserted, invalidated };
}

// B1-A dispatch-time validation. Returns true (send), false (skip:
// cancelled/rescheduled/retired/not-going/muted/outside window), or
// { deferUntil } (F09 quiet now, but quiet ends inside the dispatch
// window). Quiet that runs past the window end suppresses (skip):
// F09 quiet wins over the reminder; deferForQuietHours' planner
// policy of sending anyway is deliberately not used at dispatch.
export function validateReminderJob(options = {}) {
  // B53-C: options were destructured in the signature (a
  // throwing database/availability/clock getter crashed
  // construction raw, verified), database.transaction and
  // availability.quietInfo were re-read per job (swapping
  // quietInfo after wiring flipped dispatch suppression,
  // verified), a throwing clock crashed validation raw,
  // and job fields were re-read across the member query
  // and the quiet check (verified: member validated for
  // one account, quiet checked for another). Snapshot
  // wiring + job exactly once, pin transaction/quietInfo
  // (intrinsic bind); unreadable wiring validates false
  // (skip, never dispatch unvalidated), never raw.
  let database, availability = null, clock = Date.now,
    wiringUnreadable = false;
  try {
    if (!options || typeof options !== "object" ||
        Array.isArray(options)) throw new Error("options");
    database = options.database;
    const avail = options.availability;
    availability = avail === undefined ? null : avail;
    const clk = options.clock;
    clock = clk === undefined ? Date.now : clk;
  } catch { wiringUnreadable = true; }
  let pinnedTx = null, quietInfoFn = null, quietWired = false;
  try {
    // B63-C: array/function database pinned its
    // transaction; plain-object database only.
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  try {
    if (availability !== null && availability !== undefined) {
      quietWired = true;
      // B63-C: array/function availability pinned quietInfo.
      const fn = availability &&
        typeof availability === "object" &&
        !Array.isArray(availability)
        ? availability.quietInfo : null;
      if (typeof fn === "function")
        quietInfoFn = Function.prototype.bind.call(fn, availability);
    }
  } catch { quietInfoFn = null; }
  const readClock = () => {
    try {
      const value = typeof clock === "function" ? clock() : NaN;
      return typeof value === "number" ? value : NaN;
    } catch { return NaN; }
  };
  return async (job) => {
    if (wiringUnreadable || pinnedTx === null) return false;
    // A wired-but-unreadable quiet check must not dispatch.
    if (quietWired && quietInfoFn === null) return false;
    let snap;
    try {
      // B63-C: array/function job fields validated as a job.
      snap = job && typeof job === "object" &&
        !Array.isArray(job) ? {
        planId: job.planId, revision: job.revision,
        accountId: job.accountId,
        offsetMinutes: job.offsetMinutes, at: job.at } : null;
    } catch { return false; }
    const now = readClock();
    if (!snap || !offsets.includes(snap.offsetMinutes) ||
        !Number.isFinite(now) || !Number.isFinite(snap.at))
      return false;
    const until = snap.at +
      (snap.offsetMinutes === 30 ? 20 : 10) * 60000;
    if (now < snap.at || now >= until) return false;
    const ok = await pinnedTx(async (db) => {
      const { rows: [meetup] } = await db.query(
        `SELECT m.room_id,m.starts_at,m.cancelled_at,m.revision,
           r.revision AS room_revision, r.closed
         FROM orbit_meetups m JOIN orbit_rooms r ON r.id=m.room_id
         WHERE m.id=$1`, [snap.planId]);
      if (!meetup || meetup.cancelled_at || meetup.closed ||
          meetup.revision !== snap.revision ||
          meetup.revision !== meetup.room_revision ||
          +meetup.starts_at !== snap.at + snap.offsetMinutes * 60000)
        return false;
      const { rows } = await db.query(
        `SELECT 1 FROM orbit_members m
         JOIN orbit_meetup_rsvps r ON r.meetup_id=$1
           AND r.account_id=m.account_id AND r.going
         LEFT JOIN orbit_chat_prefs p ON p.account_id=m.account_id
           AND p.room_id=m.room_id
         WHERE m.room_id=$2 AND m.account_id=$3 AND m.active
           AND (p.mute_until IS NULL OR p.mute_until <= $4
             OR p.mute_until > $5)`,
        // B9-B AE4: future-dated mute (see notifications.mjs)
        // must not suppress reminders for years either.
        [snap.planId, meetup.room_id, snap.accountId, new Date(now),
         new Date(now + 366 * 86400_000 + 60_000)]);
      return rows.length === 1;
    });
    if (!ok) return false;
    if (!quietWired) return true;
    // Runtime quiet-check failure propagates (worker
    // bounded retry, no dispatch), as before; only the
    // result fields are snapshotted exactly once.
    const raw = await quietInfoFn(snap.accountId, now);
    // B63-C: array/function quiet result decided dispatch.
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      return false;
    const quiet = raw.quiet, quietUntil = raw.until;
    if (quiet)
      return quietUntil !== null && quietUntil > now &&
        quietUntil < until ? { deferUntil: quietUntil } : false;
    return true;
  };
}

// B1-A synthetic dispatcher: content-free wake-up payload only
// ({deviceId, provider, kind:"reminder", dedupKey: jobId} -- no
// title/location/sender/room), deduped by the job claim/settle
// fence plus the deterministic dedupKey. The provider MUST be the
// labelled synthetic one; a real FCM/APNs adapter is absent
// (hashed-only tokens, owner credentials) and wiring one here is
// refused in code rather than faked. Provider throws propagate so
// the worker counts a bounded job-level retry; no registered
// target is {suppressed:"no_targets"}, never a fake "sent".
export function createReminderDispatcher(options = {}) {
  // B53-C: options were destructured in the signature, so a
  // throwing provider/pushTokens getter crashed raw instead
  // of the pinned synthetic-provider refusal below.
  let pushTokens, provider, allowProviderDispatch = false;
  try {
    if (!options || typeof options !== "object" ||
        Array.isArray(options)) throw new Error("options");
    pushTokens = options.pushTokens;
    provider = options.provider;
    const allow = options.allowProviderDispatch;
    allowProviderDispatch = allow === undefined ? false : allow;
  } catch { pushTokens = provider = null; }
  // B44-C: a non-synthetic (adapter-shaped) provider is accepted
  // ONLY when the caller explicitly allows provider dispatch --
  // sessions() does so solely for an exact-true b37_push_dispatch
  // wiring in lab/staging with a snapshotted provider. The
  // f26-only path keeps refusing real providers in code.
  // B45-A BA45-5: snapshot provider.send/synthetic and the
  // pushTokens methods once, bound. Per-dispatch re-reads
  // let swapping send after wiring retarget reminders; a
  // throwing getter takes the same pinned refusal.
  let providerSend = null, targetsFn = null, removeFn = null;
  let synthetic = false;
  try {
    // B62-C: array provider/pushTokens carrying send/targets
    // wired dispatch (notifications B60-C parity missed here);
    // plain-object wiring only, pinned refusal below.
    const plain = (v) => v && typeof v === "object" &&
      !Array.isArray(v);
    providerSend = plain(provider) ? provider.send : null;
    synthetic = plain(provider)
      ? provider.synthetic === true : false;
    targetsFn = plain(pushTokens) ? pushTokens.targets : null;
    removeFn = plain(pushTokens)
      ? pushTokens.removeTarget : null;
  } catch { providerSend = targetsFn = removeFn = null; }
  if (typeof targetsFn !== "function" ||
      typeof providerSend !== "function" ||
      (!synthetic && allowProviderDispatch !== true))
    throw new Error(
      "reminder dispatch requires the synthetic provider (real FCM/APNs absent)");
  // B52-C: intrinsic bind -- a provider/targets fn's own bind
  // must not substitute another fn or crash construction
  // (B51-C provider parity).
  providerSend = Function.prototype.bind.call(providerSend, provider);
  targetsFn = Function.prototype.bind.call(targetsFn, pushTokens);  removeFn = typeof removeFn === "function"
    ? Function.prototype.bind.call(removeFn, pushTokens) : null;
  // B2-B W5: per-job memory of devices already sent/expired in
  // this process. A partial failure (device 1 sent, device 2
  // throws) previously retried the whole fan-out, re-notifying
  // device 1 -- notificationDispatcher already retries
  // per-target; reminders did not. Bounded (oldest evicted);
  // a process crash between attempts can still duplicate
  // (at-least-once), which the dedupKey exists for.
  const doneByJob = new Map(); // jobId -> {done:Set, sent:number}
  return async (job) => {
    // B8-B AD5: the target list was trusted verbatim here (the
    // notificationDispatcher mirror was fixed in B7 AC3, this
    // path was not): one null entry threw a TypeError before
    // any send (verified, retry then re-hit it until attempts
    // exhausted), duplicates by device+provider double-sent,
    // and 100 targets fanned out unbounded. Keep only
    // well-formed targets, dedupe device+provider, cap 30
    // (devices <=10 x providers 3); malformed never fatal.
    // jobId/accountId bound like other dedup keys: both are
    // retained in doneByJob / provider payloads.
    // B46-A BA46-5: job fields were re-read for validation,
    // target lookup, done-set and dedupKey, so a getter could
    // validate one account and dispatch the reminder wake-up
    // to another. Snapshot exactly once; unreadable job is
    // the same suppressed shape as a malformed one.
    let jobId, jobAccountId;
    try {
      // B62-C: array job dispatched; shapeless is suppressed.
      if (!job || typeof job !== "object" || Array.isArray(job))
        return { sent: 0, suppressed: "no_targets" };
      jobId = job.jobId;
      jobAccountId = job.accountId;
    } catch { return { sent: 0, suppressed: "no_targets" }; }
    if (typeof jobId !== "string" ||
        jobId.length < 1 || jobId.length > 128 ||
        typeof jobAccountId !== "string" ||
        jobAccountId.length < 1 || jobAccountId.length > 128)
      return { sent: 0, suppressed: "no_targets" };
    const raw = await targetsFn(jobAccountId);
    if (!Array.isArray(raw) || raw.length === 0)
      return { sent: 0, suppressed: "no_targets" };
    const seenTargets = new Set();
    const unique = [];
    for (const target of raw) {
      // B45-A BA45-5: snapshot each target field once (the
      // notificationDispatcher mirror); a getter must not
      // validate one device and dispatch to another.
      let deviceId, targetProvider, tokenHash;
      try {
        // B62-C: array target entry was dispatched to.
        if (!target || typeof target !== "object" ||
            Array.isArray(target)) continue;
        deviceId = target.deviceId;
        targetProvider = target.provider;
        tokenHash = target.tokenHash;
      } catch { continue; }
      if (typeof deviceId !== "string" ||
          deviceId.length < 1 || deviceId.length > 128 ||
          !["fcm", "apns", "webpush"].includes(targetProvider))
        continue;
      const key = JSON.stringify([deviceId, targetProvider]);
      if (seenTargets.has(key)) continue;
      seenTargets.add(key);
      unique.push({ deviceId, provider: targetProvider, tokenHash });
      if (unique.length >= 30) break;
    }
    if (unique.length === 0)
      return { sent: 0, suppressed: "no_targets" };
    let state = doneByJob.get(jobId);
    if (!state) {
      if (doneByJob.size >= 1000)
        doneByJob.delete(doneByJob.keys().next().value);
      state = { done: new Set(), sent: 0 };
      doneByJob.set(jobId, state);
    }
    let sent = 0, expired = 0;
    for (const target of unique) {
      // B12-B AH3: done was keyed by deviceId alone, so a
      // device registered under two providers (fcm+apns)
      // only ever received the first provider's wake-up --
      // the second target was skipped in the same fan-out
      // and on every partial-failure retry, while the job
      // settled sent (verified sent:1 targets:2, one send).
      // AC3 dedupes targets by device+provider; the done
      // set must use the same key.
      const doneKey = JSON.stringify([target.deviceId, target.provider]);
      if (state.done.has(doneKey)) continue;
      const result = await providerSend({ deviceId: target.deviceId,
        provider: target.provider, kind: "reminder",
        dedupKey: jobId });
      // A result that is neither ok nor expired is a failed
      // send, not a delivery: throw before marking done so
      // the worker's bounded retry re-attempts this target.
      // B62-C: array/function result counted as sent/expired.
      const plainResult = result && typeof result === "object" &&
        !Array.isArray(result) ? result : null;
      if (plainResult?.expired !== true && plainResult?.ok !== true)
        throw new Error("invalid provider result");
      state.done.add(doneKey);
      if (plainResult.expired) {
        expired++;
        // B20-B AP4: same expired-token prune as
        // notificationDispatcher, hash-guarded; failure is
        // non-fatal (next dispatch re-tries the prune).
        if (removeFn && typeof target.tokenHash === "string")
          await removeFn(target.deviceId,
            target.provider, target.tokenHash).catch(() => {});
      }
      else { sent++; state.sent++; }
    }
    const totalSent = state.sent;
    // B19-B AO4: doneByJob was deleted on completion, so a
    // re-dispatch of the same job (worker settle failed / lease
    // reclaimed after a successful fan-out) re-notified every
    // device. Retain the done-set (bounded by the 1000-job
    // eviction above); a re-dispatch with nothing new to send
    // reports duplicate + alreadySent so the worker settles it
    // as sent, not suppressed. sent stays this-call count.
    // All targets expired is not a send: report suppressed so
    // the worker settles skipped, never a fake remindersSent.
    if (totalSent === 0 && expired > 0)
      return { sent: 0, expired, targets: unique.length,
        suppressed: "all_expired", synthetic };
    if (sent === 0 && expired === 0 && state.done.size > 0)
      return { sent: 0, expired: 0, targets: unique.length,
        duplicate: true, alreadySent: totalSent, synthetic };
    return { sent, expired, targets: unique.length, synthetic };
  };
}
