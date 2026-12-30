// P01 synthetic tests: trusted-proxy source attribution.
// No network, no real tenant; all addresses are documentation /
// loopback ranges. Spoof cases are the point of this file.
import assert from "node:assert/strict";
import test from "node:test";
import {
  attributeSource, normalizeIp, parseTrustedProxies, stripForwardedHeaders,
} from "../source-attribution.mjs";

const TRUSTED = parseTrustedProxies("127.0.0.1,::1");
const req = (remoteAddress, headers = {}) => ({ remoteAddress, headers });

test("no trusted proxies configured: socket peer is the source (current overlay behaviour)", () => {
  assert.deepEqual(
    attributeSource(req("127.0.0.1", { "x-forwarded-for": "203.0.113.9" }), ""),
    { source: "127.0.0.1", via: "socket", forwardedIgnored: true });
  assert.deepEqual(attributeSource(req("203.0.113.9"), undefined),
    { source: "203.0.113.9", via: "socket", forwardedIgnored: false });
});

test("SPOOF: direct client XFF from untrusted peer is ignored", () => {
  // Attacker reaches the app directly (or edge failed to strip)
  // and rotates XFF to dodge per-source caps: bucket must not move.
  for (const xff of ["198.51.100.1", "198.51.100.2", "10.0.0.1, 198.51.100.3"])
    assert.deepEqual(
      attributeSource(req("203.0.113.66", { "x-forwarded-for": xff }), TRUSTED),
      { source: "203.0.113.66", via: "socket", forwardedIgnored: true });
});

test("SPOOF: Forwarded / X-Real-IP never honoured, even from trusted peer", () => {
  for (const headers of [
    { forwarded: "for=198.51.100.1" },
    { "x-real-ip": "198.51.100.1" },
    { "cf-connecting-ip": "198.51.100.1" },
  ])
    assert.equal(attributeSource(req("127.0.0.1", headers), TRUSTED).source,
      "127.0.0.1");
});

test("trusted peer: single forwarded client is the source", () => {
  assert.deepEqual(
    attributeSource(req("127.0.0.1", { "x-forwarded-for": "203.0.113.9" }), TRUSTED),
    { source: "203.0.113.9", via: "forwarded", forwardedIgnored: false });
});

test("trusted peer: spoofed prefix left of real client is ignored (edge appends)", () => {
  // Client sent XFF "198.51.100.1"; edge appended real peer
  // 203.0.113.9; second proxy hop appended 127.0.0.1.
  assert.equal(attributeSource(req("127.0.0.1",
    { "x-forwarded-for": "198.51.100.1, 203.0.113.9, 127.0.0.1" }), TRUSTED).source,
    "203.0.113.9");
});

test("trusted peer: multi-hop trusted chain walks to first untrusted", () => {
  const trusted = parseTrustedProxies(["127.0.0.1", "10.0.0.2", "10.0.0.3"]);
  assert.equal(attributeSource(req("10.0.0.3",
    { "x-forwarded-for": "203.0.113.9, 10.0.0.2, 10.0.0.3" }), trusted).source,
    "203.0.113.9");
  // All entries trusted: leftmost edge-asserted origin wins.
  assert.equal(attributeSource(req("10.0.0.3",
    { "x-forwarded-for": "10.0.0.2, 10.0.0.3" }), trusted).source, "10.0.0.2");
});

test("trusted peer: malformed chain falls back to peer bucket, never partial parse", () => {
  for (const xff of [
    "unknown", "203.0.113.9:443", "[2001:db8::1]", "010.0.0.1",
    "203.0.113.9, junk", "junk, 203.0.113.9", "203.0.113.9,,10.0.0.1",
    "fe80::1%eth0", "203.0.113.999", "0x7f.0.0.1",
    Array(9).fill("203.0.113.9").join(","), // over-long chain
  ])
    assert.deepEqual(
      attributeSource(req("127.0.0.1", { "x-forwarded-for": xff }), TRUSTED),
      { source: "127.0.0.1", via: "socket", forwardedIgnored: true }, xff);
});

test("trusted peer: absent/empty XFF is the peer bucket", () => {
  for (const headers of [{}, { "x-forwarded-for": "" }, { "x-forwarded-for": "  " }])
    assert.deepEqual(attributeSource(req("127.0.0.1", headers), TRUSTED),
      { source: "127.0.0.1", via: "socket", forwardedIgnored: false });
});

test("IPv6 client and IPv4-mapped peer/config forms normalise together", () => {
  assert.equal(attributeSource(req("::ffff:127.0.0.1",
    { "x-forwarded-for": "2001:DB8::42" }), TRUSTED).source, "2001:db8::42");
  assert.equal(attributeSource(req("::1",
    { "x-forwarded-for": "::ffff:203.0.113.9" }), TRUSTED).source, "203.0.113.9");
  assert.equal(normalizeIp("::ffff:127.0.0.1"), "127.0.0.1");
  assert.equal(normalizeIp("127.1"), null);
  assert.equal(normalizeIp(42), null);
});

test("unknown/garbage socket peer cannot claim forwarded source", () => {
  for (const peer of [undefined, null, "", "not-an-ip", 42])
    assert.deepEqual(attributeSource(req(peer,
      { "x-forwarded-for": "203.0.113.9" }), TRUSTED),
      { source: "unknown", via: "socket", forwardedIgnored: true });
});

test("repeated header (array form) is one chain; case-variant key accepted", () => {
  assert.equal(attributeSource(req("127.0.0.1",
    { "x-forwarded-for": ["198.51.100.1", "203.0.113.9"] }), TRUSTED).source,
    "203.0.113.9");
  assert.equal(attributeSource(req("127.0.0.1",
    { "X-Forwarded-For": "203.0.113.9" }), TRUSTED).source, "203.0.113.9");
});

test("config parsing: empty trusts nobody, invalid entry throws (fail startup)", () => {
  assert.equal(parseTrustedProxies("").size, 0);
  assert.equal(parseTrustedProxies(undefined).size, 0);
  assert.deepEqual([...parseTrustedProxies(" 127.0.0.1 , ::1 ")],
    ["127.0.0.1", "::1"]);
  for (const bad of ["127.0.0.1,junk", "10.0.0.0/8", "localhost", 42, ["::ffff:zz"]])
    assert.throws(() => parseTrustedProxies(bad), /trusted_proxies_config_invalid/);
});

test("stripForwardedHeaders removes every forwarded-identity header only", () => {
  assert.deepEqual(stripForwardedHeaders({
    "x-forwarded-for": "1.2.3.4", Forwarded: "for=1.2.3.4",
    "x-real-ip": "1.2.3.4", "cf-connecting-ip": "1.2.3.4",
    "content-type": "application/json", authorization: "Bearer x",
  }), { "content-type": "application/json", authorization: "Bearer x" });
  assert.deepEqual(stripForwardedHeaders(null), {});
});
