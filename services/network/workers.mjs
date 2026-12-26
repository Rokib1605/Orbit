// CP03 server worker lifecycle. One bounded runOnce() tick drives
// scheduled-message dispatch and reminder claims. Credentials are
// supplied per job by callback and never persisted. Retry limits,
// expired-claim recovery and changed-membership failures are
// enforced here and in the underlying atomic dispatch.
import {MAX_SCHEDULED_ATTEMPTS} from "./scheduled.mjs";
export {MAX_SCHEDULED_ATTEMPTS};

export function workers({ database, scheduled, reminders, sweeps = [], cleanup = null, clock = Date.now }) {
  async function sweepExhausted() {
    return database.transaction(async (db) => {
      const { rows } = await db.query(
        `UPDATE orbit_scheduled SET status='failed',failure='retry_exhausted',
           claim_id=NULL,claimed_at=NULL
         WHERE status='pending' AND attempts >= $1 RETURNING id`,
        [MAX_SCHEDULED_ATTEMPTS],
      );
      return rows.length;
    });
  }

  // credentialsFor(job) -> access token for the job's own account/device
  // (internal adapter). validateReminder(job) -> bool (plan/attendee
  // still valid). notify(job) -> sends the reminder notification.
  async function runOnce({ credentialsFor, validateReminder, notify } = {}) {
    if (notify && typeof validateReminder!=="function")
      throw new Error("Reminder dispatch requires current plan and attendee validation");
    const exhausted = await sweepExhausted();
    let swept = 0;
    for (const sweep of sweeps) swept += sweep() ?? 0;
    // Scheduled dispatch always runs; credentialsFor is an optional
    // adapter, not a prerequisite (REV-02 server wiring).
    const scheduledResults =
      await scheduled.dispatchDue(credentialsFor ?? null, clock());
    let remindersSent = 0;
    let remindersSkipped = 0;
    if (notify) {
      const claimed = await reminders.claimDue(clock());
      for (const job of claimed) {
        try {
          const valid = await validateReminder(job);
          if (valid!==true) {
            if (await reminders.markSkipped(job)) remindersSkipped++;
            continue;
          }
          await notify(job);
          if (await reminders.markSent(job)) remindersSent++;
        } catch {
          // Leave claimed; lease expiry makes it reclaimable after crash.
        }
      }
    }
    const cleaned = cleanup ? await cleanup.runOnce() : null;
    return { exhausted, swept, scheduled: scheduledResults, remindersSent, remindersSkipped, cleaned };
  }

  // MB05 worker health: queue depths only, no content.
  async function health() {
    return database.transaction(async (db) => {
      const one = async (sql) =>
        Number((await db.query(sql)).rows[0].n);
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
