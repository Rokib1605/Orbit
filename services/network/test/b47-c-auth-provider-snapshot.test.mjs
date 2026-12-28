// B47-C: remaining direct auth/provider constructors snapshot
// parity (enrollment/provider/device-approval/discovery/idp-fetch/
// TURN/object-store). Getter/Proxy-shaped wiring inputs must fail
// closed with the pinned error, never crash raw, and a value
// validated once must be the value used. No credentials, no
// network (fixture provider only), gates unchanged.
import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import { enrollment } from "../enrollment.mjs";
import { deviceApprovals } from "../device-approval.mjs";
import { provider } from "../../identity/provider.mjs";
import { discoveryGuard } from "../../identity/discovery-guard.mjs";
import { timedFetch } from "../../identity/idp-fetch.mjs";
import { turnCredentials, verifyTurnCredential } from "../turn.mjs";
import { turnConfigContract, validateIceCandidate, validateIceServers,
  validateSdp }
  from "../webrtc-signaling.mjs";
import { syntheticObjectStore } from "../object-store.mjs";

const boom = () => { throw new Error("getter boom"); };
const throwing = (field) => Object.defineProperty({}, field,
  { enumerable: true, get: boom });
const spki = () => generateKeyPairSync("ec",
  { namedCurve: "prime256v1" }).publicKey
  .export({ type: "spki", format: "der" }).toString("base64url");
const noDb = { transaction: async () => { throw new Error("no db"); } };
const SECRET = "s".repeat(40);

test("enrollment: unreadable options/env and bad clock fail pinned", async () => {
  await assert.rejects(enrollment(noDb, throwing("env")),
    (e) => e.message !== "getter boom" && /object/.test(e.message));
  await assert.rejects(enrollment(noDb, "fixture"),
    (e) => /object/.test(e.message));
  await assert.rejects(enrollment(noDb,
    { fixture: true, env: throwing("ADDA_MODE") }),
    (e) => e.message !== "getter boom" && /object/.test(e.message));
  await assert.rejects(enrollment(noDb,
    { fixture: true, clock: "now" }), /clock/);
  const auth = await enrollment(noDb,
    { fixture: true, clock: () => { throw new Error("clock boom"); } });
  await assert.rejects(auth.begin(spki(), "Maya", "1.2.3.4"),
    (e) => e.code === "sign_in");
});

test("provider: unreadable env/options fail missing_config, proof pinned", async () => {
  await assert.rejects(provider(true, throwing("ADDA_MODE")),
    (e) => e.message === "missing_config");
  await assert.rejects(provider(true, { ADDA_MODE: "lab" },
    throwing("idpFetchTimeoutMs")),
    (e) => e.message === "missing_config");
  await assert.rejects(provider(true, { ADDA_MODE: "lab" }, "fast"),
    (e) => e.message === "missing_config");
  await assert.rejects(provider(true, { ADDA_MODE: "lab" },
    { discoveryGuard: throwing("timeoutMs") }),
    (e) => e.message === "missing_config");
  // Mutating options after wiring must not retarget the timeout:
  // construction reads it once and pins the snapshot.
  let reads = 0;
  const opts = {};
  Object.defineProperty(opts, "idpFetchTimeoutMs",
    { enumerable: true, get: () => { reads++; return 5_000; } });
  const p = await provider(true, { ADDA_MODE: "lab" }, opts);
  assert.equal(reads, 1);
  await assert.rejects(
    p.finish(new URL("https://client.invalid/callback?code=x&state=y"),
      throwing("state")),
    (e) => e.message !== "getter boom");
});

test("deviceApprovals: unreadable options/identity, bad clock sign_in", async () => {
  assert.throws(() => deviceApprovals(noDb, Date.now,
    throwing("evictionNotice")), (e) => e.code === "sign_in");
  const badClock = deviceApprovals(noDb,
    () => { throw new Error("clock boom"); }, {});
  await assert.rejects(badClock.request(
    { issuer: "https://id.invalid", subject: "u1" }, null,
    "thumb", Date.now() + 60_000), (e) => e.code === "sign_in");
  const ok = deviceApprovals(noDb, Date.now, {});
  await assert.rejects(ok.request(throwing("issuer"), null,
    "thumb", Date.now() + 60_000), (e) => e.code === "sign_in");
  await assert.rejects(ok.review("access", "x".repeat(43), spki()),
    (e) => e.code === "sign_in");
});

test("discoveryGuard/timedFetch: unreadable config pinned TypeError", async () => {
  assert.throws(() => discoveryGuard(null),
    /discovery_guard_config_invalid/);
  assert.throws(() => discoveryGuard(throwing("discover")),
    /discovery_guard_config_invalid/);
  const f = timedFetch(async () => ({ ok: true }), 1_000);
  await assert.rejects(f("https://id.invalid/token",
    throwing("method")),
    (e) => e instanceof TypeError &&
      e.message === "idp_fetch_options_invalid");
  // Snapshot: a flipping method getter is read once, fetch sees it.
  let seen = null, reads = 0;
  const g = timedFetch(async (url, opts) => { seen = opts; }, 1_000);
  const opts = {};
  Object.defineProperty(opts, "method",
    { enumerable: true,
      get: () => (++reads === 1 ? "POST" : "DELETE") });
  await g("https://id.invalid/token", opts);
  assert.equal(seen.method, "POST");
  assert.equal(reads, 1);
});

test("turn: urls validated once are urls minted; unreadable pinned", () => {
  let reads = 0;
  const urls = [];
  Object.defineProperty(urls, "0",
    { enumerable: true,
      get: () => (++reads === 1
        ? "turn:good.example:3478" : "turn:evil.example:3478") });
  urls.length = 1;
  const minted = turnCredentials({ urls, secret: SECRET,
    accountId: "acct-1", now: 1_700_000_000_000 });
  assert.deepEqual(minted.iceServers[0].urls,
    ["turn:good.example:3478"]);
  assert.throws(() => turnCredentials(throwing("urls")),
    (e) => e.code === "invalid_request" || e.code === "unavailable");
  assert.equal(verifyTurnCredential(throwing("secret")), false);
});

test("turnConfigContract: relay check and mint see same urls", () => {
  let reads = 0;
  const urls = [];
  Object.defineProperty(urls, "0",
    { enumerable: true,
      get: () => (++reads <= 2
        ? "turn:relay.example:3478" : "stun:relay.example:3478") });
  urls.length = 1;
  const out = turnConfigContract({ enabled: true, urls,
    secret: SECRET, accountId: "acct-1", relayRequired: true,
    now: 1_700_000_000_000 });
  assert.deepEqual(out.iceServers[0].urls,
    ["turn:relay.example:3478"]);
  assert.throws(() => turnConfigContract(throwing("enabled")),
    (e) => e.code === "unavailable" || e.code === "invalid_request");
});

test("validateIceServers: username snapshot, unreadable pinned", () => {
  const now = 1_700_000_000_000;
  const valid = `${Math.floor(now / 1000) + 300}:opaque123`;
  const expired = `${Math.floor(now / 1000) - 300}:opaque123`;
  let reads = 0;
  const entry = { urls: ["turn:relay.example:3478"],
    credential: "c".repeat(20) };
  Object.defineProperty(entry, "username",
    { enumerable: true,
      get: () => (++reads === 1 ? expired : valid) });
  assert.throws(() => validateIceServers([entry], { now }),
    (e) => e.code === "unavailable" || e.code === "invalid_request");
  assert.throws(() => validateIceServers([throwing("urls")], { now }),
    (e) => e.code === "invalid_request" || e.code === "unavailable");
  assert.deepEqual(validateIceServers(
    [{ urls: ["turn:relay.example:3478"], username: valid,
       credential: "c".repeat(20) }], { now }),
    { ok: true, entries: 1 });
});

test("object-store: unreadable options/args pinned, happy path intact", async () => {
  assert.throws(() => syntheticObjectStore(throwing("mode")),
    /synthetic/);
  const store = syntheticObjectStore({ mode: "lab" });
  await assert.rejects(store.put(throwing("accountId")),
    (e) => e.code === "invalid_request");
  await assert.rejects(store.get(throwing("accountId")),
    (e) => e.code === "invalid_request");
  await assert.rejects(store.remove(throwing("accountId")),
    (e) => e.code === "invalid_request");
});

test("webrtc validators: exact-true private-host, unreadable pinned", () => {
  const hostPrivate =
    "candidate:2 1 udp 2130706431 192.168.1.5 51234 typ host generation 0";
  for (const bad of ["false", 1, {}])
    assert.throws(() => validateIceCandidate(hostPrivate,
      { allowPrivateHost: bad }), (e) => e.code === "invalid_request");
  assert.equal(validateIceCandidate(hostPrivate,
    { allowPrivateHost: true }).addressClass, "private");
  assert.throws(() => validateIceCandidate(hostPrivate,
    throwing("allowPrivateHost")), (e) => e.code === "invalid_request");
  assert.throws(() => validateSdp(throwing("type")),
    (e) => e.code === "invalid_request");
});
