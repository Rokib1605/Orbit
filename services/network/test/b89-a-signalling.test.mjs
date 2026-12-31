// B89-A: WebRTC signalling hardening, reproduce-first.
// DTLS-SRTP transport validation only; no media/E2EE claim.
// Flags/gates stay OFF by default; hardening-off opaque relay
// must remain byte-identical (pinned in the last test).
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { validateSdp, validateSignalPayload }
  from "../webrtc-signaling.mjs";

const FP = Array(32).fill("AB").join(":");
const FP2 = Array(32).fill("CD").join(":");
const sdp = (type = "offer", extra = [], m =
  "m=audio 9 UDP/TLS/RTP/SAVPF 111", ufrag = "abcd1234", fp = FP) => [
  "v=0", "o=- 4611733050430602911 2 IN IP4 127.0.0.1", "s=-", "t=0 0",
  "a=group:BUNDLE 0", m, "c=IN IP4 0.0.0.0", "a=mid:0",
  `a=ice-ufrag:${ufrag}`, "a=ice-pwd:abcdefghijklmnopqrstuvwx",
  `a=fingerprint:sha-256 ${fp}`,
  type === "offer" ? "a=setup:actpass" : "a=setup:active",
  "a=rtcp-mux", ...extra, "",
].join("\r\n");
const payload = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const bad = (fn) => assert.throws(fn, (e) => e.code === "invalid_request");
const relay = (ufrag = "abcd1234") =>
  "candidate:1 1 udp 16777215 203.0.113.7 3478 typ relay " +
  `raddr 198.51.100.5 rport 51234 generation 0 ufrag ${ufrag}`;

test("sdp: identity/free-form lines do not relay", () => {
  // i=/e=/p= session lines carried name/email/phone verbatim.
  bad(() => validateSdp({ type: "offer", sdp: sdp().replace("s=-",
    "s=-\r\ni=John home\r\ne=john@example.com\r\np=+8801700000000") }));
  // Unknown attributes were an unbounded free-form channel.
  bad(() => validateSdp({ type: "offer",
    sdp: sdp("offer", ["a=x-note:meet-at-my-house"]) }));
  // cname/msid values with hostname-shaped identifiers leaked.
  bad(() => validateSdp({ type: "offer", sdp: sdp("offer",
    ["a=ssrc:123 cname:Johns-Phone.local"]) }));
  bad(() => validateSdp({ type: "offer", sdp: sdp("offer",
    ["a=msid:stream1 john@example.com"]) }));
  // Bounded token forms (real client shape) still pass.
  assert.equal(validateSdp({ type: "offer", sdp: sdp("offer",
    ["a=msid:stream1 track1", "a=ssrc:123 cname:AbC123xYz",
     "a=ssrc-group:FID 123 124"]) }).media.length, 1);
});

test("sdp: m-section proto/format and codec binding", () => {
  // application over RTP / audio over SCTP: proto not bound to kind.
  bad(() => validateSdp({ type: "offer",
    sdp: sdp("offer", [], "m=application 9 UDP/TLS/RTP/SAVPF 111") }));
  bad(() => validateSdp({ type: "offer",
    sdp: sdp("offer", [], "m=audio 9 UDP/DTLS/SCTP webrtc-datachannel") }));
  // No formats / bogus + duplicate payload types.
  bad(() => validateSdp({ type: "offer",
    sdp: sdp("offer", [], "m=audio 9 UDP/TLS/RTP/SAVPF") }));
  bad(() => validateSdp({ type: "offer", sdp: sdp("offer", [],
    "m=audio 9 UDP/TLS/RTP/SAVPF 99999 abc 111 111") }));
  // rtpmap/fmtp for payload types not in the section, and a
  // duplicate rtpmap redefining one PT as another codec.
  bad(() => validateSdp({ type: "offer",
    sdp: sdp("offer", ["a=rtpmap:126 opus/48000/2"]) }));
  bad(() => validateSdp({ type: "offer", sdp: sdp("offer",
    ["a=rtpmap:111 opus/48000/2", "a=rtpmap:111 PCMU/8000"]) }));
  bad(() => validateSdp({ type: "offer",
    sdp: sdp("offer", ["a=fmtp:99 minptime=10"]) }));
  bad(() => validateSdp({ type: "offer",
    sdp: sdp("offer", ["a=rtpmap:111 opus/0/2"]) }));
  assert.equal(validateSdp({ type: "offer", sdp: sdp("offer",
    ["a=rtpmap:111 opus/48000/2", "a=fmtp:111 minptime=10;useinbandfec=1",
     "a=rtcp-fb:111 transport-cc"]) }).media.length, 1);
});

test("sdp: direction/extmap/ice-options/bundle ambiguity", () => {
  bad(() => validateSdp({ type: "offer", sdp: sdp("offer",
    ["a=sendonly", "a=recvonly", "a=inactive"]) }));
  bad(() => validateSdp({ type: "offer", sdp: sdp("offer",
    ["a=extmap:1 urn:ietf:params:rtp-hdrext:ssrc-audio-level",
     "a=extmap:1 urn:ietf:params:rtp-hdrext:toffset"]) }));
  bad(() => validateSdp({ type: "offer",
    sdp: sdp("offer", ["a=ice-options:evil-token"]) }));
  // bundle-only with a live port (port 0 already refused) and a
  // second BUNDLE group line are both ambiguous.
  bad(() => validateSdp({ type: "offer",
    sdp: sdp("offer", ["a=bundle-only"]) }));
  bad(() => validateSdp({ type: "offer",
    sdp: sdp("offer", ["a=group:BUNDLE 0"]) }));
  assert.equal(validateSdp({ type: "offer", sdp: sdp("offer",
    ["a=sendrecv", "a=ice-options:trickle",
     "a=extmap:1 urn:ietf:params:rtp-hdrext:ssrc-audio-level"])
  }).media.length, 1);
});

test("sdp: sctp attributes bound to application sections", () => {
  bad(() => validateSdp({ type: "offer", sdp: sdp("offer",
    ["a=sctp-port:5000", "a=max-message-size:262144"]) })); // on audio
  const app = (extra) => sdp("offer", extra,
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel");
  bad(() => validateSdp({ type: "offer", sdp: app([]) })); // no sctp-port
  bad(() => validateSdp({ type: "offer", sdp: app(
    ["a=sctp-port:5000", "a=sctp-port:5001"]) }));
  bad(() => validateSdp({ type: "offer", sdp: app(
    ["a=sctp-port:5000", "a=max-message-size:999999999"]) }));
  assert.equal(validateSdp({ type: "offer", sdp: app(
    ["a=sctp-port:5000", "a=max-message-size:262144"]) }).media[0],
    "application");
});

test("sdp: embedded candidate + section structure binding", () => {
  // Candidate ufrag disagreeing with the SDP ufrag.
  bad(() => validateSdp({ type: "offer",
    sdp: sdp("offer", [`a=${relay("ZZZZ9999")}`]) }));
  // RTCP component candidate despite a=rtcp-mux.
  bad(() => validateSdp({ type: "offer", sdp: sdp("offer",
    ["a=candidate:1 2 udp 16777215 203.0.113.7 3478 typ relay " +
     "raddr 198.51.100.5 rport 51234"]) }));
  // Session line smuggled inside the media section.
  bad(() => validateSdp({ type: "offer", sdp: sdp()
    .replace("t=0 0\r\n", "").replace("a=rtcp-mux", "t=0 0\r\na=rtcp-mux") }));
  // Duplicate c= in one section; hostname c= even with private opt-in.
  bad(() => validateSdp({ type: "offer",
    sdp: sdp("offer", ["c=IN IP4 203.0.113.9"]) }));
  assert.throws(() => validateSdp({ type: "offer",
    sdp: sdp().replace("c=IN IP4 0.0.0.0", "c=IN IP4 phone.local") },
    { allowPrivateHost: true }), (e) => e.code === "invalid_request");
  assert.equal(validateSdp({ type: "offer",
    sdp: sdp("offer", [`a=${relay()}`, "a=end-of-candidates"])
  }).candidateCount, 1);
});

test("ice payload: empty mid, a= prefix, ufrag fragment mismatch", () => {
  bad(() => validateSignalPayload("ice",
    payload({ candidate: relay(), sdpMid: "" })));
  bad(() => validateSignalPayload("ice",
    payload({ candidate: `a=${relay()}`, sdpMid: "0" })));
  bad(() => validateSignalPayload("ice", payload(
    { candidate: relay(), sdpMid: "0", usernameFragment: "ZZZZ9999" })));
  assert.equal(validateSignalPayload("ice", payload(
    { candidate: relay(), sdpMid: "0", usernameFragment: "abcd1234" })
  ).endOfCandidates, false);
});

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
const offer = payload({ type: "offer", sdp: sdp("offer") });
const offer2 = payload({ type: "offer",
  sdp: sdp("offer", [], undefined, "wxyz9876", FP2) });
const answer = payload({ type: "answer",
  sdp: sdp("answer", [], undefined, "wxyz9876", FP2) });

test("calls hardening: answer needs offer; no renegotiation SDP", async (t) => {
  const { s, ta, tb, call } = await fixture(t,
    { webrtcSignalHardening: true });
  // Answer before any offer was enqueued and delivered first.
  await rejects(s.calls.signal(tb,
    { id: call.id, kind: "answer", payload: answer }), "invalid_request");
  await s.calls.signal(ta, { id: call.id, kind: "offer", payload: offer });
  // Distinct second offer (renegotiation/ICE-restart shape) was
  // enqueued while server state tracked no renegotiation.
  await rejects(s.calls.signal(ta,
    { id: call.id, kind: "offer", payload: offer2 }), "invalid_request");
  // Exact retry still dedupes.
  assert.equal((await s.calls.signal(ta,
    { id: call.id, kind: "offer", payload: offer })).seq, 1);
  await s.calls.signal(tb, { id: call.id, kind: "answer", payload: answer });
  const answer2 = payload({ type: "answer",
    sdp: sdp("answer", [], undefined, "zzzz1111", FP) });
  await rejects(s.calls.signal(tb,
    { id: call.id, kind: "answer", payload: answer2 }), "invalid_request");
  const seen = await s.calls.signalPoll(tb, { id: call.id });
  assert.deepEqual(seen.signals.map((x) => x.kind), ["offer"]);
});

test("calls hardening: ICE ufrag binding + end-of-candidates", async (t) => {
  const { s, ta, tb, call } = await fixture(t,
    { webrtcSignalHardening: true });
  await s.calls.signal(ta, { id: call.id, kind: "offer", payload: offer });
  await s.calls.signal(tb, { id: call.id, kind: "answer", payload: answer });
  // ICE whose ufrag is not the sender's SDP ufrag.
  await rejects(s.calls.signal(ta, { id: call.id, kind: "ice",
    payload: payload({ candidate: relay("ZZZZ9999"), sdpMid: "0" }) }),
    "invalid_request");
  await s.calls.signal(ta, { id: call.id, kind: "ice",
    payload: payload({ candidate: relay(), sdpMid: "0" }) });
  await s.calls.signal(ta, { id: call.id, kind: "ice",
    payload: payload({ candidate: null, sdpMid: "0" }) });
  // Trickle after end-of-candidates, and a duplicate EOC.
  await rejects(s.calls.signal(ta, { id: call.id, kind: "ice",
    payload: payload({ candidate: relay(), sdpMid: "0" }) }),
    "invalid_request");
  await rejects(s.calls.signal(ta, { id: call.id, kind: "ice",
    payload: payload({ candidate: null, sdpMid: "0" }) }),
    "invalid_request");
});

test("hardening off: opaque relay unchanged incl. order", async (t) => {
  const { s, ta, tb, call } = await fixture(t, {});
  const opaque = Buffer.from("synthetic-sdp").toString("base64url");
  // Answer-before-offer remains today's opaque behaviour off-flag.
  await s.calls.signal(tb, { id: call.id, kind: "answer", payload: opaque });
  await s.calls.signal(ta, { id: call.id, kind: "offer", payload: opaque });
  const seen = await s.calls.signalPoll(tb, { id: call.id });
  assert.deepEqual(seen.signals.map((x) => x.kind), ["offer"]);
});
