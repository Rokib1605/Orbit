// B90-B TURN credential management residuals. Reproduce-first:
// each test names a shape the pre-B90 code minted / validated /
// verified verbatim. Flags/gates unchanged (OFF), 0/56,
// production 48; no coturn deployment, NAT or media claim.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { turnCredentials, verifyTurnCredential } from "../turn.mjs";
import { turnConfigContract, validateIceServers }
  from "../webrtc-signaling.mjs";
import { callService } from "../calls.mjs";

const SECRET = "b90b-test-turn-secret-at-least-32-chars!!";
const NOW = 1_700_000_000_000;
const EXP = Math.floor(NOW / 1000) + 300;
const code = (c) => (e) => e?.code === c;
const mint = (urls, extra = {}) => turnCredentials(
  { urls, secret: SECRET, accountId: "acct-1", now: NOW, ...extra });
const entry = (urls, extra = {}) => ({ urls,
  username: `${EXP}:opaque123`, credential: "a".repeat(28), ...extra });

test("B90-1 transport grammar: turns/stuns are TLS/TCP, stun has no transport", () => {
  // Pre-fix: contradictory URLs minted verbatim -- a client
  // parser either ignores ?transport=udp on a TLS URL or tries
  // UDP against the TLS port; stun/stuns URIs carry no
  // transport parameter at all (RFC 7064/7065).
  for (const url of ["turns:turn.example.com:5349?transport=udp",
    "stuns:stun.example.com:5349?transport=udp",
    "stuns:stun.example.com:5349?transport=tcp",
    "stun:stun.example.com?transport=tcp",
    "stun:stun.example.com?transport=udp"])
    assert.throws(() => mint([url]), code("invalid_request"), url);
  assert.throws(() => turnConfigContract({ enabled: true,
    urls: ["turns:turn.example.com?transport=udp"], secret: SECRET,
    accountId: "acct-1", now: NOW }), code("invalid_request"));
  // Legitimate forms still mint.
  for (const url of ["turn:turn.example.com:3478?transport=udp",
    "turn:turn.example.com:3478?transport=tcp",
    "turns:turn.example.com:5349?transport=tcp",
    "turns:turn.example.com", "stun:stun.example.com",
    "stuns:stun.example.com:5349"])
    assert.ok(mint([url]).iceServers[0].credential, url);
});

test("B90-2 validateIceServers enforces the mint URL grammar + entry shape", () => {
  // Pre-fix: the client-handoff validator checked only the
  // scheme prefix, so bare/garbage/query-smuggled URLs that
  // turn.mjs refuses to mint were blessed for handoff, and
  // smuggled entry fields (credentialType) rode along.
  for (const urls of [["turn:"], ["stun:"], ["turn:999.999.999.999"],
    ["turn:turn.example.com:99999"],
    ["turn:turn.example.com?transport=udp&x=1"],
    ["turn:user:pass@turn.example.com"],
    ["turns:turn.example.com?transport=udp"],
    ["turn:a..b.example.com"]])
    assert.throws(() => validateIceServers([entry(urls)], { now: NOW }),
      code("invalid_request"), urls[0]);
  assert.throws(() => validateIceServers(
    [entry(["turn:turn.example.com"], { credentialType: "oauth" })],
    { now: NOW }), code("invalid_request"));
  assert.throws(() => validateIceServers(
    [{ urls: ["stun:stun.example.com"], credentialType: "oauth" }],
    { now: NOW }), code("invalid_request"));
  // Minted shape + plain stun entry still validate.
  assert.equal(validateIceServers(mint(
    ["turn:turn.example.com:3478?transport=udp",
     "turns:turn.example.com:5349?transport=tcp"]).iceServers,
    { now: NOW }).ok, true);
  assert.equal(validateIceServers(
    [{ urls: ["stun:stun.example.com:3478"] }], { now: NOW }).ok, true);
});

test("B90-3 canonical duplicate ICE urls refused (mint + validate)", () => {
  // Pre-fix: B50 refused exact duplicates, but the same relay
  // spelled with host case / default port / default transport /
  // leading-zero port / expanded IPv6 minted and validated as
  // distinct entries, wasting the bounded url slots.
  for (const urls of [
    ["turn:EXAMPLE.com", "turn:example.com"],
    ["turn:example.com", "turn:example.com:3478"],
    ["turn:example.com", "turn:example.com:3478?transport=udp"],
    ["turns:example.com", "turns:example.com:5349?transport=tcp"],
    ["turn:[0:0:0:0:0:0:0:1]", "turn:[::1]"],
    ["turn:[::ffff:127.0.0.1]", "turn:[::ffff:7f00:1]"]])
    assert.throws(() => mint(urls), code("invalid_request"),
      urls.join(" + "));
  // Leading-zero port is non-canonical even alone (lenient
  // parsers have read such ports as octal).
  assert.throws(() => mint(["turn:example.com:03478"]),
    code("invalid_request"));
  // Duplicates across entries, not just within one entry.
  assert.throws(() => validateIceServers(
    [entry(["turn:relay.example.com"]),
     entry(["turn:RELAY.example.com:3478"])], { now: NOW }),
    code("invalid_request"));
  // Genuinely distinct relays/transports still mint.
  assert.ok(mint(["turn:example.com:3478?transport=udp",
    "turn:example.com:3478?transport=tcp",
    "turns:example.com:5349?transport=tcp",
    "stun:example.com:3478"]).iceServers[0].credential);
});

test("B90-4 invalid punycode A-labels refused, valid IDN mints", () => {
  // Pre-fix: any xn-- label passed DNS-label shape, so
  // credentials were minted for hosts no resolver can resolve
  // (the AM6 unusable-URL class, IDN spelling).
  for (const url of ["turn:xn--a.example.com",
    "turn:xn--999999999.example.com",
    "turn:xn--bcher-.example.com"])
    assert.throws(() => mint([url]), code("invalid_request"), url);
  assert.ok(mint(["turn:xn--bcher-kva.example"])
    .iceServers[0].credential);
  assert.ok(mint(["turn:turn.example.com"]).iceServers[0].credential);
});

test("B90-5 leading-zero expiry username refused; expiry boundary exact", () => {
  // Pre-fix: "0<expiry>:opaque" -- a spelling minting never
  // produces -- verified (HMAC over the exact string) and
  // validated, so two username spellings named one expiry
  // across parsers (coturn numeric vs string-keyed caches).
  const username = `0${EXP}:opaque123`;
  const credential = createHmac("sha1", SECRET).update(username)
    .digest("base64");
  assert.equal(verifyTurnCredential(
    { secret: SECRET, username, credential, now: NOW }), false);
  assert.throws(() => validateIceServers(
    [entry(["turn:turn.example.com"], { username })], { now: NOW }),
    code("unavailable"));
  // Boundary regression: expiry == now is expired, 1 ms
  // before expiry still verifies.
  const minted = mint(["turn:turn.example.com"], { ttlSeconds: 60 });
  const { username: u, credential: c } = minted.iceServers[0];
  const expiryMs = Number(u.split(":")[0]) * 1000;
  assert.equal(verifyTurnCredential(
    { secret: SECRET, username: u, credential: c, now: expiryMs }),
    false);
  assert.equal(verifyTurnCredential(
    { secret: SECRET, username: u, credential: c, now: expiryMs - 1 }),
    true);
});

test("B90-6 secret with control chars / edge whitespace refused", () => {
  // Pre-fix: a secret carrying a newline (or edge spaces from
  // a config-file copy) passed the length check; coturn's
  // config parser reads a different secret than the HMAC key
  // here, so every minted credential was unverifiable there.
  for (const secret of [`${SECRET}\n`, ` ${SECRET}`, `${SECRET} `,
    `${SECRET.slice(0, 20)}\n${SECRET.slice(20)}`,
    `${SECRET}\0`]) {
    assert.throws(() => mint(["turn:turn.example.com"], { secret }),
      code("unavailable"), JSON.stringify(secret.slice(-4)));
    const username = `${EXP}:opaque123`;
    const credential = createHmac("sha1", secret).update(username)
      .digest("base64");
    assert.equal(verifyTurnCredential(
      { secret, username, credential, now: NOW }), false);
  }
  assert.ok(mint(["turn:turn.example.com"]).iceServers[0].credential);
});

test("B90-7 device move does not reset the per-party mint cap", async () => {
  // Pre-fix: moveDevice deleted the mint ledger, so the
  // documented 30 mints/party/call cap reset on every device
  // handover -- repeated handovers farmed relay credentials
  // past the cap within one call.
  const uuid = (n) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const people = { tokA: { accountId: uuid(1), deviceId: uuid(3) },
    tokB: { accountId: uuid(2), deviceId: uuid(4) },
    tokA2: { accountId: uuid(1), deviceId: uuid(5) } };
  const db = { transaction: async (fn) => fn(
    { query: async () => ({ rows: [{ ok: 1 }] }) }) };
  const svc = callService(db, async (_db, access) => people[access],
    () => NOW, { turn: { enabled: true, mode: "lab",
      urls: ["turn:turn.example.com:3478?transport=udp"],
      secret: SECRET } });
  const call = await svc.invite("tokA", { callee: uuid(2) });
  await svc.accept("tokB", { id: call.id });
  for (let i = 0; i < 30; i++)
    await svc.iceServers("tokA", { id: call.id });
  await assert.rejects(svc.iceServers("tokA", { id: call.id }),
    code("rate_limited"));
  assert.equal(svc.moveDevice(uuid(1), call.id, uuid(3), uuid(5)),
    true);
  // Same party, new device: cap is per party per call, not
  // per device -- still rate_limited. Peer allowance intact.
  await assert.rejects(svc.iceServers("tokA2", { id: call.id }),
    code("rate_limited"));
  assert.ok((await svc.iceServers("tokB", { id: call.id }))
    .iceServers);
});
