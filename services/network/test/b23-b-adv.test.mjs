// B23-B adversarial AS1-AS6. Synthetic/plaintext-labelled only.
import test from "node:test";
import assert from "node:assert/strict";
import { audit } from "../audit.mjs";
import { turnCredentials, verifyTurnCredential } from "../turn.mjs";
import { createCall, transition } from "../calls.mjs";
import { dhakaMinutes, inQuietHours, quietWindowEndsAt }
  from "../availability.mjs";
import { parseFlags, featureFlags } from "../flags.mjs";
import { stripForwardedHeaders } from "../source-attribution.mjs";

test("AS1 audit refuses unknown events and non-string ids before any query", async () => {
  const calls = [];
  const db = { query: async (sql, params) => {
    calls.push(params);
    return { rows: [{ present: "orbit_security_audit" }] };
  } };
  // Unknown event would hit the migration-030 CHECK and abort the
  // caller's whole transaction with an opaque DB error; an object
  // id String()-coerces to "[object Object]" and collides hashes.
  await assert.rejects(() => audit(db, "made_up_event", "acct-1", null),
    /invalid_audit/);
  await assert.rejects(() => audit(db, "logout_all", { id: 1 }, null),
    /invalid_audit/);
  await assert.rejects(() => audit(db, "logout_all", "acct-1", 123),
    /invalid_audit/);
  assert.equal(calls.length, 0);
  await audit(db, "logout_all", "acct-1", null);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][1], "logout_all");
  assert.equal(calls[1][2].length, 43);
  assert.equal(calls[1][3], null);
});

test("AS2 TURN mint refuses a clock whose credential cannot verify", () => {
  const secret = "s".repeat(40);
  const base = { urls: ["turn:example.org:3478"], secret, accountId: "a1" };
  // MAX_SAFE_INTEGER minted username "9007199255340:..." (13-digit
  // expiry, outside verify's 12-digit grammar) and Invalid Date.
  assert.throws(() => turnCredentials({ ...base, now: Number.MAX_SAFE_INTEGER }));
  const now = Date.UTC(2026, 0, 1);
  const minted = turnCredentials({ ...base, now });
  const { username, credential } = minted.iceServers[0];
  assert.ok(Number.isFinite(+minted.expiresAt));
  assert.equal(verifyTurnCredential({ secret, username, credential, now }), true);
});

test("AS3 pure call machine bounds ids/reason and survives a bogus state", () => {
  assert.throws(() => createCall({ id: "x".repeat(129), caller: "a",
    callee: "b", now: 1000 }), /invalid_call/);
  assert.throws(() => createCall({ id: "1", caller: "a".repeat(129),
    callee: "b", now: 1000 }), /invalid_call/);
  const call = createCall({ id: "1", caller: "a", callee: "b", now: 1000 });
  assert.throws(() => transition(call, "ended",
    { now: 2000, reason: "r".repeat(65) }), /invalid_call/);
  // Corrupted/prototype state names crashed with a TypeError and
  // blocked even hangup; they are an invalid transition instead.
  for (const state of ["__proto__", "constructor", "bogus"])
    assert.throws(() => transition(
      { ...call, state }, "ended", { now: 2000 }), /invalid_transition/);
  assert.equal(transition(call, "ended",
    { now: 2000, reason: "declined" }).endReason, "declined");
});

test("AS4 quiet-hours helpers fail closed on invalid clock/minutes", () => {
  const noonDhaka = Date.UTC(2026, 0, 1, 6, 0); // 12:00 Asia/Dhaka
  assert.equal(dhakaMinutes(noonDhaka), 720);
  assert.equal(dhakaMinutes(NaN), null);
  assert.equal(dhakaMinutes(Number.MAX_SAFE_INTEGER), null);
  assert.equal(inQuietHours(NaN, 0, 60), false);
  assert.equal(inQuietHours(noonDhaka, -100, 100000), false);
  assert.equal(inQuietHours(noonDhaka, 0.5, 60), false);
  assert.equal(quietWindowEndsAt(noonDhaka, 0, 100000), null);
  assert.equal(inQuietHours(noonDhaka, 23 * 60, 7 * 60), false);
  assert.ok(quietWindowEndsAt(Date.UTC(2026, 0, 1, 18, 0), 23 * 60, 7 * 60)
    > Date.UTC(2026, 0, 1, 18, 0));
});

test("AS5 flag parser refuses duplicate/contradictory tokens", () => {
  // Last-wins silently resolved "privacy:on,privacy:off" and let a
  // later token re-enable what an earlier one disabled.
  assert.throws(() => parseFlags("privacy:on,privacy:off"), /ADDA_FLAGS/);
  assert.throws(() => parseFlags("b05:on,b05:on"), /ADDA_FLAGS/);
  assert.throws(() => featureFlags("b05:off,b05:on", "lab"), /ADDA_FLAGS/);
  assert.equal(featureFlags("b05:off", "lab").enabled("b05"), false);
  assert.equal(featureFlags("b05:on", "lab").enabled("b05"), true);
});

test("AS6 stripForwardedHeaders cannot be prototype-shaped by a header name", () => {
  const headers = JSON.parse(
    '{"__proto__":{"polluted":1},"x-forwarded-for":"203.0.113.9","host":"h"}');
  const out = stripForwardedHeaders(headers);
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  assert.equal(out.polluted, undefined);
  assert.equal({}.polluted, undefined);
  assert.equal(out.host, "h");
  assert.equal(out["x-forwarded-for"], undefined);
  // The __proto__ entry survives as ordinary data, not a prototype.
  assert.deepEqual(out["__proto__"], { polluted: 1 });
});
