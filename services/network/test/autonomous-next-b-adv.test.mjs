// AUTONOMOUS-B adversarial union seams (synthetic, flags off).
// Reproduce-first findings, each pinned below:
//  F1 flags staging prototype fail-open without synthetic ack
//  F2 IPv6 textual aliasing evaded per-source ceremony caps
//  F3 device-approval unbounded deadline held cap slots forever
//  F4 discovery-guard timer/clock faults crashed/hung/bypassed
//  F5 http throttle bucket map grew unbounded on rotating keys
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { calculateJwkThumbprint } from "jose";
import { featureFlags, PROTOTYPE_FEATURES } from "../flags.mjs";
import { normalizeIp, attributeSource, parseTrustedProxies }
  from "../source-attribution.mjs";
import { deviceApprovals } from "../device-approval.mjs";
import { discoveryGuard } from "../../identity/discovery-guard.mjs";
import { createNetworkServer, createBucketLimiter } from "../http.mjs";

test("F1 staging without synthetic ack: prototype opt-in stays off", () => {
  const flags = featureFlags(
    PROTOTYPE_FEATURES.map((f) => f + ":on").join(","), "staging", false);
  for (const f of PROTOTYPE_FEATURES) assert.equal(flags.enabled(f), false, f);
  assert.equal(flags.opEnabled("poll_create"), false);
  assert.equal(flags.opEnabled("send"), false);
  assert.equal(flags.enabled("oidc_ceremony"), false);
  const ack = featureFlags("b05:on,oidc_ceremony:on", "staging", true);
  assert.equal(ack.enabled("b05"), true);
  assert.equal(ack.enabled("oidc_ceremony"), true);
  assert.equal(featureFlags("b05:on", "production", true).enabled("b05"), false);
  assert.equal(featureFlags("", "lab", false).enabled("b05"), true);
});

test("F2 IPv6 forms canonicalise to one source bucket", () => {
  for (const form of ["2001:db8::1",
    "2001:0db8:0000:0000:0000:0000:0000:0001",
    "2001:DB8:0:0:0:0:0:1"])
    assert.equal(normalizeIp(form), "2001:db8::1", form);
  assert.equal(normalizeIp("::ffff:7f00:1"), "127.0.0.1");
  assert.equal(normalizeIp("0:0:0:0:0:ffff:127.0.0.1"), "127.0.0.1");
  assert.equal(normalizeIp("0:0:0:0:0:0:0:1"), "::1");
  assert.equal(normalizeIp("0:0:0:0:0:0:0:0"), "::");
  assert.equal(normalizeIp("2001:db8:0:1:1:1:1:1"), "2001:db8:0:1:1:1:1:1");
  const trusted = parseTrustedProxies("127.0.0.1,::1");
  // Trusted peer in long form now matches config and honours XFF.
  assert.equal(attributeSource(
    { remoteAddress: "0:0:0:0:0:0:0:1",
      headers: { "x-forwarded-for": "2001:0db8::1" } }, trusted).source,
    "2001:db8::1");
  // Aliased client forms land in the same bucket.
  const a = attributeSource({ remoteAddress: "127.0.0.1",
    headers: { "x-forwarded-for": "2001:db8::1" } }, trusted).source;
  const b = attributeSource({ remoteAddress: "127.0.0.1",
    headers: { "x-forwarded-for": "2001:0db8:0:0:0:0:0:1" } }, trusted).source;
  assert.equal(a, b);
});

const fakeDb = { transaction: async (cb) => cb({ query: async (sql) => ({
  rows: sql.includes("orbit_accounts") ? [{ id: "acct-1" }]
    : sql.includes("revoked_at IS NULL") ? [{ "?column?": 1 }]
    : sql.includes("to_regclass") ? [{ present: null }] : [],
}) }) };

test("F3 device-approval deadline bounded to the 300s window", async () => {
  const now = 1_800_000_000_000;
  // B80: B78-B binds key to its JWK thumbprint, so the fake
  // pair is a real P-256 key + its thumbprint (was null/"tp",
  // which now fails before the deadline is even judged).
  const pair = async () => {
    const { publicKey } = generateKeyPairSync("ec",
      { namedCurve: "prime256v1" });
    return [publicKey,
      await calculateJwkThumbprint(publicKey.export({ format: "jwk" }))];
  };
  for (const bad of [Infinity, now + 10 * 365 * 86400e3, now + 300_001,
    now + 300_000.5, NaN, now, now - 1, "soon"]) {
    const a = deviceApprovals(fakeDb, () => now, {});
    await assert.rejects(
      a.request({ issuer: "i", subject: "s" }, ...(await pair()), bad),
      (e) => e.code === "sign_in", String(bad));
  }
  const ok = deviceApprovals(fakeDb, () => now, {});
  const r = await ok.request({ issuer: "i", subject: "s" },
    ...(await pair()), now + 300_000);
  assert.equal(r.expiresAt.getTime(), now + 300_000);
  // Backward clock after request: pending is swept, cap freed.
  let t = now;
  const a2 = deviceApprovals(fakeDb, () => t, {});
  for (let i = 0; i < 5; i++)
    await a2.request({ issuer: "i", subject: "s" }, ...(await pair()),
      now + 60_000);
  await assert.rejects(
    a2.request({ issuer: "i", subject: "s" }, ...(await pair()),
      now + 60_000),
    (e) => e.code === "sign_in");
  t = now - 600_000; // clock stepped back: window exceeded, sweep frees
  const r2 = await a2.request({ issuer: "i", subject: "s" },
    ...(await pair()), t + 60_000);
  assert.ok(r2.id);
});

test("F4 discovery guard timer/clock faults fail closed, never crash", async () => {
  const cancelBoom = discoveryGuard({ discover: async () => ({ ok: 1 }),
    cancel: () => { throw new Error("cancel boom"); } });
  assert.deepEqual(await cancelBoom.discover(), { ok: 1 });

  let calls = 0;
  const schedBoom = discoveryGuard({
    discover: async () => { calls++; return { ok: 1 }; },
    schedule: () => { throw new Error("sched boom secret"); },
    failureThreshold: 1 });
  await assert.rejects(schedBoom.discover(),
    (e) => e.code === "discovery_unavailable" && !e.message.includes("secret"));
  assert.equal(calls, 0);
  assert.equal(schedBoom.snapshot().state, "open");

  let attempts = 0;
  const nanClock = discoveryGuard({
    discover: async () => { attempts++; throw new Error("down"); },
    failureThreshold: 1, now: () => NaN });
  await assert.rejects(nanClock.discover(),
    (e) => e.code === "discovery_unavailable" &&
      Number.isFinite(e.retryAfterMs) && e.retryAfterMs > 0);
  await assert.rejects(nanClock.discover(),
    (e) => e.code === "discovery_unavailable");
  assert.equal(attempts, 1); // breaker holds despite broken clock
  assert.ok(Number.isFinite(nanClock.snapshot().retryAfterMs));

  const throwClock = discoveryGuard({
    discover: async () => { throw new Error("down"); },
    failureThreshold: 1, now: () => { throw new Error("clock boom"); } });
  await assert.rejects(throwClock.discover(),
    (e) => e.code === "discovery_unavailable");
  assert.ok(Number.isFinite(throwClock.snapshot().retryAfterMs));
});

test("F5 bucket limiter caps distinct keys, existing keys keep allowance", () => {
  let t = 0;
  const lim = createBucketLimiter({ maxKeys: 3, windowMs: 60_000,
    now: () => t });
  assert.equal(lim.allowed("a", 2), true);
  assert.equal(lim.allowed("b", 2), true);
  assert.equal(lim.allowed("c", 2), true);
  assert.equal(lim.allowed("d", 2), false); // new key at capacity
  assert.equal(lim.allowed("a", 2), true); // existing key unaffected
  assert.equal(lim.allowed("a", 2), false); // per-key limit still applies
  assert.equal(lim.size(), 3);
  t = 61_000; // window expires: prune frees capacity for new keys
  assert.equal(lim.allowed("d", 2), true);
});

test("ceremony flag-off routes 404 even when wired; truthy is not on", async () => {
  const ceremony = { begin: async () => ({ url: "x", handle: "y" }) };
  for (const flags of [featureFlags("", "lab", false),
    { enabled: () => "yes" }, undefined]) {
    const app = createNetworkServer({ rotate: async () => ({}) },
      { flags, ceremony });
    const addr = await app.listen();
    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/v1/enrollment/begin`,
        { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ version: 1,
            data: { spki: "A".repeat(122) } }) });
      assert.equal(res.status, 404);
      await res.text();
    } finally { await app.close(); }
  }
});
