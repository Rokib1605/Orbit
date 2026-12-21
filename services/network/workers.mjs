// CP03 server worker lifecycle. One bounded runOnce() tick drives
// scheduled-message dispatch and reminder claims. Credentials are
// supplied per job by callback and never persisted. Retry limits,
// expired-claim recovery and changed-membership failures are
// enforced here and in the underlying atomic dispatch.
export const MAX_SCHEDULED_ATTEMPTS = 5;

export function workers({ database, scheduled, reminders, sweeps = [], clock = Date.now }) {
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
    const exhausted = await sweepExhausted();
    const swept = sweeps.reduce((sum, fn) => sum + (fn?.() ?? 0), 0);
    const scheduledResults = credentialsFor
      ? await scheduled.dispatchDue(credentialsFor, clock())
      : [];
    let remindersSent = 0;
    let remindersSkipped = 0;
    if (notify) {
      const claimed = await reminders.claimDue(clock());
      for (const job of claimed) {
        const valid = validateReminder ? await validateReminder(job) : true;
        if (!valid) {
          if (await reminders.markSkipped(job)) remindersSkipped++;
          continue;
        }
        try {
          await notify(job);
          if (await reminders.markSent(job)) remindersSent++;
        } catch {
          // Leave claimed; lease expiry makes it reclaimable after crash.
        }
      }
    }
    return { exhausted, swept, scheduled: scheduledResults, remindersSent, remindersSkipped };
  }

  return { runOnce, sweepExhausted };
}
