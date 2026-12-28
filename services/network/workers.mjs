// CP03 server worker lifecycle. One bounded runOnce() tick drives
// scheduled-message dispatch and reminder claims. Credentials are
// supplied per job by callback and never persisted. Retry limits,
// expired-claim recovery and changed-membership failures are
// enforced here and in the underlying atomic dispatch.
import {MAX_SCHEDULED_ATTEMPTS} from "./scheduled.mjs";
export {MAX_SCHEDULED_ATTEMPTS};

export function workers({ database, scheduled, reminders, sweeps = [], cleanup = null, clock = Date.now,
  // B1-A: default reminder dispatch wired by sessions() ONLY when
  // the f26_reminders flag is on (synthetic provider). Null (the
  // default) keeps the old behaviour: runOnce({}) claims no
  // reminders. Explicit runOnce({validateReminder, notify}) still
  // overrides, for tests/adapters. notificationRetries, when set,
  // is ticked as its own isolated stage.
  reminderDispatch = null, notificationRetries = null }) {
  // B10-B AF6: sweeps was trusted verbatim -- a non-array
  // crashed runOnce on .entries() and an unbounded list ran
  // unbounded stages per tick. Config shape, fail at wiring.
  if (!Array.isArray(sweeps) || sweeps.length > 100 ||
      sweeps.some((s) => typeof s !== "function"))
    throw new Error("workers sweeps must be an array of <=100 functions");
  async function sweepExhausted() {
    return database.transaction(async (db) => {
      const { rows } = await db.query(
        // B3-B: settle like every other terminal path --
        // envelope dropped, settled_at stamped, deferral
        // cleared (this sweep previously left the envelope
        // retained on a failed job indefinitely).
        `UPDATE orbit_scheduled SET status='failed',failure='retry_exhausted',
           envelope=NULL,settled_at=clock_timestamp(),
           claim_id=NULL,claimed_at=NULL,next_attempt_at=NULL
         WHERE status='pending' AND attempts >= $1 RETURNING id`,
        [MAX_SCHEDULED_ATTEMPTS],
      );
      // B36-C BF4: rows was trusted by .length alone, so a
      // shapeless adapter result ("abc") counted as settled
      // jobs; BE3's health rule applies here too.
      if (!Array.isArray(rows))
        throw new Error("scheduled exhausted count invalid");
      return rows.length;
    });
  }

  // credentialsFor(job) -> access token for the job's own account/device
  // (internal adapter). validateReminder(job) -> bool (plan/attendee
  // still valid). notify(job) -> sends the reminder notification.
  async function runOnce(options = {}) {
    // B10-B AF6: runOnce(null) crashed on destructuring before
    // any stage ran (verified); a non-object options is no
    // options, like the default.
    const { credentialsFor, validateReminder: validateArg,
      notify: notifyArg } =
      options && typeof options === "object" ? options : {};
    let validateReminder = validateArg, notify = notifyArg;
    validateReminder ??= reminderDispatch?.validateReminder;
    notify ??= reminderDispatch?.notify;
    if (notify && typeof validateReminder!=="function")
      throw new Error("Reminder dispatch requires current plan and attendee validation");
    // AUTONOMOUS-NEXT2-A adversarial: stages were sequential
    // with no isolation, so one throwing sweep (or scheduled
    // dispatch) starved reminders and cleanup on every tick --
    // the server timer catches, retries, and hits the same
    // throw forever. An async sweep also corrupted the count
    // (swept became "0[object Promise]3"). Isolate each stage
    // like cleanup sections: run everything, then rethrow the
    // first failure with workerResult/workerFailed attached so
    // the tick still fails visibly.
    const failed = [];
    const stage = async (name, work, fallback) => {
      try { return await work(); }
      catch (error) { failed.push([name, error]); return fallback; }
    };
    const exhausted = await stage("exhausted", sweepExhausted, 0);
    let swept = 0;
    for (const [i, sweep] of sweeps.entries()) {
      const n = await stage("sweep" + i, async () => {
        const value = await sweep();
        if (value === null || value === undefined) return 0;
        // B36-C BF4: a count is a safe integer (AU2/AW4
        // rule); fractional/huge sweep counts rode verbatim
        // into the tick result.
        if (!Number.isSafeInteger(value) || value < 0)
          throw new Error("sweep returned an invalid count");
        return value;
      }, 0);
      swept += n;
    }
    // Scheduled dispatch always runs; credentialsFor is an optional
    // adapter, not a prerequisite (REV-02 server wiring).
    const scheduledResults = await stage("scheduled", async () => {
      const results = await scheduled.dispatchDue(
        credentialsFor ?? null, clock());
      // B21-B AQ6: AF6 capped the claimed-reminder list but
      // this stage trusted dispatchDue's return verbatim, so
      // a 5,000-entry (or non-array) adapter result was
      // embedded whole in the tick result. dispatchDue's own
      // contract is at most 50 future + 50 doomed + 50 due
      // results; enforce the shape/cap inside the isolated
      // stage like reminders, so a broken adapter fails
      // visibly without starving the other stages.
      if (!Array.isArray(results))
        throw new Error("scheduled.dispatchDue must return an array");
      return results.slice(0, 150);
    }, []);
    let remindersSent = 0;
    let remindersSkipped = 0;
    let remindersDeferred = 0;
    let remindersRetried = 0;
    if (notify) {
      // B10-B AF6: the claimed list was trusted verbatim -- a
      // null return crashed the tick with a TypeError after
      // scheduled work ran, and a 5,000-job list fanned out
      // 5,000 sequential validate/notify calls in one tick
      // (verified). claimDue's own contract is LIMIT 100;
      // enforce the shape/cap here, inside the isolated stage
      // so a broken adapter fails visibly without starving
      // the other stages.
      const claimed = await stage("reminders", async () => {
        const jobs = await reminders.claimDue(clock());
        if (!Array.isArray(jobs))
          throw new Error("reminders.claimDue must return an array");
        return jobs.slice(0, 100);
      }, []);
      for (const job of claimed) {
        try {
          const valid = await validateReminder(job);
          // B1-A: {deferUntil} = F09 quiet ends inside the window;
          // release to pending until then (not a retry attempt).
          if (valid && typeof valid === "object" &&
              Number.isSafeInteger(valid.deferUntil) &&
              valid.deferUntil > clock() &&
              // B10-B AF6: a deferUntil beyond the widest (20m)
              // dispatch window can never be honoured --
              // reminders.defer refuses it, and the job then sat
              // claimed until lease reclaim, looping every tick.
              // Fall through to the fenced skip below instead.
              valid.deferUntil <= clock() + 20 * 60000) {
            if (await reminders.defer(job, valid.deferUntil)) {
              remindersDeferred++;
              continue;
            }
            // Defer refused (fence lost / window): settle via
            // the fenced markSkipped, never leave it claimed.
            if (await reminders.markSkipped(job)) remindersSkipped++;
            continue;
          }
          // B2-B: a deferUntil in the past would claim/defer
          // loop every tick until stale-skip; fall through to
          // the valid!==true skip below instead.
          if (valid!==true) {
            if (await reminders.markSkipped(job)) remindersSkipped++;
            continue;
          }
          const result = await notify(job);
          // Suppressed/no-target is not a send; settle skipped so
          // health counts never claim a notification that did not go.
          // B2-B W5: an explicit {sent:0} (e.g. all targets
          // expired) is not a send. A notify returning
          // undefined keeps the legacy counts-as-sent contract.
          // B19-B AO4: duplicate+alreadySent is a completed
          // fan-out re-dispatched after a settle failure, not
          // a suppression: settle it sent, never skipped.
          if (result?.suppressed ||
              (result && typeof result === "object" &&
               result.sent === 0 &&
               !(result.duplicate === true &&
                 result.alreadySent > 0))) {
            if (await reminders.markSkipped(job)) remindersSkipped++;
          } else if (await reminders.markSent(job)) remindersSent++;
        } catch {
          // B1-A bounded retries: count the attempt and back off,
          // settling skipped at the cap/window end. Fence loss
          // (another worker settled it) counts nothing. Jobs from
          // a reminders stub without recordFailure keep the old
          // leave-claimed lease behaviour.
          // B28-B AX2: clock() was evaluated as an argument
          // outside the .catch guard, so a clock that started
          // throwing here propagated out of runOnce and starved
          // the notificationRetries/cleanup stages, defeating
          // stage isolation. A throwing clock leaves the job
          // claimed for lease reclaim, like a missing
          // recordFailure.
          let outcome = false;
          try {
            outcome = typeof reminders.recordFailure === "function"
              ? await reminders.recordFailure(job, clock(),
                  reminderDispatch?.maxAttempts ?? 5).catch(() => false)
              : false;
          } catch { outcome = false; }
          if (outcome === "retry") remindersRetried++;
          else if (outcome === "exhausted") remindersSkipped++;
        }
      }
    }
    const notificationRetryResult = notificationRetries
      ? await stage("notificationRetries", async () => {
          const value = await notificationRetries();
          // B25-B AU2: AF6/AQ6 bounded the reminders/scheduled
          // stage results, but this one was embedded verbatim,
          // so a broken adapter's huge/non-object result rode
          // in every tick result. runRetries' own contract is
          // {attempted, dropped, pending} counts; copy only
          // those, fail the stage visibly on anything else.
          if (!value || typeof value !== "object" ||
              Array.isArray(value) ||
              !["attempted", "dropped", "pending"].every((k) =>
                Number.isSafeInteger(value[k]) && value[k] >= 0))
            throw new Error(
              "notificationRetries must return attempt counts");
          const { attempted, dropped, pending } = value;
          return { attempted, dropped, pending };
        }, null) : null;
    // B8-A composition fix: AC1 cleanup refusal on a JS clock
    // ahead of the database clock is a protective deferral
    // (retention delayed, nothing deleted), not a stage
    // failure. Failing the whole tick after scheduled/reminder
    // work already ran made every tick throw until the clock
    // corrected (and broke synthetic-clock ticks advancing
    // >5 min). Report it visibly in cleaned.skipped and let
    // the tick succeed; direct cleanup.runOnce() still throws,
    // and every other cleanup error still fails the tick.
    const cleaned = cleanup
      ? await stage("cleanup", async () => {
          let value;
          try { value = await cleanup.runOnce(); }
          catch (error) {
            if (error?.message ===
                "invalid clock: ahead of database clock")
              value = { skipped: ["cleanup:clock-ahead-of-database"],
                reason: error.message };
            else throw error;
          }
          // B27-B AW4: AU2/AQ6/AF6 bounded the other stage
          // results, but the cleanup result was embedded
          // verbatim, so a broken adapter's huge/non-object
          // result rode in every tick result. Copy only
          // cleanup's own count keys (safe integers), its
          // skipped names, the clock-ahead reason and the
          // mlsRetention scalar/count shape; anything malformed
          // fails the stage visibly like AU2.
          if (!value || typeof value !== "object" ||
              Array.isArray(value))
            throw new Error("cleanup must return a counts object");
          const countKeys = ["refresh", "sessionsExpired",
            "sessions", "invites", "keyPackages", "welcomes",
            "grants", "claimAudit", "pushTokens", "audit",
            "scheduledSettled", "attachments", "eventsCompacted",
            "pollsMinimized", "pollVotes", "meetupsMinimized",
            "meetupRsvps", "refreshUsed", "reminderJobs",
            "rekeyDone", "attachmentRows", "closedRoomPrefs"];
          const out = {};
          for (const k of countKeys) {
            if (value[k] === undefined) continue;
            if (!Number.isSafeInteger(value[k]) || value[k] < 0)
              throw new Error("cleanup must return a counts object");
            out[k] = value[k];
          }
          if (value.skipped !== undefined) {
            if (!Array.isArray(value.skipped) ||
                value.skipped.length > 64 ||
                value.skipped.some((s) => typeof s !== "string" ||
                  s.length < 1 || s.length > 64))
              throw new Error("cleanup must return a counts object");
            out.skipped = [...value.skipped];
          }
          if (typeof value.reason === "string" &&
              value.reason.length <= 128)
            out.reason = value.reason;
          if (value.mlsRetention !== undefined) {
            const m = value.mlsRetention;
            if (m === null) out.mlsRetention = null;
            else {
              if (!m || typeof m !== "object" || Array.isArray(m) ||
                  typeof m.enabled !== "boolean" ||
                  typeof m.dryRun !== "boolean" ||
                  !(m.retentionDays === null ||
                    (Number.isSafeInteger(m.retentionDays) &&
                      m.retentionDays >= 0)) ||
                  !(m.cutoff === null ||
                    (typeof m.cutoff === "string" &&
                      m.cutoff.length <= 64)) ||
                  !Number.isSafeInteger(m.candidateGroups) ||
                  m.candidateGroups < 0 ||
                  !Number.isSafeInteger(m.excludedPendingRekeyGroups) ||
                  m.excludedPendingRekeyGroups < 0 ||
                  !m.counts || typeof m.counts !== "object" ||
                  Array.isArray(m.counts))
                throw new Error("cleanup must return a counts object");
              const counts = {};
              for (const k of ["groups", "members", "commits",
                "welcomes", "rekeyQueue", "keyPackages",
                "claimAudit"]) {
                if (!Number.isSafeInteger(m.counts[k]) ||
                    m.counts[k] < 0)
                  throw new Error(
                    "cleanup must return a counts object");
                counts[k] = m.counts[k];
              }
              out.mlsRetention = { enabled: m.enabled,
                dryRun: m.dryRun, retentionDays: m.retentionDays,
                cutoff: m.cutoff,
                candidateGroups: m.candidateGroups,
                excludedPendingRekeyGroups:
                  m.excludedPendingRekeyGroups, counts };
            }
          }
          return out;
        }, null) : null;
    const result = { exhausted, swept, scheduled: scheduledResults,
      remindersSent, remindersSkipped, remindersDeferred,
      remindersRetried, notificationRetries: notificationRetryResult,
      cleaned };
    if (failed.length) {
      let error = failed[0][1];
      if (!(error instanceof Error) || !Object.isExtensible(error))
        error = new Error("worker stage failed: " + failed[0][0],
          error instanceof Error ? { cause: error } : undefined);
      error.workerResult = result;
      error.workerFailed = failed.map(([name]) => name);
      throw error;
    }
    return result;
  }

  // MB05 worker health: queue depths only, no content.
  async function health() {
    return database.transaction(async (db) => {
      // B35-C BE3: BB3 validated readiness' count row, but
      // health() Number()-coerced the adapter result ("12" ->
      // 12, null -> 0, a toString object -> 1e20) and crashed
      // TypeError on an empty row set. A count is a safe
      // integer >= 0 or the health read fails visibly.
      const one = async (sql) => {
        const rows = (await db.query(sql))?.rows;
        const n = Array.isArray(rows) && rows.length === 1 &&
          rows[0] && typeof rows[0] === "object" ? rows[0].n : undefined;
        if (!Number.isSafeInteger(n) || n < 0)
          throw new Error("worker health count invalid");
        return n;
      };
      return {
        scheduledPending: await one(
          "SELECT count(*)::int AS n FROM orbit_scheduled WHERE status='pending'"),
        scheduledFailed: await one(
          "SELECT count(*)::int AS n FROM orbit_scheduled WHERE status='failed'"),
        remindersPending: await one(
          "SELECT count(*)::int AS n FROM orbit_reminder_jobs WHERE status IN ('pending','claimed')"),
      };
    });
  }
  return { runOnce, sweepExhausted, health };
}
