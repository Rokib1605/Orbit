// B88-C adversarial audit: attachments/object-store/media-grants/
// notifications/push-tokens/push-vault + config/flags slice.
// Reproduce-first: every test below FAILS on the B84 base for a
// defect anchored in an existing contract/comment/sibling bound
// (no invented requirements, flags OFF, no mobile/push delivery).
// Suggested fixes are in the B88-C report; source is owned by
// other slices, so this file edits no source.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { notificationDispatcher } from "../notifications.mjs";
import {
  fcmDispatchAdapter, mockFcmAdapter, pushTokenVault,
} from "../push-vault.mjs";

const key = () => randomBytes(32);
const code = (expected) => (e) => e?.code === expected;

// Defect 1: in-memory vault token-move is provider-scoped, the
// durable registry move is not. Contract (ADDA_API_CONTRACT.md
// push-token retention): "One hash belongs to one device:
// re-registering the same token elsewhere moves it."
// push-tokens.mjs register() DELETEs the hash row wherever it
// was (any provider); push-vault.mjs register() only deletes
// same-provider rows, so one token stays resolvable for
// dispatch on two devices/accounts at once in the vault.
test("B88-C1 vault: re-registering a token on another device moves it across providers", () => {
  const vault = pushTokenVault({ enabled: true, mode: "lab", key: key() });
  const token = "token-abcdefghijklmnop";
  vault.register({ accountId: "a1", deviceId: "d1",
    provider: "fcm", token });
  vault.register({ accountId: "a2", deviceId: "d2",
    provider: "apns", token });
  assert.equal(vault.size(), 1);
  assert.throws(
    () => vault.resolveForDispatch({ deviceId: "d1", provider: "fcm" }),
    code("unavailable"));
  assert.equal(
    vault.resolveForDispatch({ deviceId: "d2", provider: "apns" }), token);
});

// Defect 2: the in-memory vault table is unbounded and every
// register() AES-GCM-opens every same-provider seal to find a
// token move (quadratic; measured 1500 registers ~14.5 s under
// load on base, 400 ~0.55 s idle). Every sibling in-memory
// table is bounded by an option (object-store maxBlobs,
// media-grants maxSessionsPerAccount, synthetic/mock maxLog).
// Suggested fix: maxRows option (default 10000, validated
// 1..100000 like maxBlobs, rate_limited beyond; re-register /
// token-move of an existing row still allowed at cap) plus a
// token-hash index so register never decrypts unrelated rows
// (durable registry already keys moves by token_hash).
test("B88-C2 vault: row cap bounds the in-memory table (maxRows)", () => {
  const vault = pushTokenVault({ enabled: true, mode: "lab",
    key: key(), maxRows: 2 });
  vault.register({ accountId: "a1", deviceId: "d1", provider: "fcm",
    token: "token-one-abcdefghijkl" });
  vault.register({ accountId: "a2", deviceId: "d2", provider: "fcm",
    token: "token-two-abcdefghijkl" });
  assert.throws(() => vault.register({ accountId: "a3", deviceId: "d3",
    provider: "fcm", token: "token-three-abcdefghij" }),
    code("rate_limited"));
  assert.equal(vault.size(), 2);
  // Existing-row re-register and a token move stay allowed at cap.
  vault.register({ accountId: "a1", deviceId: "d1", provider: "fcm",
    token: "token-one-rotated-abcdef" });
  vault.register({ accountId: "a3", deviceId: "d3", provider: "fcm",
    token: "token-two-abcdefghijkl" });
  assert.equal(vault.size(), 2);
});

// Defect 3: notification retries recheck mute/quiet but never
// recheck that the target is still registered. targets()
// excludes revoked devices and unregister/logout/revoke delete
// the row, yet a queued retry still calls the provider for
// that device minutes later (synthetic provider sends; the
// FCM adapter only fails closed later inside vault resolve,
// burning every retry). Suggested fix: runRetries re-fetches
// targets(accountId) and drops the job (counted dropped, no
// provider call) when device+provider is no longer registered
// for the account; a token rotation on the same
// device+provider still delivers.
test("B88-C3 notifications: retry after unregister/revoke does not send", async () => {
  let now = 1_000_000;
  let targets = [{ deviceId: "d1", provider: "fcm",
    tokenHash: "A".repeat(43) }];
  let sends = 0, fail = true;
  const dispatcher = notificationDispatcher({
    pushTokens: { targets: async () => targets,
      removeTarget: async () => {} },
    provider: { send: async () => {
      sends++;
      if (fail) throw new Error("transient");
      return { ok: true };
    } },
    clock: () => now,
  });
  await dispatcher.dispatch("acc", "evt-1", "message");
  assert.equal(dispatcher.pendingRetries(), 1);
  targets = []; // push_unregister / logout / device revoke
  fail = false;
  now += 61_000;
  const result = await dispatcher.runRetries();
  assert.equal(sends, 1, "retry must not call the provider");
  assert.deepEqual(result, { attempted: 0, dropped: 1, pending: 0 });
});

// Defect 4: a provider-specific adapter (fcmDispatchAdapter
// exposes provider:"fcm" and refuses any other provider with
// invalid_request) wired into the generic dispatcher turns
// every apns/webpush target into a transient failure: a retry
// is queued, retries burn attempts, and the dedup key stays
// burned for the hour, so redispatching the same event after
// an fcm target registers returns duplicate and the wake-up
// is lost. Suggested fix: dispatcher snapshots provider.provider
// (when a known enum) and filters targets to it before the
// dedup burn -- no matching target is the existing no-targets
// unburn path; sessions() provider snapshot must pass the
// provider field through too. Synthetic providers (no
// provider field) keep handling every target.
test("B88-C4 notifications: fcm-only provider does not burn dedup on apns-only targets", async () => {
  const vault = pushTokenVault({ enabled: true, mode: "lab", key: key() });
  vault.register({ accountId: "acc", deviceId: "d-fcm", provider: "fcm",
    token: "token-fcm-abcdefghijkl" });
  const provider = fcmDispatchAdapter({
    enabled: true, vault, projectId: "test-proj",
    getAccessToken: async () => "access-token-abcdefghij",
    fetchImpl: async () => ({ status: 200,
      json: async () => ({ name: "projects/test-proj/messages/1" }) }),
  });
  let targets = [{ deviceId: "d-apns", provider: "apns",
    tokenHash: "A".repeat(43) }];
  const dispatcher = notificationDispatcher({
    pushTokens: { targets: async () => targets,
      removeTarget: async () => {} },
    provider,
  });
  assert.deepEqual(await dispatcher.dispatch("acc", "evt-2", "message"),
    { sent: 0, expired: 0, targets: 0 });
  assert.equal(dispatcher.pendingRetries(), 0);
  targets = [{ deviceId: "d-fcm", provider: "fcm",
    tokenHash: "B".repeat(43) }];
  assert.deepEqual(await dispatcher.dispatch("acc", "evt-2", "message"),
    { sent: 1, expired: 0, targets: 1 });
});

// Defect 5: FCM error-details scan spreads the whole
// provider-supplied array before slicing to 16
// ([...details].slice(0, 16)), so a huge details array is
// copied/iterated in full on the error path. Sibling scans
// are bounded before iteration (dispatcher target scan,
// syntheticPushProvider expiredDevices slice). Suggested
// fix: index-loop at most 16 entries, never spread.
test("B88-C5 push-vault: FCM details scan is bounded before iteration", async () => {
  let consumed = 0;
  class Counting extends Array {
    [Symbol.iterator]() {
      const it = super[Symbol.iterator]();
      return { next() { consumed++; return it.next(); } };
    }
  }
  const details = new Counting(5000).fill({ errorCode: "OTHER" });
  details[0] = { errorCode: "UNREGISTERED" };
  const vault = pushTokenVault({ enabled: true, mode: "lab", key: key() });
  vault.register({ accountId: "acc", deviceId: "d1", provider: "fcm",
    token: "token-fcm-abcdefghijkl" });
  const provider = fcmDispatchAdapter({
    enabled: true, vault, projectId: "test-proj",
    getAccessToken: async () => "access-token-abcdefghij",
    fetchImpl: async () => ({ status: 404,
      json: async () => ({ error: { status: "NOT_FOUND", details } }) }),
  });
  assert.deepEqual(await provider.send({ deviceId: "d1", provider: "fcm",
    kind: "message", dedupKey: "evt-3" }), { expired: true });
  assert.ok(consumed <= 32,
    `details iterator consumed ${consumed} entries, cap is 16`);
});

// Defect 6: mockFcmAdapter spreads expiredDevices in full
// before the <=10000 length check; syntheticPushProvider
// (notifications.mjs) already slices to 10001 first.
// Suggested fix: length-check / slice before copying, same
// as the synthetic provider.
test("B88-C6 push-vault: mock expiredDevices bound applies before copying", () => {
  let consumed = 0;
  class Counting extends Array {
    [Symbol.iterator]() {
      const it = super[Symbol.iterator]();
      return { next() { consumed++; return it.next(); } };
    }
  }
  const expiredDevices = new Counting(20000).fill("d1");
  assert.throws(() => mockFcmAdapter({ expiredDevices }),
    code("invalid_request"));
  assert.ok(consumed <= 10001,
    `expiredDevices iterator consumed ${consumed} entries, cap is 10000`);
});
