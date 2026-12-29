// Single-flight worker scheduler. Fixed delay after completion, not a
// fixed-rate interval: slow DB/provider work cannot accumulate queued ticks.
// stop() cancels the next tick and drains the one already in progress.
export function startWorkerLoop(options) {
  // B54-C: options were destructured in the signature, so a
  // throwing run/schedule getter crashed raw instead of the
  // pinned configuration refusal; an evil timer whose unref
  // getter threw crashed construction, a throwing cancel
  // crashed stop() (leaving the drain unawaited), and a
  // schedule() failure after a tick died as an unhandled
  // rejection with the loop silently dead. Snapshot wiring
  // exactly once; timer/cancel failures never crash the loop,
  // and a post-tick scheduling failure stops the loop visibly
  // through onError (never a silent spin, never unhandled).
  let run, intervalMs, onError, schedule, cancel;
  try {
    if (!options || typeof options !== "object" ||
        Array.isArray(options)) throw new Error("shape");
    run = options.run;
    intervalMs = options.intervalMs;
    // B56-C: read each option exactly once -- the
    // undefined-check + value form read a flipping getter
    // twice, so an evil schedule/cancel/onError substituted
    // for the benign first read was validated and used.
    const onErrorOpt = options.onError,
      scheduleOpt = options.schedule, cancelOpt = options.cancel;
    onError = onErrorOpt === undefined ? () => {} : onErrorOpt;
    schedule = scheduleOpt === undefined ? setTimeout : scheduleOpt;
    cancel = cancelOpt === undefined ? clearTimeout : cancelOpt;
  } catch {
    throw new TypeError("Invalid worker loop configuration");
  }
  if (typeof run !== "function" || typeof onError !== "function" ||
      typeof schedule !== "function" || typeof cancel !== "function" ||
      !Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > 2_147_483_647)
    throw new TypeError("Invalid worker loop configuration");
  let stopped = false, timer = null, active = null;
  const report = async (error) => {
    try { await onError(error); } catch { /* best effort diagnostics */ }
  };
  const next = (initial = false) => {
    if (stopped) return;
    try {
      timer = schedule(tick, intervalMs);
    } catch (error) {
      timer = null;
      if (initial) throw error;
      stopped = true;
      void report(error);
      return;
    }
    try {
      const unref = timer?.unref;
      if (typeof unref === "function")
        Function.prototype.call.call(unref, timer);
    } catch { /* a hostile timer must not kill the loop */ }
  };
  function tick() {
    timer = null;
    if (stopped || active) return;
    active = Promise.resolve().then(run).catch(report).finally(() => {
      active = null;
      next();
    });
  }
  next(true);
  return {
    stop() {
      stopped = true;
      if (timer !== null) {
        try { cancel(timer); } catch { /* drain still proceeds */ }
        timer = null;
      }
      return active ?? Promise.resolve();
    },
  };
}
