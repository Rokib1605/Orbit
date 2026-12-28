// P01 synthetic tests: discovery timeout + circuit breaker.
// Fake clock + fake fetch only; no network, no real tenant, no
// real waiting. Also pins code-not-burned semantics: discovery
// failure must happen BEFORE the single-use code exchange.
import assert from "node:assert/strict";
import test from "node:test";
import { discoveryGuard, DiscoveryUnavailable } from "../../identity/discovery-guard.mjs";

// Deterministic clock: advance(ms) fires due timers in order.
function fakeClock(start = 1_000_000) {
  let now = start;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => now,
    schedule: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; },
    cancel: (id) => timers.delete(id),
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = until;
    },
  };
}
const tick = () => new Promise((r) => setImmediate(r));
const unavailable = (e) => e instanceof DiscoveryUnavailable &&
  e.code === "discovery_unavailable";

function guardWith(clock, discover, extra = {}) {
  return discoveryGuard({
    discover, timeoutMs: 3_000, failureThreshold: 3,
    cooldownMs: 30_000, maxCooldownMs: 120_000,
    now: clock.now, schedule: clock.schedule, cancel: clock.cancel,
    ...extra,
  });
}

test("happy path returns discovery result; snapshot closed", async () => {
  const clock = fakeClock();
  const guard = guardWith(clock, async () => ({ issuer: "synthetic" }));
  assert.deepEqual(await guard.discover(), { issuer: "synthetic" });
  assert.deepEqual(guard.snapshot(),
    { state: "closed", consecutiveFailures: 0, retryAfterMs: 0 });
});

test("timeout: hung discovery fails closed at deadline, signal aborted", async () => {
  const clock = fakeClock();
  let signal;
  const guard = guardWith(clock, (sig) => {
    signal = sig;
    return new Promise(() => {}); // IdP hangs
  });
  const pending = guard.discover();
  const assertion = assert.rejects(pending, unavailable);
  clock.advance(2_999);
  await tick();
  assert.equal(signal.aborted, false);
  clock.advance(1);
  await assertion;
  assert.equal(signal.aborted, true);
  assert.equal(guard.snapshot().consecutiveFailures, 1);
});

test("late success after timeout is ignored (does not reset failures)", async () => {
  const clock = fakeClock();
  let resolveLate;
  let calls = 0;
  const guard = guardWith(clock, () => {
    calls += 1;
    if (calls === 1) return new Promise((r) => { resolveLate = r; });
    return Promise.reject(new Error("idp down https://issuer.invalid/?x=secret"));
  });
  const first = guard.discover();
  const a1 = assert.rejects(first, unavailable);
  clock.advance(3_000);
  await a1;
  resolveLate({ issuer: "late" });
  await tick();
  assert.equal(guard.snapshot().consecutiveFailures, 1);
  await assert.rejects(guard.discover(), unavailable);
  assert.equal(guard.snapshot().consecutiveFailures, 2);
});

test("upstream error is wrapped generic: no message/URL/cause leaks", async () => {
  const clock = fakeClock();
  const guard = guardWith(clock, async () => {
    throw new Error("GET https://issuer.invalid/.well-known client_secret=hunter2");
  });
  const err = await guard.discover().catch((e) => e);
  assert.ok(unavailable(err));
  assert.equal(err.message, "discovery_unavailable");
  assert.equal(err.cause, undefined);
  assert.ok(!JSON.stringify(err).includes("hunter2"));
});

test("breaker opens at threshold, fails fast without calling fetch", async () => {
  const clock = fakeClock();
  let calls = 0;
  const guard = guardWith(clock, async () => { calls += 1; throw new Error("down"); });
  for (let i = 0; i < 3; i++) await assert.rejects(guard.discover(), unavailable);
  assert.equal(calls, 3);
  assert.equal(guard.snapshot().state, "open");
  const err = await guard.discover().catch((e) => e);
  assert.ok(unavailable(err));
  assert.equal(err.retryAfterMs, 30_000);
  assert.equal(calls, 3); // fail-fast: no network attempt
  clock.advance(29_999);
  await assert.rejects(guard.discover(), unavailable);
  assert.equal(calls, 3);
});

test("half-open probe success closes breaker and resets", async () => {
  const clock = fakeClock();
  let down = true;
  const guard = guardWith(clock, async () => {
    if (down) throw new Error("down");
    return { issuer: "synthetic" };
  });
  for (let i = 0; i < 3; i++) await assert.rejects(guard.discover(), unavailable);
  clock.advance(30_000);
  down = false;
  assert.deepEqual(await guard.discover(), { issuer: "synthetic" });
  assert.deepEqual(guard.snapshot(),
    { state: "closed", consecutiveFailures: 0, retryAfterMs: 0 });
});

test("half-open probe failure re-opens with exponential cooldown, capped", async () => {
  const clock = fakeClock();
  const guard = guardWith(clock, async () => { throw new Error("down"); });
  for (let i = 0; i < 3; i++) await assert.rejects(guard.discover(), unavailable);
  for (const cooldown of [30_000, 60_000, 120_000, 120_000]) {
    assert.equal(guard.snapshot().retryAfterMs, cooldown);
    clock.advance(cooldown);
    await assert.rejects(guard.discover(), unavailable); // probe fails
    assert.equal(guard.snapshot().state, "open");
  }
});

test("success resets consecutive-failure count before threshold", async () => {
  const clock = fakeClock();
  let fail = true;
  const guard = guardWith(clock, async () => {
    if (fail) throw new Error("down");
    return {};
  });
  await assert.rejects(guard.discover(), unavailable);
  await assert.rejects(guard.discover(), unavailable);
  fail = false;
  await guard.discover();
  fail = true;
  await assert.rejects(guard.discover(), unavailable);
  await assert.rejects(guard.discover(), unavailable);
  assert.equal(guard.snapshot().state, "closed"); // 2 < threshold 3
});

test("single-flight: concurrent finishes share one discovery attempt", async () => {
  const clock = fakeClock();
  let calls = 0;
  let resolveFetch;
  const guard = guardWith(clock, () => {
    calls += 1;
    return new Promise((r) => { resolveFetch = r; });
  });
  const pending = [guard.discover(), guard.discover(), guard.discover()];
  await tick();
  assert.equal(calls, 1);
  resolveFetch({ issuer: "synthetic" });
  assert.deepEqual(await Promise.all(pending),
    [{ issuer: "synthetic" }, { issuer: "synthetic" }, { issuer: "synthetic" }]);
});

test("single-flight failure counts once toward the breaker", async () => {
  const clock = fakeClock();
  const guard = guardWith(clock, async () => { throw new Error("down"); });
  const results = await Promise.allSettled(
    [guard.discover(), guard.discover(), guard.discover()]);
  assert.ok(results.every((r) => r.status === "rejected" && unavailable(r.reason)));
  assert.equal(guard.snapshot().consecutiveFailures, 1);
});

test("code-not-burned: discovery failure precedes exchange; code still exchangeable after recovery", async () => {
  // Synthetic finish(): guarded discovery THEN single-use exchange,
  // mirroring provider.mjs G8 ordering. The local handle burn is
  // enrollment.mjs's separate concern (client re-begins); here we
  // pin that the IdP code itself is never consumed on failure.
  const clock = fakeClock();
  const idp = {
    down: true,
    codes: new Map([["synthetic-code-1", { used: false }]]),
    async fetchDiscovery(signal) {
      if (this.down) throw new Error("idp outage");
      return { issuer: "synthetic", signalAborted: signal.aborted };
    },
    async exchange(code) {
      const entry = this.codes.get(code);
      if (!entry || entry.used) throw new Error("invalid_grant");
      entry.used = true;
      return { sub: "synthetic-sub" };
    },
  };
  let exchanges = 0;
  const guard = guardWith(clock, (signal) => idp.fetchDiscovery(signal));
  const finish = async (code) => {
    await guard.discover(); // throws => exchange never attempted
    exchanges += 1;
    return idp.exchange(code);
  };
  await assert.rejects(finish("synthetic-code-1"), unavailable);
  assert.equal(exchanges, 0);
  assert.equal(idp.codes.get("synthetic-code-1").used, false);
  idp.down = false;
  assert.deepEqual(await finish("synthetic-code-1"), { sub: "synthetic-sub" });
  assert.equal(idp.codes.get("synthetic-code-1").used, true);
  // And single-use still holds afterwards.
  await assert.rejects(finish("synthetic-code-1"), /invalid_grant/);
});

test("no stale fallback: outage after a success still fails closed", async () => {
  const clock = fakeClock();
  let down = false;
  const guard = guardWith(clock, async () => {
    if (down) throw new Error("down");
    return { issuer: "synthetic", jwks: "fresh" };
  });
  await guard.discover();
  down = true;
  await assert.rejects(guard.discover(), unavailable); // not the cached config
});

test("invalid config throws at construction (fail startup, not ceremony)", () => {
  const clock = fakeClock();
  const base = { discover: async () => ({}), now: clock.now,
    schedule: clock.schedule, cancel: clock.cancel };
  for (const bad of [
    {}, { discover: "nope" },
    { ...base, timeoutMs: 0 }, { ...base, timeoutMs: 1.5 },
    { ...base, failureThreshold: 0 }, { ...base, cooldownMs: -1 },
    { ...base, cooldownMs: 60_000, maxCooldownMs: 30_000 },
  ])
    assert.throws(() => discoveryGuard(bad), /discovery_guard_config_invalid/);
});
