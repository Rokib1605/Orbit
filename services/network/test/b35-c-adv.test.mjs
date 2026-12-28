// B35-C adversarial BE1-BE6. Synthetic/plaintext-labelled only.
import test from "node:test";
import assert from "node:assert/strict";
import { dispatchDecision } from "../scheduled.mjs";
import { redactForLog, scrubString } from "../log-redaction.mjs";
import { workers } from "../workers.mjs";
import { syntheticPushProvider } from "../notifications.mjs";
import { parseTrustedProxies } from "../source-attribution.mjs";
import { createCall, transition, expireIfRinging, expireIfStale }
  from "../calls.mjs";

test("BE1 dispatchDecision never sends on a shapeless room match", () => {
  // BB5 pinned the revision shape, but room equality was raw:
  // job.room === roomState.room === undefined (or ""/123/a huge
  // string on both sides) decided send for a job bound to no
  // real room. scheduleJob/rescheduleJob require a 1-128 room id.
  const job = { status: "pending", room: "r", rev: 3, sendAt: 0 };
  const room = { room: "r", closed: false, member: true, rev: 3 };
  assert.deepEqual(dispatchDecision(job, room, 1000),
    { action: "send" });
  for (const bad of [undefined, null, "", 123, "x".repeat(129)]) {
    assert.equal(dispatchDecision(
      { ...job, room: bad }, { ...room, room: bad }, 1000).action,
      "fail", String(bad));
  }
});

test("BE2 log redaction covers *code/*key compound credential keys", () => {
  // BB1 added specific compounds + *token/*secret suffixes, but
  // recoveryCode/inviteCode/signingKey/masterKey leaked short
  // values verbatim as object keys, and *key names leaked in
  // free text too. error_code stays observable (safe shape).
  const out = redactForLog({
    recoveryCode: "123456", inviteCode: "xyz789",
    signingKey: "abc123", masterKey: "zz99zz",
    error_code: "sign_in", count: 3,
  });
  assert.equal(out.recoveryCode, "[redacted]");
  assert.equal(out.inviteCode, "[redacted]");
  assert.equal(out.signingKey, "[redacted]");
  assert.equal(out.masterKey, "[redacted]");
  assert.equal(out.error_code, "sign_in");
  assert.equal(out.count, 3);
  const text = scrubString(
    "signingKey: abc123 masterKey=zz99zz encryption_key: qq11qq");
  assert.ok(!text.includes("abc123"), text);
  assert.ok(!text.includes("zz99zz"), text);
  assert.ok(!text.includes("qq11qq"), text);
});

test("BE3 workers health refuses shapeless adapter counts", async () => {
  // readiness (BB3) validates its count row, but health()
  // Number()-coerced whatever the adapter returned: "12" read
  // as 12, null as 0, a toString object as 1e20, and an empty
  // row set crashed with a TypeError. Counts are safe integers
  // or the health read fails visibly.
  const mk = (rowsList) => {
    let i = 0;
    return workers({
      database: { transaction: async (fn) => fn({
        query: async () => ({ rows: rowsList[i++ % rowsList.length] }),
      }) },
      scheduled: {}, reminders: {},
    });
  };
  assert.deepEqual(await mk([[{ n: 1 }], [{ n: 2 }], [{ n: 3 }]]).health(),
    { scheduledPending: 1, scheduledFailed: 2, remindersPending: 3 });
  for (const bad of [[{ n: "12" }], [{ n: null }], [{ n: -1 }],
    [{ n: 1.5 }], [{ n: 2 ** 53 }], [], [null], "x", undefined]) {
    await assert.rejects(mk([bad]).health(),
      /worker health count invalid/, JSON.stringify(bad));
  }
});

test("BE4 synthetic push log is a copy, not the live bounded log", async () => {
  // The provider handed out its internal log array by
  // reference: a caller could push unbounded entries past
  // maxLog (defeating the bound) and mutate retained entries.
  // AT4/AU4 copy rule: hand out copies of the list and entries.
  const p = syntheticPushProvider({ maxLog: 2 });
  const msg = (id) => ({ deviceId: id, provider: "fcm",
    kind: "message", dedupKey: "k-" + id });
  await p.send(msg("d1"));
  await p.send(msg("d2"));
  const snapshot = p.log;
  snapshot.push({ deviceId: "x".repeat(100000) });
  snapshot[0].deviceId = "mutated";
  await p.send(msg("d3"));
  assert.equal(p.log.length, 2);
  assert.deepEqual(p.log.map((e) => e.deviceId), ["d2", "d3"]);
});

test("BE5 trusted-proxy config is bounded before it is retained", () => {
  // parseTrustedProxies retained an unbounded entry list: a
  // 20k-entry array/string/Set was normalised whole and kept
  // as the trust set (the edge is one known host; 64 exact
  // addresses is generous headroom). Startup config fails
  // closed like any other invalid entry.
  assert.deepEqual([...parseTrustedProxies("127.0.0.1,::1")],
    ["127.0.0.1", "::1"]);
  const many = Array.from({ length: 65 },
    (_, i) => `10.0.0.${i + 1}`);
  assert.equal(parseTrustedProxies(many.slice(0, 64)).size, 64);
  assert.throws(() => parseTrustedProxies(many),
    /trusted_proxies_config_invalid/);
  assert.throws(() => parseTrustedProxies(new Set(many)),
    /trusted_proxies_config_invalid/);
  assert.throws(() => parseTrustedProxies(many.join(",")),
    /trusted_proxies_config_invalid/);
  assert.throws(() => parseTrustedProxies(" ".repeat(9000) + "127.0.0.1"),
    /trusted_proxies_config_invalid/);
});

test("BE6 call expiry/transition fail closed on shapeless stamps", () => {
  // AV3 ends an unknown state, but a known state with NaN/
  // shapeless createdAt/stateSince/ringDeadline matched no
  // deadline comparison and never expired (both parties busy
  // forever), and a forward transition happily moved it on.
  // A Symbol next-state also crashed the invalid-transition
  // message instead of refusing cleanly (AS3 class).
  const T = 1_700_000_000_000;
  const base = createCall({ id: "c1", caller: "a", callee: "b",
    now: T, ringMs: 45000 });
  const connected = { ...base, state: "connected" };
  assert.equal(expireIfStale(connected, T + 1000).state, "connected");
  for (const bad of [
    { ...connected, createdAt: NaN, stateSince: NaN, ringDeadline: NaN },
    { ...connected, createdAt: "x", stateSince: undefined },
    { ...base, ringDeadline: NaN },
    { ...base, createdAt: 1.5, stateSince: 1.5 },
  ]) {
    assert.equal(expireIfRinging(bad, T + 1000).state, "ended");
    assert.equal(expireIfStale(bad, T + 1000).state, "ended");
    const ended = expireIfStale(bad, T + 1000);
    assert.ok(Number.isSafeInteger(ended.endedAt));
  }
  assert.throws(() => transition(
    { ...connected, createdAt: NaN, stateSince: NaN },
    "reconnecting", { now: T + 1000 }), /invalid_time/);
  // Ending must always be possible, even on a broken record.
  assert.equal(transition(
    { ...connected, createdAt: NaN, stateSince: NaN },
    "ended", { now: T + 1000 }).state, "ended");
  assert.throws(() => transition(base, Symbol("x"), { now: T }),
    /invalid_transition/);
  assert.equal(transition(base, "ringing", { now: T }).state, "ringing");
});
