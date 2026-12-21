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
