// Single-flight worker scheduler. Fixed delay after completion, not a
// fixed-rate interval: slow DB/provider work cannot accumulate queued ticks.
// stop() cancels the next tick and drains the one already in progress.
export function startWorkerLoop({run, intervalMs, onError = () => {},
  schedule = setTimeout, cancel = clearTimeout}) {
  if (typeof run !== "function" || typeof onError !== "function" ||
      typeof schedule !== "function" || typeof cancel !== "function" ||
      !Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > 2_147_483_647)
    throw new TypeError("Invalid worker loop configuration");
  let stopped = false, timer = null, active = null;
  const next = () => {
    if (stopped) return;
    timer = schedule(tick, intervalMs);
    timer?.unref?.();
  };
  function tick() {
    timer = null;
    if (stopped || active) return;
    active = Promise.resolve().then(run).catch(async error => {
      // Logging must not create an unhandled rejection or stop the loop.
      try { await onError(error); } catch { /* best effort diagnostics */ }
    }).finally(() => {
      active = null;
      next();
    });
  }
  next();
  return {
    stop() {
      stopped = true;
      if (timer !== null) { cancel(timer); timer = null; }
      return active ?? Promise.resolve();
    },
  };
}
