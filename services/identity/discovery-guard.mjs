// P01 discovery timeout + circuit breaker (synthetic hardening;
// wired in provider.mjs around discovery fetch, no real tenant).
//
// Problem (P01-ENROLLMENT-TRANSPORT.md): provider.mjs re-runs OIDC
// discovery before every finish() code exchange (G8/G10) with no
// explicit timeout and no breaker. A hung/slow IdP hangs ceremony
// finishes; a down IdP turns every finish into a full discovery
// attempt (amplification into IdP throttling, slow failure).
//
// Wrapper contract -- wrap the existing discover() and call
// guard.discover() where refreshConfig() calls discover() today:
//   const guard = discoveryGuard({ discover, timeoutMs: 3000,
//     failureThreshold: 3, cooldownMs: 30_000 });
//   const config = await guard.discover(); // throws generic
//
// Fail-closed, always:
// - Timeout, upstream error, or open breaker => throws
//   DiscoveryUnavailable (code "discovery_unavailable"). No stale
//   or cached configuration is ever returned as a fallback: a
//   stale JWKS/endpoint set is exactly what G8 rediscovery exists
//   to avoid, so an outage must refuse ceremonies, not degrade
//   verification.
// - The thrown error carries no upstream message/URL/cause (those
//   can embed issuer URLs and client details and end up in logs);
//   only a retryAfterMs hint for metrics/backoff.
//
// Code-not-burned semantics (must stay true at wiring time): the
// guard sits BEFORE the single-use authorization-code exchange,
// exactly where rediscovery sits today. If discover() throws, the
// caller must not attempt the exchange, so the code is NOT
// consumed at the IdP and remains exchangeable once discovery
// recovers. What IS burned is the local pending ceremony
// (enrollment.mjs burns the handle on every finish attempt), so
// the client-visible recovery is still "re-begin the ceremony"
// and get a fresh code -- the unburned code is a correctness
// property (no half-exchanged state, no identity minted), not a
// client retry path. Never retry finish() with the same handle,
// and never move the exchange ahead of discovery to "save" it.
//
// Breaker: `failureThreshold` consecutive failures open it for
// `cooldownMs`; while open, calls fail fast without touching the
// network. After cooldown a single half-open probe is allowed
// (concurrent callers share it, see below); success closes and
// resets, failure re-opens with exponential cooldown
// (x2 per consecutive opening, capped at maxCooldownMs).
// Single-flight: concurrent discover() calls share one in-flight
// attempt, matching provider.mjs refreshConfig() today, so a
// burst of finishes costs one discovery GET and counts one
// failure, not N. A late success after a timeout is ignored: it
// neither closes the breaker nor resets the failure count, since
// the attempt already failed its deadline.
//
// Clock/timers are injectable for synthetic tests (fake clock);
// production defaults are Date.now/setTimeout. discover receives
// an AbortSignal that fires on timeout so a fetch-based
// implementation can abandon the socket; ignoring the signal is
// safe (the late result is discarded) but wastes the connection.

export class DiscoveryUnavailable extends Error {
  constructor(retryAfterMs) {
    super("discovery_unavailable");
    this.name = "DiscoveryUnavailable";
    this.code = "discovery_unavailable";
    this.retryAfterMs = retryAfterMs;
  }
}

function positiveInt(value, name, max) {
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw new TypeError(`discovery_guard_config_invalid:${name}`);
  return value;
}

export function discoveryGuard(options = {}) {
  // B47-C: snapshot options once; unreadable/non-object config
  // is the pinned config error, never a raw getter/TypeError.
  if (!options || typeof options !== "object" || Array.isArray(options))
    throw new TypeError("discovery_guard_config_invalid:options");
  let snap;
  try {
    snap = {
      discover: options.discover, timeoutMs: options.timeoutMs,
      failureThreshold: options.failureThreshold,
      cooldownMs: options.cooldownMs,
      maxCooldownMs: options.maxCooldownMs, now: options.now,
      schedule: options.schedule, cancel: options.cancel,
    };
  } catch {
    throw new TypeError("discovery_guard_config_invalid:options");
  }
  const {
    discover,
    timeoutMs = 3_000,
    failureThreshold = 3,
    cooldownMs = 30_000,
    maxCooldownMs = 300_000,
    now = Date.now,
    schedule = (fn, ms) => setTimeout(fn, ms),
    cancel = (handle) => clearTimeout(handle),
  } = snap;
  if (typeof discover !== "function" || typeof now !== "function" ||
      typeof schedule !== "function" || typeof cancel !== "function")
    throw new TypeError("discovery_guard_config_invalid:discover");
  positiveInt(timeoutMs, "timeoutMs", 60_000);
  positiveInt(failureThreshold, "failureThreshold", 100);
  positiveInt(cooldownMs, "cooldownMs", 3_600_000);
  positiveInt(maxCooldownMs, "maxCooldownMs", 3_600_000);
  if (maxCooldownMs < cooldownMs)
    throw new TypeError("discovery_guard_config_invalid:maxCooldownMs");

  let state = "closed"; // closed | open | half_open
  let consecutiveFailures = 0;
  let openings = 0; // consecutive openings, for backoff
  let openUntil = 0;
  let inFlight = null;

  const currentCooldown = () =>
    Math.min(maxCooldownMs, cooldownMs * 2 ** Math.max(0, openings - 1));

  function onSuccess() {
    state = "closed";
    consecutiveFailures = 0;
    openings = 0;
    openUntil = 0;
  }
  // AUTONOMOUS-B adversarial: a throwing cancel() crashed the
  // process (unhandled rejection, attempt never settled), a
  // throwing schedule() leaked its raw error and never counted
  // toward the breaker, and a NaN/throwing clock made openUntil
  // NaN so every call probed anyway (breaker bypass, retryAfter
  // NaN). Timer/clock faults are ordinary discovery failures:
  // fail closed with the generic error, never crash or hang.
  const safeNow = () => {
    try { const t = now(); return Number.isFinite(t) ? t : null; }
    catch { return null; }
  };
  const retryAfter = () => {
    if (state !== "open") return 0;
    const t = safeNow();
    if (t === null || !Number.isFinite(openUntil))
      return currentCooldown();
    return Math.min(maxCooldownMs, Math.max(0, openUntil - t));
  };
  function onFailure() {
    consecutiveFailures += 1;
    if (state === "half_open" || consecutiveFailures >= failureThreshold) {
      state = "open";
      openings += 1;
      const t = safeNow();
      openUntil = t === null ? Infinity : t + currentCooldown();
    }
  }

  function attempt() {
    const controller = new AbortController();
    let settled = false;
    return new Promise((resolve, reject) => {
      let timer;
      try {
        timer = schedule(() => {
          if (settled) return;
          settled = true;
          try { controller.abort(); } catch { /* ignore */ }
          onFailure();
          reject(new DiscoveryUnavailable(retryAfter()));
        }, timeoutMs);
      } catch {
        settled = true;
        onFailure();
        reject(new DiscoveryUnavailable(retryAfter()));
        return;
      }
      const stopTimer = () => { try { cancel(timer); } catch { /* ignore */ } };
      // Promise.resolve().then: a synchronously-throwing discover
      // is an ordinary failure, not a crash of the caller.
      Promise.resolve()
        .then(() => discover(controller.signal))
        .then(
          (config) => {
            if (settled) return; // late success after timeout: ignore
            settled = true;
            stopTimer();
            // B32-B BB2: a null/undefined/non-object config from
            // a broken discover adapter counted as success --
            // it closed/reset the breaker and handed the caller
            // a null configuration. No config is a failure.
            if (!config || typeof config !== "object" ||
                Array.isArray(config)) {
              onFailure();
              reject(new DiscoveryUnavailable(retryAfter()));
              return;
            }
            onSuccess();
            resolve(config);
          },
          () => {
            if (settled) return; // late failure after timeout: ignore
            settled = true;
            stopTimer();
            onFailure();
            reject(new DiscoveryUnavailable(retryAfter()));
          },
        );
    });
  }

  async function discoverGuarded() {
    if (inFlight) return inFlight;
    if (state === "open") {
      const t = safeNow();
      // B7-B AC4: a failure recorded while the clock was
      // broken set openUntil=Infinity, and a failure recorded
      // while the clock was stepped forward set it years out;
      // either way the breaker stayed open forever after the
      // clock recovered (verified: still refusing at +10y,
      // discover never re-probed). A remaining cooldown
      // longer than the maximum possible cooldown is a broken
      // clock, not a cooldown: restart one bounded cooldown
      // from the first sane clock read, then half-open.
      if (t !== null && openUntil - t > maxCooldownMs)
        openUntil = t + currentCooldown();
      if (t === null || t < openUntil)
        throw new DiscoveryUnavailable(retryAfter());
      state = "half_open"; // cooldown elapsed: one probe (shared)
    }
    const pending = attempt();
    inFlight = pending;
    const clear = () => { if (inFlight === pending) inFlight = null; };
    pending.then(clear, clear);
    return pending;
  }

  // Metrics/test snapshot: counts and state only, never config,
  // issuer, or error detail (no per-user labels, per checklist).
  const snapshot = () => ({
    state,
    consecutiveFailures,
    retryAfterMs: retryAfter(),
  });

  return { discover: discoverGuarded, snapshot };
}
