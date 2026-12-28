// B24-B adversarial AT1-AT6. Synthetic/plaintext-labelled only.
import test from "node:test";
import assert from "node:assert/strict";
import { scrubString } from "../log-redaction.mjs";
import { stripForwardedHeaders } from "../source-attribution.mjs";
import { syntheticPushProvider } from "../notifications.mjs";
import { turnCredentials } from "../turn.mjs";
import { createBucketLimiter } from "../http.mjs";
import { postgres } from "../database.mjs";

test("AT1 log scrubber redacts content/PII field names in free text", () => {
  // AR6 redacted these keys in objects, but the free-text KV
  // scrubber never learned them: short values leaked verbatim.
  const out = scrubString(
    "name: JohnSecret title: SecretMeetup location: DhakaHome " +
    "phone: 01712345678 options: YesNo alias: MyAlias " +
    "https://x.invalid/cb?title=SecretMeetup&phone=01712345678");
  for (const leaked of ["JohnSecret", "SecretMeetup", "DhakaHome",
    "01712345678", "YesNo", "MyAlias"])
    assert.ok(!out.includes(leaked), leaked + " leaked: " + out);
  assert.ok(scrubString("status: ok count: 3").includes("ok"));
});

test("AT2 stripForwardedHeaders strips underscore/whitespace variants", () => {
  // Downstream proxies/frameworks normalise "_" to "-" and trim
  // header names; the variants survived stripping verbatim.
  const out = stripForwardedHeaders({
    "x_forwarded_for": "203.0.113.9",
    "x-forwarded-for ": "203.0.113.10",
    " X-Real-IP": "203.0.113.11",
    "cf_connecting_ip": "203.0.113.12",
    host: "h",
  });
  assert.deepEqual(out, { host: "h" });
});

test("AT3 synthetic push provider validates expiredDevices shape", async () => {
  // A bare string iterated per character: device "d" was
  // "expired" and the intended device was not.
  assert.throws(() => syntheticPushProvider({ expiredDevices: "device-1" }));
  assert.throws(() => syntheticPushProvider({ expiredDevices: [42] }));
  assert.throws(() => syntheticPushProvider(
    { expiredDevices: Array(10001).fill("d") }));
  assert.throws(() => syntheticPushProvider(null));
  const p = syntheticPushProvider({ expiredDevices: ["device-1"] });
  const msg = { dedupKey: "k", kind: "message", provider: "fcm" };
  assert.deepEqual(await p.send({ ...msg, deviceId: "d" }), { ok: true });
  assert.deepEqual(await p.send({ ...msg, deviceId: "device-1" }),
    { expired: true });
});

test("AT4 TURN mint does not alias the caller's urls array", () => {
  // Mutating the input after minting rewrote the validated ICE
  // urls handed to clients (unvalidated TURN server injected).
  const urls = ["turn:example.org:3478"];
  const minted = turnCredentials({ urls, secret: "s".repeat(40),
    accountId: "a1", now: Date.UTC(2026, 0, 1) });
  urls.push("turn:evil.example.org:3478");
  urls[0] = "turn:evil.example.org:3478";
  assert.deepEqual(minted.iceServers[0].urls,
    ["turn:example.org:3478"]);
});

test("AT5 bucket limiter refuses unbounded retained keys", () => {
  // maxKeys bounds count, not bytes: 10000 x 100k-char keys
  // retained ~1 GB inside one window.
  const limiter = createBucketLimiter({ maxKeys: 10, windowMs: 60000,
    now: () => 1000 });
  assert.equal(limiter.allowed("k".repeat(100000), 1), false);
  assert.equal(limiter.size(), 0);
  assert.equal(limiter.allowed("tok:" + "a".repeat(43), 1), true);
  assert.equal(limiter.size(), 1);
});

test("AT6 postgres() refuses query/fragment overrides of the reviewed URL", async () => {
  // config.mjs allowlists DATABASE_URL params, but postgres()
  // itself accepted ?host=/?options=/?sslmode=disable, so any
  // direct caller connected to/as something unreviewed.
  for (const bad of [
    "postgres://u:p@127.0.0.1:5432/db?host=evil.example",
    "postgres://u:p@127.0.0.1:5432/db?options=-c%20search_path%3Devil",
    "postgres://u:p@127.0.0.1:5432/db?sslmode=verify-full&sslmode=disable",
    "postgres://u:p@127.0.0.1:5432/db#frag",
    "postgres://u:p@127.0.0.1:0/db",
    "postgres:///db",
    "postgres://u:p@127.0.0.1:5432/",
  ]) assert.throws(() => postgres(bad), /connection/i, bad);
  const db = postgres(
    "postgres://u:p@127.0.0.1:54329/adda_staging?sslmode=disable");
  await db.close();
});
