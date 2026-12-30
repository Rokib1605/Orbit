// B87-B notifications/FCM provider-independent slice.
// Injected providers + fake fetch + fake DB only: no FCM
// credentials, no network, no delivery claim. Flags stay OFF
// (nothing here wires sessions/server); 0/56 promoted.
// Gaps reproduced against the B84 base:
//  1. provider results had only ok/expired/transient -- a
//     permanent failure (bad payload, sender-auth, IAM) was
//     retried to maxAttempts like a network blip, and a
//     provider Retry-After hint was ignored (fixed backoff
//     could retry inside a quota window).
//  2. FCM taxonomy: SENDER_ID_MISMATCH / THIRD_PARTY_AUTH_ERROR /
//     PERMISSION_DENIED / payload INVALID_ARGUMENT all collapsed
//     to transient `unavailable`; payload had no collapse key
//     and one 60 s TTL for every kind (background-sync wake-ups
//     queued offline replaced nothing and expired alike).
//  3. dedupKey was any <=128-char string, so free text (sender
//     name / message snippet) could ride in the provider data
//     payload -- content-free was by caller discipline only.
//  4. distinct message events each woke the device; no opt-in
//     background-sync coalescing window.
//  5. durable vault had no key rotation (in-memory rewrap only)
//     and no previous-key resolve window, so rotating the
//     injected KMS key orphaned every sealed token; targets()
//     served tokens past the 90-day cleanup horizon if cleanup
//     had not run.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { notificationDispatcher, syntheticPushProvider,
  PUSH_WAKEUP_POLICY } from "../notifications.mjs";
import { pushTokens } from "../push-tokens.mjs";
import { pushTokenVault, fcmDispatchAdapter, mockFcmAdapter }
  from "../push-vault.mjs";

const rejects = (fn, code) =>
  assert.rejects(fn, (e) => e.code === code);
const HASH = createHash("sha256").update("t").digest("base64url");

function dispatcher({ provider, targets, clock, ...rest }) {
  const removed = [];
  const d = notificationDispatcher({
    database: null,
    pushTokens: {
      targets: async () => targets ??
        [{ deviceId: "d1", provider: "fcm", tokenHash: HASH }],
      removeTarget: async (...a) => { removed.push(a); },
    },
    provider, clock: clock ?? (() => 1_000_000), ...rest });
  return { d, removed };
}

// ---- 1. retry classification: permanent vs transient ----

test("permanent result: no retry, no prune, counted; redispatch after fix sends", async () => {
  let mode = "permanent", sends = 0;
  const { d, removed } = dispatcher({ provider: { async send() {
    sends++;
    return mode === "permanent" ? { permanent: true } : { ok: true };
  } } });
  assert.deepEqual(await d.dispatch("acc", "evt-1", "message"),
    { sent: 0, expired: 0, targets: 1, permanent: 1 });
  assert.equal(d.pendingRetries(), 0);
  assert.equal(removed.length, 0); // permanent != invalid token
  mode = "ok"; // operator fixed config: same event may redispatch
  assert.equal((await d.dispatch("acc", "evt-1", "message")).sent, 1);
  assert.equal(sends, 2);
});

test("ambiguous permanent combos are transient, never prune/drop", async () => {
  for (const result of [{ ok: true, permanent: true },
      { expired: true, permanent: true }]) {
    const { d, removed } = dispatcher({
      provider: { async send() { return result; } } });
    const r = await d.dispatch("acc", "evt-1", "message");
    assert.equal(r.sent, 0);
    assert.equal(d.pendingRetries(), 1);
    assert.equal(removed.length, 0);
  }
});

test("permanent on retry drops the job", async () => {
  let calls = 0;
  let now = 1_000_000;
  const { d } = dispatcher({ clock: () => now,
    provider: { async send() {
      calls++;
      if (calls === 1) throw new Error("blip");
      return { permanent: true };
    } } });
  await d.dispatch("acc", "evt-1", "message");
  assert.equal(d.pendingRetries(), 1);
  now += 61_000;
  assert.deepEqual(await d.runRetries(),
    { attempted: 1, dropped: 1, pending: 0 });
});

test("retryAfterMs hint (thrown or result) delays retry; capped, invalid ignored", async () => {
  let now = 1_000_000, calls = 0;
  const hinted = Object.assign(new Error("quota"),
    { code: "rate_limited", retryAfterMs: 300_000 });
  const { d } = dispatcher({ clock: () => now,
    provider: { async send() {
      calls++;
      if (calls === 1) throw hinted;
      return { ok: true };
    } } });
  await d.dispatch("acc", "evt-1", "message");
  now += 61_000; // default backoff elapsed, provider hint has not
  assert.deepEqual(await d.runRetries(),
    { attempted: 0, dropped: 0, pending: 1 });
  now += 240_000;
  assert.deepEqual(await d.runRetries(),
    { attempted: 1, dropped: 0, pending: 0 });

  // Result-carried hint + absurd hint clamped to the 1 h ceiling.
  let now2 = 1_000_000;
  const second = dispatcher({ clock: () => now2,
    provider: { async send() {
      return { ok: false, retryAfterMs: 999_999_999 };
    } } });
  await second.d.dispatch("acc", "evt-1", "message");
  now2 += 3600_000;
  assert.equal((await second.d.runRetries()).attempted, 1);

  // Non-finite / negative / string hints fall back to backoff.
  for (const retryAfterMs of [NaN, -5, "300000", Infinity]) {
    let now3 = 1_000_000;
    const third = dispatcher({ clock: () => now3,
      provider: { async send() {
        throw Object.assign(new Error("x"), { retryAfterMs }); } } });
    await third.d.dispatch("acc", "evt-1", "message");
    now3 += 61_000;
    assert.equal((await third.d.runRetries()).attempted, 1,
      String(retryAfterMs));
  }
});

// ---- 3. content-free dedupKey ----

test("free-text dedupKey refused everywhere, provider never called", async () => {
  let sends = 0;
  const { d } = dispatcher({ provider: { async send() {
    sends++; return { ok: true }; } } });
  for (const bad of ["John said hello", "meet at 5pm!", "a/b",
      " leading", "trailing ", "emoji-\u{1F600}", "x".repeat(129), ""])
    await rejects(() => d.dispatch("acc", bad, "message"),
      "invalid_request");
  assert.equal(sends, 0);
  assert.equal((await d.dispatch("acc",
    "evt_2026-12-29:msg.42", "message")).sent, 1);
  const syn = syntheticPushProvider();
  await rejects(() => syn.send({ deviceId: "d1", provider: "fcm",
    kind: "message", dedupKey: "secret snippet" }), "invalid_request");
  const mock = mockFcmAdapter();
  await rejects(() => mock.send({ deviceId: "d1", provider: "fcm",
    kind: "message", dedupKey: "secret snippet" }), "invalid_request");
});

test("synthetic/mock providers model permanent devices, still no delivery", async () => {
  const syn = syntheticPushProvider({ permanentDevices: ["d9"] });
  assert.deepEqual(await syn.send({ deviceId: "d9", provider: "fcm",
    kind: "message", dedupKey: "evt-1" }), { permanent: true });
  const mock = mockFcmAdapter({ permanentDevices: ["d9"] });
  assert.deepEqual(await mock.send({ deviceId: "d9", provider: "fcm",
    kind: "message", dedupKey: "evt-1" }),
    { permanent: true, synthetic: true, delivered: false });
});

// ---- 4. background-sync coalescing + quiet semantics ----

test("coalesceMs: message wake-ups coalesce in window, call never does", async () => {
  let now = 1_000_000;
  const log = [];
  const { d } = dispatcher({ clock: () => now, coalesceMs: 5000,
    provider: { async send(p) { log.push(p); return { ok: true }; } } });
  assert.equal((await d.dispatch("acc", "m1", "message")).sent, 1);
  assert.deepEqual(await d.dispatch("acc", "m2", "message"),
    { sent: 0, coalesced: true });
  assert.equal(log.length, 1); // one sync wake-up covers both
  // Other account / call kind are not coalesced.
  assert.equal((await d.dispatch("other", "m3", "message")).sent, 1);
  assert.equal((await d.dispatch("acc", "c1", "call")).sent, 1);
  assert.equal((await d.dispatch("acc", "c2", "call")).sent, 1);
  now += 5001;
  assert.equal((await d.dispatch("acc", "m4", "message")).sent, 1);
  // Default off: no coalescing without the opt-in.
  const plain = dispatcher({ clock: () => now,
    provider: { async send() { return { ok: true }; } } });
  assert.equal((await plain.d.dispatch("acc", "m1", "message")).sent, 1);
  assert.equal((await plain.d.dispatch("acc", "m2", "message")).sent, 1);
  assert.throws(() => dispatcher({ coalesceMs: 60_001,
    provider: { async send() {} } }),
    (e) => e.code === "invalid_request");
});

test("coalesce stamp only after a real wake-up; quiet suppresses call too", async () => {
  let quiet = true, sends = 0;
  const { d } = dispatcher({ coalesceMs: 5000,
    quietCheck: () => quiet,
    provider: { async send() { sends++; return { ok: true }; } } });
  assert.deepEqual(await d.dispatch("acc", "c1", "call"),
    { sent: 0, quiet: true }); // pinned: quiet covers call
  assert.deepEqual(await d.dispatch("acc", "m1", "message"),
    { sent: 0, quiet: true });
  quiet = false;
  // Quiet attempt neither burned dedup nor started coalescing.
  assert.equal((await d.dispatch("acc", "m1", "message")).sent, 1);
  assert.equal(sends, 1);
});

// ---- 2. FCM taxonomy + wake-up payload semantics ----

function fcm(fetchImpl) {
  const vault = pushTokenVault({ enabled: true, mode: "lab",
    key: randomBytes(32) });
  vault.register({ accountId: "acc", deviceId: "dev-1",
    provider: "fcm", token: "synthetic-fcm-token-0123456789" });
  return fcmDispatchAdapter({ enabled: true, vault,
    projectId: "adda-test-project",
    getAccessToken: async () => "access-token-0123456789",
    fetchImpl });
}
const wake = { deviceId: "dev-1", provider: "fcm",
  kind: "message", dedupKey: "evt-1" };
const respond = (status, payload, headers) => async () => ({
  status, json: async () => payload,
  ...(headers ? { headers: { get: (n) =>
    headers[n.toLowerCase()] ?? null } } : {}) });
const fcmError = (status, errStatus, errorCode, message = "x") =>
  respond(status, { error: { status: errStatus, message,
    details: errorCode ? [{ errorCode }] : undefined } });

test("fcm taxonomy: invalid-token prunes, permanent drops, transient throws", async () => {
  assert.deepEqual(await fcm(fcmError(404, "NOT_FOUND",
    "UNREGISTERED")).send(wake), { expired: true });
  // Sender mismatch drops permanently but never prunes: a
  // wrong-project credential mismatches every token (B38-C
  // mass-prune guard), and 404+detail is uncorroborated (B49-C).
  assert.deepEqual(await fcm(fcmError(403, "PERMISSION_DENIED",
    "SENDER_ID_MISMATCH")).send(wake), { permanent: true });
  await rejects(() => fcm(fcmError(404, "NOT_FOUND",
    "SENDER_ID_MISMATCH")).send(wake), "unavailable");
  assert.deepEqual(await fcm(fcmError(400, "INVALID_ARGUMENT",
    "INVALID_ARGUMENT",
    "The registration token is not a valid FCM registration token"))
    .send(wake), { expired: true });
  // Payload/config permanents: retrying identical bytes is futile,
  // but the token is not proven dead -- never expired/pruned.
  assert.deepEqual(await fcm(fcmError(400, "INVALID_ARGUMENT",
    "INVALID_ARGUMENT", "message.android.ttl is invalid"))
    .send(wake), { permanent: true });
  assert.deepEqual(await fcm(fcmError(401, "UNAUTHENTICATED",
    "THIRD_PARTY_AUTH_ERROR")).send(wake), { permanent: true });
  assert.deepEqual(await fcm(fcmError(403, "PERMISSION_DENIED", null))
    .send(wake), { permanent: true });
  // Transient: quota / unavailable / auth-token refresh / unknown.
  await rejects(() => fcm(fcmError(429, "RESOURCE_EXHAUSTED",
    "QUOTA_EXCEEDED")).send(wake), "rate_limited");
  await rejects(() => fcm(fcmError(503, "UNAVAILABLE",
    "UNAVAILABLE")).send(wake), "rate_limited");
  await rejects(() => fcm(fcmError(401, "UNAUTHENTICATED", null))
    .send(wake), "unavailable");
  await rejects(() => fcm(fcmError(404, "NOT_FOUND", null))
    .send(wake), "unavailable"); // wrong project: never prune
  // Malformed details stay fail-closed transient (B39 pin).
  await rejects(() => fcm(respond(400, { error: {
    status: "INVALID_ARGUMENT", message: "bad token",
    details: "UNREGISTERED" } })).send(wake), "unavailable");
});

test("fcm Retry-After header becomes bounded retryAfterMs on the throw", async () => {
  const err = await fcm(respond(429,
    { error: { status: "RESOURCE_EXHAUSTED",
      details: [{ errorCode: "QUOTA_EXCEEDED" }] } },
    { "retry-after": "120" })).send(wake).catch((e) => e);
  assert.equal(err.code, "rate_limited");
  assert.equal(err.retryAfterMs, 120_000);
  const junk = await fcm(respond(503,
    { error: { status: "UNAVAILABLE" } },
    { "retry-after": "tomorrow-ish" })).send(wake).catch((e) => e);
  assert.equal(junk.retryAfterMs, undefined);
});

test("fcm payload: collapse + per-kind TTL, data is kind+dedupKey only", async () => {
  const bodies = {};
  const adapter = fcm(async (url, init) => {
    const body = JSON.parse(init.body);
    bodies[body.message.data.kind] = body.message;
    return { status: 200, json: async () => ({
      name: "projects/adda-test-project/messages/1" }) };
  });
  for (const kind of ["message", "call", "reminder", "meetup"])
    await adapter.send({ ...wake, kind, dedupKey: `evt-${kind}` });
  for (const [kind, message] of Object.entries(bodies)) {
    assert.deepEqual(Object.keys(message.data).sort(),
      ["dedupKey", "kind"]);
    assert.ok(!("notification" in message));
    assert.equal(message.android.ttl,
      `${PUSH_WAKEUP_POLICY[kind].ttlSeconds}s`);
    assert.equal(message.android.priority,
      PUSH_WAKEUP_POLICY[kind].priority);
  }
  // Offline message wake-ups collapse to the latest sync; calls
  // collapse only with themselves.
  assert.equal(bodies.message.android.collapse_key, "message");
  assert.equal(bodies.call.android.collapse_key, "evt-call");
  assert.ok(PUSH_WAKEUP_POLICY.call.ttlSeconds <
    PUSH_WAKEUP_POLICY.message.ttlSeconds);
  assert.ok(Object.isFrozen(PUSH_WAKEUP_POLICY));
  assert.ok(Object.isFrozen(PUSH_WAKEUP_POLICY.message));
});

// ---- 5. durable vault rotation / lifecycle (fake DB) ----

// Minimal in-memory stand-in for the exact SQL shapes push-tokens
// issues; adjacent B41/B44 suites cover the real-DB wiring.
function fakeDb() {
  const tokens = new Map(); // device|provider -> row
  const vault = new Map();
  const queries = [];
  const key = (d, p) => `${d}|${p}`;
  const db = { transaction: async (work) => work({ query }) };
  async function query(sql, params = []) {
    queries.push(sql);
    if (sql.includes("pg_advisory_xact_lock")) return { rows: [] };
    if (sql.startsWith("DELETE FROM orbit_push_tokens\n") ||
        sql.includes("WHERE token_hash=$1 AND NOT")) {
      for (const [k, r] of tokens)
        if (r.token_hash === params[0] &&
            !(r.device_id === params[1] && r.provider === params[2])) {
          tokens.delete(k); vault.delete(k);
        }
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("INSERT INTO orbit_push_tokens")) {
      tokens.set(key(params[0], params[2]), { device_id: params[0],
        account_id: params[1], provider: params[2],
        token_hash: params[3], updated_at: Date.now() });
      return { rows: [] };
    }
    if (sql.includes("INSERT INTO orbit_push_vault")) {
      vault.set(key(params[0], params[1]), { device_id: params[0],
        provider: params[1], account_id: params[2],
        token_hash: params[3], sealed_version: params[4],
        sealed_iv: params[5], sealed_tag: params[6],
        sealed_body: params[7] });
      return { rows: [] };
    }
    if (sql.includes("FROM orbit_push_tokens p")) {
      const staleClause = /90 days/.test(sql);
      const rows = [...tokens.values()]
        .filter((r) => r.account_id === params[0] &&
          (!staleClause ||
            r.updated_at > Date.now() - 90 * 86400_000))
        .map((r) => ({ deviceId: r.device_id, provider: r.provider,
          tokenHash: r.token_hash }));
      return { rows };
    }
    if (sql.includes("DELETE FROM orbit_push_tokens")) {
      const k = key(params[0], params[1]);
      const row = tokens.get(k);
      const hit = row && (params.length < 3 ||
        row.token_hash === params[2]);
      if (hit) { tokens.delete(k); vault.delete(k); }
      return { rows: [], rowCount: hit ? 1 : 0 };
    }
    if (sql.includes("FROM orbit_push_vault v")) {
      const v = vault.get(key(params[0], params[1]));
      const t = tokens.get(key(params[0], params[1]));
      if (!v || !t || t.token_hash !== v.token_hash ||
          t.account_id !== v.account_id) return { rows: [] };
      return { rows: [{ accountId: v.account_id,
        tokenHash: v.token_hash, v: v.sealed_version,
        iv: v.sealed_iv, tag: v.sealed_tag, body: v.sealed_body }] };
    }
    if (sql.includes("FROM orbit_push_vault") &&
        sql.includes("FOR UPDATE"))
      return { rows: [...vault.values()].map((v) => ({
        deviceId: v.device_id, provider: v.provider,
        accountId: v.account_id, tokenHash: v.token_hash,
        v: v.sealed_version, iv: v.sealed_iv, tag: v.sealed_tag,
        body: v.sealed_body })) };
    if (sql.startsWith("UPDATE orbit_push_vault")) {
      const v = vault.get(key(params[0], params[1]));
      if (v && v.token_hash === params[2]) {
        v.sealed_iv = params[3]; v.sealed_tag = params[4];
        v.sealed_body = params[5];
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    throw new Error(`fakeDb: unhandled SQL: ${sql.slice(0, 80)}`);
  }
  return { db, tokens, vault, queries };
}
const resolve = async (db, access) => access;
const principal = { accountId: "acc-1", deviceId: "dev-1" };
const TOKEN = "synthetic-fcm-token-0123456789abcdef";

test("durable rewrapVault rotates every seal atomically; old key orphaned", async () => {
  const f = fakeDb();
  const oldKey = randomBytes(32), newKey = randomBytes(32);
  const api = pushTokens(f.db, resolve,
    { vaultEnabled: true, vaultKey: oldKey });
  await api.register(principal, { provider: "fcm", token: TOKEN });
  assert.equal(await api.resolveForDispatch(
    { deviceId: "dev-1", provider: "fcm" }), TOKEN);
  // Bad new key: refused, seals untouched, old key still resolves.
  await rejects(() => api.rewrapVault(randomBytes(16)), "unavailable");
  assert.equal(await api.resolveForDispatch(
    { deviceId: "dev-1", provider: "fcm" }), TOKEN);
  assert.deepEqual(await api.rewrapVault(newKey), { rewrapped: 1 });
  // This instance swapped to the new key; a fresh old-key instance
  // can no longer open the seal, a new-key instance can.
  assert.equal(await api.resolveForDispatch(
    { deviceId: "dev-1", provider: "fcm" }), TOKEN);
  const oldOnly = pushTokens(f.db, resolve,
    { vaultEnabled: true, vaultKey: oldKey });
  await rejects(() => oldOnly.resolveForDispatch(
    { deviceId: "dev-1", provider: "fcm" }), "unavailable");
  const newOnly = pushTokens(f.db, resolve,
    { vaultEnabled: true, vaultKey: newKey });
  assert.equal(await newOnly.resolveForDispatch(
    { deviceId: "dev-1", provider: "fcm" }), TOKEN);
  // Vault off: rotation is unavailable, never a silent no-op.
  const off = pushTokens(f.db, resolve, {});
  await rejects(() => off.rewrapVault(newKey), "unavailable");
});

test("previous-key window resolves old seals; register seals current only", async () => {
  const f = fakeDb();
  const oldKey = randomBytes(32), newKey = randomBytes(32);
  const before = pushTokens(f.db, resolve,
    { vaultEnabled: true, vaultKey: oldKey });
  await before.register(principal, { provider: "fcm", token: TOKEN });
  // Rolling deploy: new current + old previous resolves the
  // not-yet-rewrapped seal; new registrations seal under current.
  const rolling = pushTokens(f.db, resolve, { vaultEnabled: true,
    vaultKey: newKey, vaultPreviousKey: oldKey });
  assert.equal(await rolling.resolveForDispatch(
    { deviceId: "dev-1", provider: "fcm" }), TOKEN);
  const TOKEN2 = "synthetic-fcm-token-fedcba9876543210";
  await rolling.register(principal, { provider: "fcm", token: TOKEN2 });
  await rejects(() => before.resolveForDispatch(
    { deviceId: "dev-1", provider: "fcm" }), "unavailable");
  assert.equal(await rolling.resolveForDispatch(
    { deviceId: "dev-1", provider: "fcm" }), TOKEN2);
  // A malformed previous key is unreadable wiring: fail closed,
  // never silently resolve/register as if no rotation was meant.
  const broken = pushTokens(f.db, resolve, { vaultEnabled: true,
    vaultKey: newKey, vaultPreviousKey: "not-a-key" });
  await rejects(() => broken.register(principal,
    { provider: "fcm", token: TOKEN }), "unavailable");
  await rejects(() => broken.resolveForDispatch(
    { deviceId: "dev-1", provider: "fcm" }), "unavailable");
});

test("targets() excludes tokens past the 90-day lifecycle horizon", async () => {
  const f = fakeDb();
  const api = pushTokens(f.db, resolve, {});
  await api.register(principal, { provider: "fcm", token: TOKEN });
  assert.equal((await api.targets("acc-1")).length, 1);
  for (const row of f.tokens.values())
    row.updated_at = Date.now() - 91 * 86400_000;
  assert.deepEqual(await api.targets("acc-1"), []);
  assert.ok(f.queries.some((q) => /90 days/.test(q)),
    "staleness bound must be in the SQL, not post-filtered");
});
