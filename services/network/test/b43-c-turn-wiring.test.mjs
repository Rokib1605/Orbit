// B43-C: TURN credential minting wired behind call-party
// authorization (turn.mjs documented contract: "Minting must
// additionally sit behind call-party authorization + rate
// limiting at the transport"). Gated by existing
// b37_webrtc_hardening (default OFF everywhere, staging
// synthetic-ack only, production forced off) + b03 at the
// entrypoint; secret/urls are integrator-injected only
// (server.mjs passes nulls: flag on alone mints nothing).
// No coturn deployment, NAT traversal or media is claimed;
// provider credentials remain an owner blocker.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { featureFlags } from "../flags.mjs";
import { rpc } from "../rpc.mjs";
import { verifyTurnCredential } from "../turn.mjs";
import { validateIceServers } from "../webrtc-signaling.mjs";

const SECRET = "b43c-test-turn-secret-at-least-32-chars!!";
const URLS = ["turn:turn.example.com:3478?transport=udp",
  "turns:turn.example.com:5349?transport=tcp"];
const turnOn = (extra = {}) => ({ turnConfig: {
  enabled: true, mode: "lab", urls: [...URLS], secret: SECRET,
  ...extra } });

async function fixture(t, options, { accept = true } = {}) {
  const db = await testDatabase(t);
  const people = [0, 1, 2].map(() =>
    ({ accountId: uuid(), deviceId: uuid(), device2: uuid() }));
  const [a, b] = people;
  await db.transaction(async (conn) => {
    for (const p of people) {
      await conn.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      for (const d of [p.deviceId, p.device2])
        await conn.query(
          "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
          [d, p.accountId]);
    }
    const pair = a.accountId < b.accountId ? [a, b] : [b, a];
    await conn.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
      [pair[0].accountId, pair[1].accountId]);
  });
  const s = sessions(db, Date.now, options);
  const issue = async (p, deviceId = p.deviceId) =>
    (await s.issue({ issuer: "test", subject: p.accountId,
      deviceId })).access;
  const [ta, tb, tc] = await Promise.all(people.map((p) => issue(p)));
  const ta2 = await issue(a, a.device2);
  const call = await s.calls.invite(ta, { callee: b.accountId });
  if (accept) await s.calls.accept(tb, { id: call.id });
  return { s, ta, tb, tc, ta2, call, people };
}
const rejects = (fn, code) => assert.rejects(fn, (e) => e.code === code);

test("flag matrix: default off, call_ice_servers gated by b37 flag", () => {
  for (const mode of ["lab", "staging", "production", "bogus"]) {
    const f = featureFlags("", mode, true);
    assert.equal(f.enabled("b37_webrtc_hardening"), false, mode);
    assert.equal(f.opEnabled("call_ice_servers"), false, mode);
  }
  assert.equal(featureFlags("b37_webrtc_hardening:on", "lab")
    .opEnabled("call_ice_servers"), true);
  assert.equal(featureFlags("b37_webrtc_hardening:on", "staging", true)
    .opEnabled("call_ice_servers"), true);
  assert.equal(featureFlags("b37_webrtc_hardening:on", "staging", false)
    .opEnabled("call_ice_servers"), false);
  assert.equal(featureFlags("b37_webrtc_hardening:on", "production", true)
    .opEnabled("call_ice_servers"), false);
});

test("mint: accepted parties get short-lived verifiable relay creds",
  async (t) => {
    const { s, ta, tb, call, people } = await fixture(t, turnOn());
    for (const [token, who] of [[ta, people[0]], [tb, people[1]]]) {
      const out = await s.calls.iceServers(token, { id: call.id });
      assert.deepEqual(Object.keys(out).sort(),
        ["credentialTtlSeconds", "expiresAt", "iceServers",
          "relayRequired"]);
      assert.equal(out.relayRequired, true);
      assert.equal(out.credentialTtlSeconds, 600);
      assert.equal(out.iceServers.length, 1);
      assert.deepEqual(out.iceServers[0].urls, URLS);
      const { username, credential } = out.iceServers[0];
      // Opaque username: no account id leaks into TURN logs.
      assert.ok(!username.includes(who.accountId));
      assert.equal(verifyTurnCredential(
        { secret: SECRET, username, credential }), true);
      assert.equal(validateIceServers(out.iceServers).ok, true);
      const expiryMs = Date.parse(out.expiresAt);
      assert.ok(expiryMs > Date.now() &&
        expiryMs <= Date.now() + 600_000 + 1000);
      assert.ok(!JSON.stringify(out).includes(SECRET));
    }
  });

test("fail closed: off/truthy/no-provider/production/stun-only/bad cfg",
  async (t) => {
    const variants = [
      {}, // no turnConfig at all
      { turnConfig: { enabled: "true", mode: "lab",
        urls: URLS, secret: SECRET } },
      { turnConfig: { enabled: true, mode: "lab",
        urls: null, secret: null } }, // server.mjs shape
      { turnConfig: { enabled: true, mode: "production",
        urls: URLS, secret: SECRET } },
      { turnConfig: { enabled: true, mode: "bogus",
        urls: URLS, secret: SECRET } },
      { turnConfig: { enabled: true, mode: "lab",
        urls: ["stun:stun.example.com"], secret: SECRET } },
      { turnConfig: { enabled: true, mode: "lab",
        urls: URLS, secret: "short" } },
      { turnConfig: { enabled: true, mode: "lab",
        urls: ["turn:user:pass@turn.example.com"], secret: SECRET } },
      { turnConfig: { enabled: true, mode: "lab", urls: URLS,
        secret: SECRET, ttlSeconds: 3600 } },
    ];
    for (const options of variants) {
      const { s, ta, call } = await fixture(t, options);
      await rejects(s.calls.iceServers(ta, { id: call.id }),
        "unavailable");
      // Signalling itself is untouched by mint refusal.
      assert.equal((await s.calls.state(ta, { id: call.id })).state,
        "accepted");
    }
  });

test("authorization: non-party, wrong device, ringing, ended refused",
  async (t) => {
    const { s, ta, tb, tc, ta2, call } = await fixture(t, turnOn(),
      { accept: false });
    // Ringing: callee has not consented, neither party mints.
    await rejects(s.calls.iceServers(ta, { id: call.id }),
      "unavailable");
    await rejects(s.calls.iceServers(tb, { id: call.id }),
      "unavailable");
    await s.calls.accept(tb, { id: call.id });
    // Non-party and caller's other device: indistinguishable refusal.
    await rejects(s.calls.iceServers(tc, { id: call.id }),
      "unavailable");
    await rejects(s.calls.iceServers(ta2, { id: call.id }),
      "unavailable");
    await rejects(s.calls.iceServers(ta, { id: uuid() }),
      "unavailable");
    assert.ok((await s.calls.iceServers(ta, { id: call.id }))
      .iceServers);
    await s.calls.hangup(ta, { id: call.id });
    await rejects(s.calls.iceServers(ta, { id: call.id }),
      "unavailable");
    await rejects(s.calls.iceServers(tb, { id: call.id }),
      "unavailable");
  });

test("per-call mint cap + config snapshot cannot be retargeted",
  async (t) => {
    const cfg = { enabled: true, mode: "lab", urls: [...URLS],
      secret: SECRET };
    const { s, ta, tb, call } = await fixture(t,
      { turnConfig: cfg });
    // Mutating the injected object after wiring changes nothing.
    cfg.urls[0] = "turn:evil.example.com";
    cfg.secret = "attacker-controlled-secret-32-chars-long!!";
    cfg.enabled = false;
    const out = await s.calls.iceServers(ta, { id: call.id });
    assert.deepEqual(out.iceServers[0].urls, URLS);
    assert.equal(verifyTurnCredential({ secret: SECRET,
      username: out.iceServers[0].username,
      credential: out.iceServers[0].credential }), true);
    // Cap: 30 mints per party per call, then rate_limited;
    // the peer's allowance is independent.
    for (let i = 1; i < 30; i++)
      await s.calls.iceServers(ta, { id: call.id });
    await rejects(s.calls.iceServers(ta, { id: call.id }),
      "rate_limited");
    assert.ok((await s.calls.iceServers(tb, { id: call.id }))
      .iceServers);
  });

test("rpc: flag-off uniform unavailable, flag-on round-trip, shape",
  async (t) => {
    const { s, ta, call } = await fixture(t, turnOn());
    const req = (data) => ({ version: 1, op: "call_ice_servers", data });
    const off = rpc(s, featureFlags("b03:on", "lab"));
    assert.equal((await off(ta, req({ id: call.id }))).status, 403);
    assert.equal((await off(ta, req({ id: call.id, x: 1 }))).status,
      403); // no schema oracle while off
    const on = rpc(s,
      featureFlags("b03:on,b37_webrtc_hardening:on", "lab"));
    const ok = await on(ta, req({ id: call.id }));
    assert.equal(ok.status, 200);
    assert.ok(ok.body.result.iceServers[0].credential);
    assert.ok(!JSON.stringify(ok).includes(SECRET));
    // Extra field (e.g. smuggled urls/secret/ttl) refused.
    for (const data of [{ id: call.id, urls: URLS },
      { id: call.id, secret: SECRET }, { id: call.id, ttlSeconds: 3600 },
      {}])
      assert.equal((await on(ta, req(data))).status, 400);
  });
