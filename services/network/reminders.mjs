// Pure synthetic reminder planning. A durable claim/dedup worker and OS
// dispatch remain pending; the job ID alone does not prove exactly once.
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
      if (!eligible(a) || attendees.filter(x=>x.accountId===a.accountId).length!==1) continue;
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
