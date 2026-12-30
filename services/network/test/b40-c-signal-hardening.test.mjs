// B40-C: wire B37-C WebRTC signal validation into the live
// call_signal path, gated by b37_webrtc_hardening (default OFF).
// Flag-off = today's opaque relay byte-identical. Flag-on (exact
// true only, threaded server.mjs -> sessions() -> callService):
// offer/answer/ice payloads must pass validateSignalPayload
// before enqueue, private/loopback host candidates and private
// raddr are refused (no allowPrivateHost env path), invalid
// payloads burn no quota and never reach the peer's poll.
// No media/NAT/TURN is exercised or claimed; TURN minting and
// dispatch stay owner-gated and unexposed.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { featureFlags } from "../flags.mjs";

const FP = Array.from({ length: 32 }, () => "AB").join(":");
const sdp = (type = "offer", extra = []) => [
  "v=0", "o=- 4611733050430602911 2 IN IP4 127.0.0.1", "s=-", "t=0 0",
  "a=group:BUNDLE 0", "m=audio 9 UDP/TLS/RTP/SAVPF 111",
  "c=IN IP4 0.0.0.0", "a=mid:0", "a=ice-ufrag:abcd1234",
  "a=ice-pwd:abcdefghijklmnopqrstuvwx",
  `a=fingerprint:sha-256 ${FP}`,
  type === "offer" ? "a=setup:actpass" : "a=setup:active",
  "a=rtcp-mux", ...extra, "",
].join("\r\n");
const payload = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const offer = payload({ type: "offer", sdp: sdp("offer") });
const answer = payload({ type: "answer", sdp: sdp("answer") });
const relayIce = payload({ candidate:
  "candidate:1 1 udp 16777215 203.0.113.7 3478 typ relay " +
  "raddr 198.51.100.5 rport 51234 generation 0 ufrag abcd1234",
  sdpMid: "0", sdpMLineIndex: 0 });
const privateIce = payload({ candidate:
  "candidate:2 1 udp 2130706431 192.168.1.5 51234 typ host generation 0" });
const privateRaddrIce = payload({ candidate:
  "candidate:1 1 udp 16777215 203.0.113.7 3478 typ relay " +
  "raddr 192.168.1.5 rport 51234 generation 0" });
const opaque = Buffer.from("synthetic-sdp").toString("base64url");

async function fixture(t, options) {
  const db = await testDatabase(t);
  const people = [0, 1].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const [a, b] = people;
  await db.transaction(async (conn) => {
    for (const p of people) {
      await conn.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [p.accountId, p.accountId]);
      await conn.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [p.deviceId, p.accountId]);
    }
    const pair = a.accountId < b.accountId ? [a, b] : [b, a];
    await conn.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
      [pair[0].accountId, pair[1].accountId]);
  });
  const s = sessions(db, Date.now, options);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId,
      deviceId: p.deviceId })).access;
  const [ta, tb] = await Promise.all(people.map(issue));
  const call = await s.calls.invite(ta, { callee: b.accountId });
  await s.calls.accept(tb, { id: call.id });
  return { s, ta, tb, call };
}
const rejects = (fn, code) => assert.rejects(fn, (e) => e.code === code);

test("flag default off everywhere; opt-in lab/staging-ack only", () => {
  for (const mode of ["lab", "staging", "production", "bogus"])
    assert.equal(featureFlags("", mode, true)
      .enabled("b37_webrtc_hardening"), false);
  assert.equal(featureFlags("b37_webrtc_hardening:on", "lab")
    .enabled("b37_webrtc_hardening"), true);
  assert.equal(featureFlags("b37_webrtc_hardening:on", "staging", true)
    .enabled("b37_webrtc_hardening"), true);
  assert.equal(featureFlags("b37_webrtc_hardening:on", "staging", false)
    .enabled("b37_webrtc_hardening"), false);
  assert.equal(featureFlags("b37_webrtc_hardening:on", "production", true)
    .enabled("b37_webrtc_hardening"), false);
});

test("hardening on: valid offer/answer/ice relay, state advances", async (t) => {
  const { s, ta, tb, call } = await fixture(t,
    { webrtcSignalHardening: true });
  assert.equal((await s.calls.signal(ta,
    { id: call.id, kind: "offer", payload: offer })).state, "connecting");
  // Exact lost-response retry still dedupes to the original seq.
  const retry = await s.calls.signal(ta,
    { id: call.id, kind: "offer", payload: offer });
  assert.equal(retry.seq, 1);
  assert.equal((await s.calls.signal(tb,
    { id: call.id, kind: "answer", payload: answer })).state, "connected");
  await s.calls.signal(ta, { id: call.id, kind: "ice", payload: relayIce });
  await s.calls.signal(tb,
    { id: call.id, kind: "ice", payload: payload({ candidate: null }) });
  const seen = await s.calls.signalPoll(tb, { id: call.id });
  assert.deepEqual(seen.signals.map((x) => x.kind), ["offer", "ice"]);
  assert.equal(seen.signals[0].payload, offer);
});

test("hardening on: hostile/malformed payloads refused pre-enqueue", async (t) => {
  const { s, ta, tb, call } = await fixture(t,
    { webrtcSignalHardening: true });
  // Opaque non-JSON (today's relay payload) no longer passes.
  await rejects(s.calls.signal(ta,
    { id: call.id, kind: "offer", payload: opaque }), "invalid_request");
  // SDES / missing fingerprint / wrong-type SDP.
  await rejects(s.calls.signal(ta, { id: call.id, kind: "offer",
    payload: payload({ type: "offer", sdp: sdp("offer",
      ["a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:x"]) }) }),
    "invalid_request");
  await rejects(s.calls.signal(ta,
    { id: call.id, kind: "offer", payload: answer }), "invalid_request");
  // Private host candidate + private raddr: LAN never relayed.
  await rejects(s.calls.signal(ta,
    { id: call.id, kind: "ice", payload: privateIce }), "invalid_request");
  await rejects(s.calls.signal(ta,
    { id: call.id, kind: "ice", payload: privateRaddrIce }),
    "invalid_request");
  // Extra keys smuggled beside a valid candidate.
  await rejects(s.calls.signal(ta, { id: call.id, kind: "ice",
    payload: payload({ candidate: null, url: "https://evil.example" }) }),
    "invalid_request");
  // Nothing enqueued, state untouched, quota unburned: a valid
  // offer still lands as seq 1 and advances to connecting.
  assert.deepEqual((await s.calls.signalPoll(tb, { id: call.id })).signals,
    []);
  const ok = await s.calls.signal(ta,
    { id: call.id, kind: "offer", payload: offer });
  assert.deepEqual([ok.seq, ok.state], [1, "connecting"]);
});

test("hardening off / truthy-non-true: opaque relay unchanged", async (t) => {
  for (const options of [{}, { webrtcSignalHardening: false },
      { webrtcSignalHardening: "true" }, { webrtcSignalHardening: 1 }]) {
    const { s, ta, tb, call } = await fixture(t, options);
    assert.equal((await s.calls.signal(ta,
      { id: call.id, kind: "offer", payload: opaque })).state, "connecting");
    await s.calls.signal(ta,
      { id: call.id, kind: "ice", payload: privateIce });
    const seen = await s.calls.signalPoll(tb, { id: call.id });
    assert.deepEqual(seen.signals.map((x) => x.kind), ["offer", "ice"]);
    await s.calls.hangup(ta, { id: call.id });
  }
});
