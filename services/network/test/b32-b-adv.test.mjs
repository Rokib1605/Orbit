// B32-B adversarial BB1-BB6. Synthetic/plaintext-labelled only.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID as uuid } from "node:crypto";
import { redactForLog, scrubString } from "../log-redaction.mjs";
import { discoveryGuard, DiscoveryUnavailable }
  from "../../identity/discovery-guard.mjs";
import { readiness } from "../config.mjs";
import { schemaVersion } from "../database.mjs";
import { rosterHash } from "../mls.mjs";
import { dispatchDecision } from "../scheduled.mjs";
import { pushTokens } from "../push-tokens.mjs";

test("BB1 log redaction covers passcode/session-id shaped keys", () => {
  // The key set had code/otp/password/session but not the
  // compound names a caller actually logs, so short values
  // leaked verbatim; only the suffix rules (token/secret)
  // caught compounds. error_code stays observable.
  const out = redactForLog({
    passcode: "123456", otpCode: "654321",
    verificationCode: "999999", userPassword: "hunter2",
    sessionId: "sess123", authHeader: "Basic abc",
    cookieValue: "c=1", error_code: "invalid_request",
  });
  for (const k of ["passcode", "otpCode", "verificationCode",
    "userPassword", "sessionId", "authHeader", "cookieValue"])
    assert.equal(out[k], "[redacted]", k);
  assert.equal(out.error_code, "invalid_request");
  const text = scrubString(
    "sessionId=sess123 authHeader=Basicabc cookieValue=c1 " +
    "?sessionId=sess123&x=1");
  assert.ok(!text.includes("sess123"), text);
  assert.ok(!text.includes("Basicabc"), text);
  assert.ok(!text.includes("cookieValue=c1"), text);
});

test("BB2 discovery guard treats a null config as failure", async () => {
  // A discover() resolving null/undefined (broken adapter)
  // counted as success: it closed/reset the breaker and handed
  // the null config to the caller instead of failing closed.
  for (const bad of [null, undefined, "config", 42, []]) {
    const guard = discoveryGuard({
      discover: async () => bad, failureThreshold: 1,
      cooldownMs: 60_000,
    });
    await assert.rejects(guard.discover(), DiscoveryUnavailable);
    assert.equal(guard.snapshot().state, "open");
    assert.equal(guard.snapshot().consecutiveFailures, 1);
  }
  const ok = discoveryGuard({ discover: async () => ({ ok: 1 }) });
  assert.deepEqual(await ok.discover(), { ok: 1 });
  assert.equal(ok.snapshot().state, "closed");
});

test("BB3 readiness never embeds an unvalidated migrations value", async () => {
  // rows[0].n rode verbatim into the readiness result (and its
  // HTTP body): a broken adapter could embed an arbitrary
  // blob/object where a count belongs.
  const stub = (rows) => ({
    transaction: async (fn) => fn({ query: async () => ({ rows }) }),
  });
  assert.deepEqual(
    await readiness(stub([{ n: "x".repeat(1000), first: 1, v: 1 }])),
    { ready: false, migrations: 0 });
  assert.deepEqual(
    await readiness(stub([{ n: { secret: "s" }, first: 1, v: 1 }])),
    { ready: false, migrations: 0 });
  assert.deepEqual(await readiness(stub([])),
    { ready: false, migrations: 0 });
  // Empty table: count 0, min/max null -- not ready, count kept.
  assert.deepEqual(
    await readiness(stub([{ n: 0, first: null, v: null }])),
    { ready: false, migrations: 0 });
  assert.deepEqual(
    await readiness(stub([{ n: schemaVersion, first: 1,
      v: schemaVersion }])),
    { ready: true, migrations: schemaVersion });
});

test("BB4 rosterHash refuses shapeless/coerced/ambiguous rosters", () => {
  // join(",") over any iterable: "ab" hashed as roster [a,b],
  // [123] coerced to ["123"], and ["a,b","c"] collided with
  // ["a","b,c"] -- distinct rosters, one hash, so divergence
  // detection silently passed. Real device ids are uuids.
  const a = uuid(), b = uuid();
  const expected = createHash("sha256")
    .update([a, b].sort().join(",")).digest("base64url");
  assert.equal(rosterHash([b, a]), expected); // encoding unchanged
  assert.equal(rosterHash([a, a, b]), expected); // roster is a set
  for (const bad of ["ab", [123], ["a,b", "c"], [], null,
    [a, "not-a-uuid"], Array(10001).fill(a)])
    assert.throws(() => rosterHash(bad), /invalid_request/);
});

test("BB5 dispatchDecision never sends on a shapeless revision", () => {
  // rev equality was the only check, so job.rev === room.rev
  // === undefined (or "x") decided send for a job that can
  // never match a real room revision.
  const job = { status: "pending", room: "r", rev: 3, sendAt: 0 };
  const room = { room: "r", closed: false, member: true, rev: 3 };
  assert.deepEqual(dispatchDecision(job, room, 1000),
    { action: "send" });
  for (const [j, r] of [
    [{ ...job, rev: undefined }, { ...room, rev: undefined }],
    [{ ...job, rev: "3" }, { ...room, rev: "3" }],
    [{ ...job, rev: 0 }, { ...room, rev: 0 }],
    [{ ...job, rev: 2 ** 53 }, { ...room, rev: 2 ** 53 }],
    [job, { ...room, rev: 4 }],
  ]) assert.deepEqual(dispatchDecision(j, r, 1000),
    { action: "fail", reason: "roster_changed" });
});

test("BB6 push targets are bounded, copied and account-checked", async () => {
  // targets() had no LIMIT and returned adapter rows verbatim,
  // so the full row set (plus any extra column) materialised
  // before either dispatcher's cap-30 filter ran; a shapeless
  // accountId went straight to the query.
  const hash = "A".repeat(43);
  const rows = Array.from({ length: 100 }, (_, i) => ({
    deviceId: "d" + i, provider: "fcm", tokenHash: hash,
    blob: "x".repeat(1000),
  }));
  rows.push({ deviceId: "bad", provider: "sms", tokenHash: hash });
  let queries = 0, sql = "";
  const pt = pushTokens({
    transaction: async (fn) => fn({ query: async (q) => {
      queries++; sql = q; return { rows };
    } }),
  }, async () => ({}));
  const out = await pt.targets(uuid());
  assert.equal(out.length, 30);
  assert.deepEqual(out[0],
    { deviceId: "d0", provider: "fcm", tokenHash: hash });
  assert.ok(!("blob" in out[0]));
  assert.match(sql, /LIMIT 30/);
  await assert.rejects(pt.targets({ evil: 1 }), /invalid_request/);
  await assert.rejects(pt.targets("x".repeat(129)),
    /invalid_request/);
  assert.equal(queries, 1); // refused before any query
});
