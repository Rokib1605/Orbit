// prod-next3-a merge interactions: P01 wiring re-verified on the
// rev20 union tree. Pins that neither side regressed the other:
// rev20 config/flags/enrollment hardening survives the P01 edits,
// P01 semantics (trust nobody unset, redaction allowlist,
// oidc_ceremony off) hold on rev20 files. Synthetic/unit only;
// discovery timeout/breaker/code-not-burned live in
// p01-wiring + p01-discovery-guard on this same tree.
import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig, logLine } from "../config.mjs";
import { featureFlags } from "../flags.mjs";
import { attributeSource } from "../source-attribution.mjs";

const production = {
  ADDA_MODE: "production", ADDA_IDP: "zitadel",
  ADDA_APP_LINK_HOST: "app.synthetic.adda-sec02-synthetic.com",
  OIDC_ISSUER: "https://id.synthetic.adda-sec02-synthetic.com",
  OIDC_CLIENT_ID: "cid",
  OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123" /* B65-B realistic fixture */,
  OIDC_REDIRECT_URI: "https://app.synthetic.adda-sec02-synthetic.com/cb",
  DATABASE_URL: "postgres://u:p@db.synthetic.adda-sec02-synthetic.com:5432/" +
    "adda?sslmode=verify-full",
};

test("merge: trusted proxies unset/empty = trust nobody, invalid refuses", () => {
  assert.deepEqual([...loadConfig({}).trustedProxies], []);
  assert.deepEqual(
    [...loadConfig({ ADDA_TRUSTED_PROXIES: "" }).trustedProxies], []);
  assert.deepEqual(
    [...loadConfig({ ADDA_TRUSTED_PROXIES: "127.0.0.1, ::1" })
      .trustedProxies].sort(),
    ["127.0.0.1", "::1"]);
  for (const bad of ["127.0.0.0/8", "proxy.example", "127.0.0.1,,bogus"])
    assert.throws(() => loadConfig({ ADDA_TRUSTED_PROXIES: bad }),
      /ADDA_TRUSTED_PROXIES/, bad);
  // Non-enumerable like databaseUrl: never in JSON/log dumps.
  assert.ok(!JSON.stringify(loadConfig(
    { ADDA_TRUSTED_PROXIES: "127.0.0.1" })).includes("trustedProxies"));
});

test("merge: rev20 config hardening intact alongside P01", () => {
  // Ambient PG fall-throughs (rev20) still refused.
  for (const k of ["PGAPPNAME", "PGSSLNEGOTIATION",
      "PGHOSTADDR", "PGSSLROOTCERT"])
    assert.throws(() => loadConfig(
      { ...production, [k]: "spoof" }), new RegExp(k), k);
  // Encoded host/user/db + param values (rev18-20) still refused,
  // also when trusted proxies are configured (no interaction).
  for (const url of [
    "postgres://u:p@db.synthetic.adda-sec02-synthetic.com:5432/" +
      "adda%00evil?sslmode=verify-full",
    "postgres://admin%00x:p@db.synthetic.adda-sec02-synthetic.com:5432/" +
      "adda?sslmode=verify-full",
    "postgres://u:p@db.example%2Fevil.example:5432/" +
      "adda?sslmode=verify-full",
    production.DATABASE_URL + "&sslnegotiation=bogus",
  ])
    assert.throws(() => loadConfig({ ...production,
      DATABASE_URL: url, ADDA_TRUSTED_PROXIES: "127.0.0.1" }),
      /DATABASE_URL/, url);
  // p3_* + oidc_ceremony synthetic-only (rev20) still refused in
  // production; reviewed production shape still validates.
  assert.throws(() => loadConfig(
    { ...production, ADDA_FLAGS: "p3_vault:on" }), /p3_vault/);
  assert.throws(() => loadConfig(
    { ...production, ADDA_FLAGS: "oidc_ceremony:on" }), /oidc_ceremony/);
  loadConfig({ ...production, ADDA_TRUSTED_PROXIES: "127.0.0.1" });
});

test("merge: oidc_ceremony default off on rev20 flags", () => {
  for (const mode of ["lab", "staging", "production"])
    assert.equal(featureFlags("", mode, false)
      .enabled("oidc_ceremony"), false, mode);
  assert.equal(featureFlags("oidc_ceremony:on", "production", true)
    .enabled("oidc_ceremony"), false);
  assert.equal(featureFlags("oidc_ceremony:on", "staging", false)
    .enabled("oidc_ceremony"), false);
});

test("merge: attributed source satisfies rev20 enrollment source rule", () => {
  // rev20 enrollment.begin refuses sources outside printable
  // ASCII/no-space, length 1..128. Every attributeSource output
  // (socket, forwarded, malformed fallback, unknown) must pass,
  // or wiring would break ceremony begin on the union tree.
  const trusted = new Set(["127.0.0.1", "::1"]);
  const cases = [
    [{ remoteAddress: "127.0.0.1", headers: {} }, trusted],
    [{ remoteAddress: "::ffff:127.0.0.1",
       headers: { "x-forwarded-for": "203.0.113.7" } }, trusted],
    [{ remoteAddress: "::1",
       headers: { "x-forwarded-for": "2001:db8::1, ::1" } }, trusted],
    [{ remoteAddress: "127.0.0.1",
       headers: { "x-forwarded-for": "bogus entry" } }, trusted],
    [{ remoteAddress: undefined, headers: {} }, trusted],
    [{ remoteAddress: "198.51.100.9",
       headers: { "x-forwarded-for": "203.0.113.7" } }, new Set()],
  ];
  for (const [req, set] of cases) {
    const { source } = attributeSource(req, set);
    assert.match(source, /^[!-~]+$/, source);
    assert.ok(source.length >= 1 && source.length <= 128, source);
  }
  // Untrusted peer: forwarded value never becomes the source.
  assert.equal(attributeSource(cases[5][0], cases[5][1]).source,
    "198.51.100.9");
});

test("merge: logLine redaction allowlist on rev20 config", () => {
  const line = logLine("error", "ceremony_failed", {
    op: "finish", code: "auth-code-value",
    error_code: "discovery_unavailable", status: 500, count: 3,
    token: "t".repeat(43), sub: "subject-1",
    callback: "https://app.example/cb?code=auth-code-value&state=s",
  });
  const parsed = JSON.parse(line);
  assert.equal(parsed.error_code, "discovery_unavailable");
  assert.equal(parsed.op, "finish");
  assert.ok(!("code" in parsed) && !("token" in parsed) &&
    !("sub" in parsed) && !("callback" in parsed));
  assert.ok(!line.includes("auth-code-value"));
  // level/event pinned to safe shapes.
  const pinned = JSON.parse(logLine("bogus level!", "Bad Event!", {}));
  assert.equal(pinned.level, "info");
  assert.equal(pinned.event, "invalid_event");
});
