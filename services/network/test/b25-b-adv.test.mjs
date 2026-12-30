// B25-B adversarial AU1-AU6. Synthetic/plaintext-labelled only.
import test from "node:test";
import assert from "node:assert/strict";
import { presence } from "../presence.mjs";
import { workers } from "../workers.mjs";
import { dhakaLabel, deferForQuietHours } from "../reminders.mjs";
import { notificationDispatcher } from "../notifications.mjs";
import { notificationQueue } from "../transfer.mjs";
import { rpc } from "../rpc.mjs";

test("AU1 pure presence bounds total typing entries, not just rooms x per-room", () => {
  // AF5 capped rooms (10000) and per-room typists (1000)
  // separately, so the product retained up to 10M live entries.
  const p = presence();
  const T = 1_700_000_000_000;
  for (let r = 0; r < 20; r++)
    for (let a = 0; a < 600; a++)
      p.setTyping("room" + r, "acct" + a, T);
  let total = 0;
  for (let r = 0; r < 20; r++) total += p.typingIn("room" + r, T).length;
  assert.ok(total <= 10000, "retained " + total + " typing entries");
  assert.equal(p.typingIn("room0", T).length, 600);
});

test("AU2 workers bounds notificationRetries stage result like other stages", async () => {
  // AF6/AQ6 bounded reminders/scheduled results, but the
  // notificationRetries result was embedded verbatim: a broken
  // adapter's huge/non-object result rode in every tick result.
  const database = { transaction: async (work) =>
    work({ query: async () => ({ rows: [] }) }) };
  const base = { database,
    scheduled: { dispatchDue: async () => [] }, reminders: {} };
  const huge = workers({ ...base,
    notificationRetries: async () => ({ attempted: 1, dropped: 0,
      pending: 2, blob: "x".repeat(100000) }) });
  const result = await huge.runOnce({});
  assert.deepEqual(result.notificationRetries,
    { attempted: 1, dropped: 0, pending: 2 });
  const broken = workers({ ...base,
    notificationRetries: async () => Array(5000).fill({}) });
  await assert.rejects(broken.runOnce({}),
    (e) => e.workerFailed?.includes("notificationRetries"));
});

test("AU3 dhakaLabel/deferForQuietHours fail closed on invalid instants", () => {
  // AS4 fixed the availability quiet helpers; the reminders
  // label helper still threw an opaque RangeError on a
  // NaN/out-of-range clock, and defer returned NaN verbatim.
  assert.equal(dhakaLabel(NaN), null);
  assert.equal(dhakaLabel(Infinity), null);
  assert.equal(dhakaLabel("2026-12-25"), null);
  assert.match(dhakaLabel(Date.UTC(2026, 11, 25, 11, 0)), /5:00/);
  assert.equal(deferForQuietHours(NaN, Date.UTC(2026, 11, 26), 1380, 420), null);
  const at = Date.UTC(2026, 11, 25, 18, 30); // 00:30 Dhaka, quiet
  assert.equal(deferForQuietHours(at, NaN, 1380, 420), at);
});

test("AU4 dispatcher drops oversize target tokenHash instead of retaining/passing it", async () => {
  // Target filter validated deviceId/provider but not
  // tokenHash: a 100k hash was retained in retry jobs and
  // handed to removeTarget on expiry. Real hashes are 43-char
  // base64url (push-tokens.removeTarget's own shape).
  const removed = [];
  const mk = (tokenHash) => notificationDispatcher({
    pushTokens: {
      targets: async () => [{ deviceId: "dev1", provider: "fcm", tokenHash }],
      removeTarget: async (...args) => { removed.push(args); },
    },
    provider: { send: async () => ({ expired: true }) },
    clock: () => 1_700_000_000_000,
  });
  await mk("h".repeat(100000)).dispatch("acct", "k1", "message");
  assert.deepEqual(removed, []);
  const valid = "a".repeat(43);
  await mk(valid).dispatch("acct", "k2", "message");
  assert.deepEqual(removed, [["dev1", "fcm", valid]]);
});

test("AU5 notificationQueue dedup is per kind, not key alone", () => {
  // The dispatcher dedups per account+kind (B-F7); the queue
  // deduped on key alone, so a message wake-up silently
  // swallowed a call wake-up carrying the same dedup key.
  const q = notificationQueue();
  assert.deepEqual(q.enqueue("acct", "evt1", "message"),
    { queued: true, duplicate: false });
  assert.deepEqual(q.enqueue("acct", "evt1", "call"),
    { queued: true, duplicate: false });
  assert.deepEqual(q.enqueue("acct", "evt1", "call"),
    { queued: false, duplicate: true });
  assert.deepEqual(q.drain("acct"), [
    { dedupKey: "evt1", kind: "message" },
    { dedupKey: "evt1", kind: "call" },
  ]);
});

test("AU6 rpc rate buckets refuse oversize resolved identity instead of retaining it", async () => {
  // AT5 bounded http limiter keys, but rpc's own bucket map
  // keyed on accountId:deviceId verbatim: a broken scope
  // adapter's 100k ids were retained per bucket. Real ids are
  // uuids; a malformed identity fails closed, never retained.
  const mk = (principal) => rpc({
    relationships: { profile: async () => ({ ok: true }) },
    delivery: {},
    scope: async () => principal,
  }, { opEnabled: () => true });
  const huge = mk({ accountId: "a".repeat(100000), deviceId: "d1" });
  const refused = await huge("tok",
    { version: 1, op: "friends", data: {} });
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error.code, "rate_limited");
  const normal = mk({ accountId: "acct1", deviceId: "d1" });
  const ok = await normal("tok",
    { version: 1, op: "friends", data: {} });
  assert.equal(ok.status, 200);
});
