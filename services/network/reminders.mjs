// A08 meetup reminder planning (pure logic; dispatch is platform work).
// Job IDs include recipient + plan revision + offset so a rescheduled
// or cancelled plan can never produce a second valid reminder.

export function planReminders(plan, attendees, now = Date.now()) {
  // plan: {id, revision, startsAt (UTC ms), cancelled, confirmed}
  // attendees: [{accountId, going, muted}]
  if (plan.cancelled || !plan.confirmed) return [];
  const jobs = [];
  for (const offsetMinutes of [30, 10]) {
    const at = plan.startsAt - offsetMinutes * 60_000;
    if (at <= now) continue; // never schedule in the past
    for (const a of attendees) {
      if (!a.going || a.muted) continue;
      jobs.push({
        jobId: `meetup:${plan.id}:r${plan.revision}:${a.accountId}:${offsetMinutes}`,
        planId: plan.id,
        revision: plan.revision,
        accountId: a.accountId,
        offsetMinutes,
        at,
      });
    }
  }
  return jobs.sort((x, y) => x.at - y.at || x.jobId.localeCompare(y.jobId));
}

/// A job is valid only if plan state still matches at dispatch time.
export function reminderStillValid(job, plan, attendee) {
  return (
    !plan.cancelled &&
    plan.confirmed &&
    plan.revision === job.revision &&
    attendee?.going === true &&
    attendee?.muted !== true
  );
}

/// Dhaka-local display for a UTC instant.
export function dhakaLabel(utcMs) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(utcMs));
}
