// Single-process, bounded long polling for the local lab. No open DB
// transaction across an await. Reauthorize on each wake, including timeout.
import { check } from "../identity/store.mjs";

export function watchers(timeout = 20000) {
  const waiting = new Set();
  function wait(session, snapshot, response) {
    const initial = snapshot();
    if (initial.changed) return initial;
    check(waiting.size < 40 &&
      Array.from(waiting).filter((w) => w.session === session).length < 4,
      429, "slow_down");
    return new Promise((resolve, reject) => {
      function finish(value, error) {
        if (!waiting.delete(entry)) return;
        clearTimeout(timer);
        response.off("close", cancel);
        if (error) reject(error);
        else resolve(value);
      }
      function cancel() { finish(null); }
      function wake(expired = false) {
        try {
          const result = snapshot();
          if (expired || result.changed) finish(result);
        } catch (error) { finish(null, error); }
      }
      const entry = { session, wake };
      const timer = setTimeout(() => wake(true), timeout);
      waiting.add(entry);
      response.once("close", cancel);
      if (response.destroyed) cancel();
    });
  }
  return {
    wait,
    notify() { for (const entry of waiting) entry.wake(); },
    get size() { return waiting.size; },
  };
}
