// Single-process, bounded long polling for the local lab. No open DB
// transaction across an await. Reauthorize on each wake, including timeout.
import { check } from "../identity/errors.mjs";

export function watchers(timeout = 20000) {
  // REV-16 adversarial: NaN/Infinity/negative timeouts are
  // clamped by setTimeout to 1 ms (verified), turning the
  // long-poll into a busy wake/recheck loop against the
  // snapshot (database) — the workerTickMs NaN class. Only a
  // bounded integer timeout may arm the timer.
  check(Number.isInteger(timeout) && timeout >= 1 &&
    timeout <= 120_000, 400, "invalid_watch_timeout");
  const waiting = new Set();
  function wait(session, snapshot, response) {
    // B33-B BC2: a shapeless snapshot threw an opaque TypeError,
    // and a response without once/off threw inside the promise
    // executor AFTER the entry and timer were armed, leaking a
    // watcher slot until timeout (verified size 1). Validate
    // both shapes before arming anything.
    check(typeof snapshot === "function", 400, "invalid_watch_snapshot");
    const initial = snapshot();
    check(initial && typeof initial === "object",
      400, "invalid_watch_snapshot");
    if (initial.changed) return initial;
    check(response && typeof response.once === "function" &&
      typeof response.off === "function", 400, "invalid_watch_response");
    check(waiting.size < 40 &&
      Array.from(waiting).filter((w) => w.session === session).length < 4,
      429, "slow_down");
    return new Promise((resolve, reject) => {
      function finish(value, error) {
        if (!waiting.delete(entry)) return;
        clearTimeout(timer);
        // B34-B BD1: a throwing off() ran before resolve/reject,
        // stranding this wait forever and aborting notify()
        // before later watchers woke. Listener removal is
        // best-effort; settling is not.
        try { response.off("close", cancel); } catch { /* ignore */ }
        if (error) reject(error);
        else resolve(value);
      }
      function cancel() { finish(null); }
      function wake(expired = false) {
        try {
          const result = snapshot();
          check(result && typeof result === "object",
            400, "invalid_watch_snapshot");
          if (expired || result.changed) finish(result);
        } catch (error) { finish(null, error); }
      }
      const entry = { session, wake };
      const timer = setTimeout(() => wake(true), timeout);
      try {
        waiting.add(entry);
        response.once("close", cancel);
        if (response.destroyed) cancel();
      } catch (error) {
        waiting.delete(entry);
        clearTimeout(timer);
        reject(error);
      }
    });
  }
  return {
    wait,
    notify() { for (const entry of waiting) entry.wake(); },
    get size() { return waiting.size; },
  };
}
