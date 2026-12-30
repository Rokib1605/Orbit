// B37-B P01 real auth wiring: lazy ceremony facade, canonical
// /v1/auth/* routes, recovery routing, provider-absent 503
// fail-closed, PKCE/App Links contract validation, session
// rotation/revocation enforcement. Embedded only (PGlite +
// lab fixture identity); no real tenant, credential or device.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { createNetworkServer } from "../http.mjs";
import { featureFlags } from "../flags.mjs";
import { sessions } from "../sessions.mjs";
import { enrollment } from "../enrollment.mjs";
import {
  AuthUnavailableError, createAuthCeremony, validateAuthContract,
} from "../auth-ceremony.mjs";

function phone() {
  const { publicKey, privateKey } =
    generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    spki: publicKey.export({ type: "spki", format: "der" })
      .toString("base64url"),
    sign: (challenge) => sign("sha256", Buffer.from(challenge),
      privateKey).toString("base64url"),
  };
}
const REAL = {
  ADDA_MODE: "staging", ADDA_IDP: "zitadel",
  OIDC_ISSUER: "https://id.adda-b37-synthetic.com",
  OIDC_CLIENT_ID: "adda-android",
  OIDC_CLIENT_SECRET: "synthetic-secret-0123456789abcdef",
  OIDC_REDIRECT_URI: "https://app.adda-b37-synthetic.com/auth/callback",
  ADDA_APP_LINK_HOST: "app.adda-b37-synthetic.com",
};

test("contract: absent/misconfigured/applink mismatch fail closed", () => {
  assert.equal(validateAuthContract({}).reason, "provider_absent");
  assert.equal(validateAuthContract(
    { ...REAL, OIDC_CLIENT_SECRET: undefined }).reason,
    "provider_absent");
  // Deployed without the App Links pin: absent, never unpinned.
  assert.equal(validateAuthContract(
    { ...REAL, ADDA_APP_LINK_HOST: undefined }).reason,
    "provider_absent");
  assert.equal(validateAuthContract(
    { ...REAL, ADDA_APP_LINK_HOST: "other.adda-b37-synthetic.com" })
    .reason, "applink_mismatch");
  for (const bad of [
    { OIDC_CLIENT_SECRET: "replace-me-0123456789" },
    { OIDC_CLIENT_SECRET: "short" },
    { OIDC_REDIRECT_URI: "adda://auth/callback" }, // custom scheme
    { OIDC_REDIRECT_URI: "https://203.0.113.7/auth/callback" },
    { OIDC_REDIRECT_URI:
      "https://app.adda-b37-synthetic.com:8443/auth/callback" },
    { OIDC_REDIRECT_URI:
      "https://app.adda-b37-synthetic.com/auth/../callback" },
    { OIDC_ISSUER: "http://id.adda-b37-synthetic.com" },
    { OIDC_ISSUER: "https://id.example.invalid" },
    { ADDA_MODE: "Production" },
  ])
    assert.equal(validateAuthContract({ ...REAL, ...bad }).ok,
      false, JSON.stringify(bad));
  const ok = validateAuthContract(REAL);
  assert.equal(ok.ok, true);
  assert.equal(ok.redirectHost, "app.adda-b37-synthetic.com");
  // Fixture is lab-only.
  assert.equal(validateAuthContract(
    { ADDA_MODE: "staging" }, { fixture: true }).ok, false);
  assert.equal(validateAuthContract({}, { fixture: true }).ok, true);
});

async function serve(t, ceremony, flags) {
  const http = createNetworkServer({}, { ceremony, flags });
  const address = await http.listen();
  t.after(() => http.close());
  const post = async (path, data, access) => {
    const res = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json",
        ...(access ? { authorization: `Bearer ${access}` } : {}) },
      body: JSON.stringify({ version: 1, data }),
    });
    return { status: res.status, body: await res.json() };
  };
  return { address, post };
}
const ON = () => featureFlags("oidc_ceremony:on", "lab", false);

test("provider absent + flag on: 503 auth_unavailable, no session, health ok", async (t) => {
  const db = await testDatabase(t);
  const ceremony = createAuthCeremony(db, { env: {} });
  assert.deepEqual(ceremony.status(),
    { configured: false, reason: "provider_absent",
      mode: "lab", redirectHost: null });
  await assert.rejects(ceremony.begin(phone().spki, undefined, "127.0.0.1"),
    (e) => e instanceof AuthUnavailableError && e.status === 503);
  const { address, post } = await serve(t, ceremony, ON());
  const p = phone();
  for (const [path, data] of [
    ["/v1/auth/start", { spki: p.spki }],
    ["/v1/auth/callback",
      { handle: "A".repeat(43), callback: "https://x.invalid/cb",
        signature: "AAAA" }],
    ["/v1/auth/recovery",
      { handle: "A".repeat(43), callback: "https://x.invalid/cb",
        signature: "AAAA" }],
    ["/v1/enrollment/begin", { spki: p.spki }],
  ]) {
    const res = await post(path, data);
    assert.equal(res.status, 503, path);
    assert.equal(res.body.error.code, "auth_unavailable", path);
  }
  const health = await fetch(
    `http://127.0.0.1:${address.port}/healthz`);
  assert.equal(health.status, 200);
  const { rows } = await db.transaction(
    (c) => c.query("SELECT id FROM orbit_accounts"));
  assert.equal(rows.length, 0); // nothing minted
});

test("flag off (default): auth routes do not exist", async (t) => {
  const db = await testDatabase(t);
  const ceremony = createAuthCeremony(db,
    { env: {}, fixture: true, fixtureSample: "Rokib" });
  const { post } = await serve(t, ceremony,
    featureFlags("", "lab", false));
  assert.equal((await post("/v1/auth/start",
    { spki: phone().spki })).status, 404);
  assert.equal((await post("/v1/auth/recovery",
    { handle: "A".repeat(43), callback: "https://x.invalid/cb",
      signature: "AAAA" })).status, 404);
  // Production forces the flag off even when requested on.
  assert.equal(featureFlags("oidc_ceremony:on", "production", true)
    .enabled("oidc_ceremony"), false);
});

test("discovery failure: 503, cooldown, then recovery without restart", async (t) => {
  const db = await testDatabase(t);
  let now = Date.now(), loads = 0;
  const ceremony = createAuthCeremony(db, {
    env: REAL, clock: () => now, retryCooldownMs: 30_000,
    loadEnrollment: async () => {
      loads++;
      if (loads === 1) {
        const e = new Error("down");
        e.code = "discovery_unavailable";
        throw e;
      }
      return { begin: async () => ({ url: "https://id.invalid/a" }) };
    },
  });
  await assert.rejects(ceremony.begin("x"),
    (e) => e.code === "auth_unavailable" &&
      e.reason === "provider_unreachable");
  await assert.rejects(ceremony.begin("x"),
    (e) => e.code === "auth_unavailable");
  assert.equal(loads, 1); // cooldown: no discovery hammering
  now += 30_001;
  assert.equal((await ceremony.begin("x")).url, "https://id.invalid/a");
  assert.equal(loads, 2);
});

test("full ceremony over /v1/auth/*: device proof, rotation reuse, revocation", async (t) => {
  const db = await testDatabase(t);
  const ceremony = createAuthCeremony(db,
    { env: {}, fixture: true, fixtureSample: "Rokib" });
  const s = sessions(db);
  const http = createNetworkServer(s,
    { ceremony, flags: ON() });
  const address = await http.listen();
  t.after(() => http.close());
  const post = async (path, data, access) => {
    const res = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json",
        ...(access ? { authorization: `Bearer ${access}` } : {}) },
      body: JSON.stringify(path === "/v1/session/refresh"
        ? data : { version: 1, data }),
    });
    return { status: res.status, body: await res.json() };
  };
  const A = phone(), B = phone(), stranger = phone();
  // Start: PKCE ceremony handle + device-proof challenge.
  const start = await post("/v1/auth/start", { spki: A.spki });
  assert.equal(start.status, 200);
  const { url, handle, challenge } = start.body.result;
  assert.match(challenge, /^ORBIT-device-v1\./);
  // Wrong device proof burns the ceremony, mints nothing.
  const bad = await post("/v1/auth/callback",
    { handle, callback: url, signature: stranger.sign(challenge) });
  assert.equal(bad.status, 401);
  const replay = await post("/v1/auth/callback",
    { handle, callback: url, signature: A.sign(challenge) });
  assert.equal(replay.status, 401);
  // Correct proof binds the device and issues the pair.
  const start2 = await post("/v1/auth/start", { spki: A.spki });
  const done = await post("/v1/auth/callback", {
    handle: start2.body.result.handle,
    callback: start2.body.result.url,
    signature: A.sign(start2.body.result.challenge),
  });
  assert.equal(done.status, 200);
  const pair = done.body.result;
  assert.ok(pair.access && pair.refresh);
  // Rotation: fresh pair; replaying the old token once is the
  // concurrent-refresh grace, a second replay nukes the family.
  const rotated = await post("/v1/session/refresh",
    { refresh: pair.refresh });
  assert.equal(rotated.status, 200);
  assert.notEqual(rotated.body.result.refresh, pair.refresh);
  const grace = await post("/v1/session/refresh",
    { refresh: pair.refresh });
  assert.equal(grace.status, 200);
  const reuse = await post("/v1/session/refresh",
    { refresh: pair.refresh });
  assert.equal(reuse.status, 401);
  const nuked = await post("/v1/session/refresh",
    { refresh: grace.body.result.refresh });
  assert.equal(nuked.status, 401); // family ended by reuse
  // Re-login, add device B via approval, then revoke B:
  // its refresh and access die immediately.
  const login = async (p) => {
    const st = await post("/v1/auth/start", { spki: p.spki });
    return post("/v1/auth/callback", {
      handle: st.body.result.handle, callback: st.body.result.url,
      signature: p.sign(st.body.result.challenge) });
  };
  const a2 = (await login(A)).body.result;
  const bStart = await post("/v1/auth/start", { spki: B.spki });
  const req = await post("/v1/auth/approval/request", {
    handle: bStart.body.result.handle,
    callback: bStart.body.result.url,
    signature: B.sign(bStart.body.result.challenge) });
  assert.equal(req.status, 200);
  const review = await post("/v1/auth/approval/review",
    { id: req.body.result.id, spki: A.spki }, a2.access);
  assert.equal(review.status, 200);
  const decide = await post("/v1/auth/approval/decide", {
    id: req.body.result.id, handle: review.body.result.handle,
    approve: true,
    signature: A.sign(review.body.result.approveChallenge) },
    a2.access);
  assert.deepEqual(decide.body.result, { status: "approved" });
  const claim = await post("/v1/auth/approval/claim", {
    id: req.body.result.id,
    signature: B.sign(req.body.result.claimChallenge) });
  assert.equal(claim.status, 200);
  const bPair = claim.body.result;
  const devices = await s.devices(a2.access);
  assert.equal(devices.length, 2);
  const bDevice = devices.find((d) => !d.current);
  await s.revokeDevice(a2.access, bDevice.id);
  assert.equal((await post("/v1/session/refresh",
    { refresh: bPair.refresh })).status, 401);
  await assert.rejects(s.scope(bPair.access),
    (e) => e.code === "sign_in");
  // A remains live throughout.
  assert.ok((await s.scope(a2.access)).accountId);
});

test("recovery: known device session, new device approval, unknown refused", async (t) => {
  const db = await testDatabase(t);
  const ceremony = createAuthCeremony(db,
    { env: {}, fixture: true, fixtureSample: "Rokib" });
  const A = phone(), C = phone();
  const begin = (p) => ceremony.begin(p.spki, undefined, "127.0.0.1");
  const st = await begin(A);
  const first = await ceremony.finish(
    st.handle, st.url, A.sign(st.challenge));
  assert.ok(first.access);
  // Known device recovery issues a fresh session.
  const st2 = await begin(A);
  const recovered = await ceremony.recover(
    st2.handle, st2.url, A.sign(st2.challenge));
  assert.equal(recovered.status, "session");
  assert.ok(recovered.access && recovered.refresh);
  // New device recovery requires approval; no session yet.
  const st3 = await begin(C);
  const pending = await ceremony.recover(
    st3.handle, st3.url, C.sign(st3.challenge));
  assert.equal(pending.status, "approval_required");
  assert.equal(pending.access, undefined);
  await assert.rejects(
    ceremony.claimDevice(pending.id, C.sign(pending.claimChallenge)),
    (e) => e.code === "sign_in");
  const review = await ceremony.reviewDevice(
    recovered.access, pending.id, A.spki);
  await ceremony.decideDevice(recovered.access, pending.id,
    review.handle, true, A.sign(review.approveChallenge));
  const claimed = await ceremony.claimDevice(
    pending.id, C.sign(pending.claimChallenge));
  assert.ok(claimed.access);
  // Unknown identity recovery never registers an account.
  const other = await enrollment(db, { fixture: true });
  const D = phone();
  const st4 = await other.begin(D.spki, "Nila");
  await assert.rejects(
    other.recover(st4.handle, st4.url, D.sign(st4.challenge)),
    (e) => e.code === "sign_in");
  const { rows } = await db.transaction(
    (c) => c.query("SELECT subject FROM orbit_accounts"));
  assert.deepEqual(rows.map((r) => r.subject), ["Rokib"]);
  // Lost-all-devices (every device revoked): recovery refused,
  // no approval bypass. Reviewed recovery-code ceremony is
  // the documented blocker, not a silent restore.
  await db.transaction((c) => c.query(
    "UPDATE orbit_devices SET revoked_at=now()"));
  const E = phone();
  const st5 = await begin(E);
  await assert.rejects(
    ceremony.recover(st5.handle, st5.url, E.sign(st5.challenge)),
    (e) => e.code === "sign_in");
});
