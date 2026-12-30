// REV-12 adversarial (piece B): adjacent seams to REV-11's
// truthiness/default fixes — env type/null coercion, flag-token
// coercion, numeric parsing, URL/issuer hostname aliases,
// DATABASE_URL parser differential, synthetic-store and
// MLS-retention dry-run gating. Embedded/unit only; flags off;
// no production/crypto/auth/capacity claim.
import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig, workerTickMs } from "../config.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { syntheticObjectStore } from "../object-store.mjs";
import { pruneMlsRetention } from "../mls.mjs";
import { enrollment } from "../enrollment.mjs";
import { provider } from "../../identity/provider.mjs";

const deployedEnv = (extra = {}) => ({
  ADDA_MODE: "production",
  DATABASE_URL: "postgres://u:p@db.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://idp.adda-sec02-synthetic.com",
  OIDC_CLIENT_ID: "adda",
  OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123" /* B65-B realistic fixture */,
  OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/callback",
  // SEC-02 G2 fixture repoint: production pins App Links host.
  ADDA_APP_LINK_HOST: "app.adda-sec02-synthetic.com",
  ...extra,
});

test("REV-12 DATABASE_URL: duplicate/ssl params cannot downgrade TLS", () => {
  // searchParams.get() reads the first sslmode, pg keeps the
  // last: this passed config and connected with ssl:false.
  for (const url of [
    "postgres://u:p@db.adda-sec02-synthetic.com/adda?sslmode=verify-full&sslmode=disable",
    "postgres://u:p@db.adda-sec02-synthetic.com/adda?sslmode=disable&sslmode=verify-full",
    "postgres://u:p@db.adda-sec02-synthetic.com/adda?sslmode=verify-full&sslmode=verify-full",
    "postgres://u:p@db.adda-sec02-synthetic.com/adda?sslmode=verify-full&sslrootcert=/tmp/ca",
    "postgres://u:p@db.adda-sec02-synthetic.com/adda?sslmode=verify-full&sslcert=/tmp/c&sslkey=/tmp/k",
    "postgres://u:p@db.adda-sec02-synthetic.com/adda?sslmode=verify-full&uselibpqcompat=true",
    "postgres://u:p@db.adda-sec02-synthetic.com/adda?sslmode=verify-full#frag",
    "postgres://u:p@db.adda-sec02-synthetic.com/adda?application_name=a&application_name=b&sslmode=verify-full",
  ])
    assert.throws(() => loadConfig(deployedEnv({ DATABASE_URL: url })),
      /DATABASE_URL/, url);
  assert.equal(loadConfig(deployedEnv()).mode, "production");
});

test("REV-12 hostname aliases: loopback/placeholder cannot slip past", () => {
  for (const issuer of [
    "https://localhost.", "https://foo.localhost",
    "https://idp.example.invalid.", "https://127.0.0.2",
    "https://0.0.0.0", "https://[::ffff:7f00:1]",
    "https://0x7f000001", "https://2130706433",
  ])
    assert.throws(() => loadConfig(deployedEnv({ OIDC_ISSUER: issuer })),
      /OIDC_ISSUER/, issuer);
  // Same aliases as a production DATABASE_URL host: local-DB
  // refusal applies even with the TLS ack (postgres: hostnames
  // are not lowercased, hence LOCALHOST).
  for (const host of ["localhost.", "foo.localhost", "LOCALHOST",
      "0x7f000001", "2130706433", "0177.0.0.1", "127.1",
      "127.0.0.2", "[::ffff:7f00:1]"])
    assert.throws(() => loadConfig(deployedEnv({
      DATABASE_URL: `postgres://u:p@${host}/adda`,
      ADDA_DB_TLS_ACK: "1",
    })), /Local databases/, host);
  // And they are recognised as local in lab (not "remote").
  assert.equal(loadConfig({ ADDA_MODE: "lab",
    DATABASE_URL: "postgres://u:p@localhost./adda" }).mode, "lab");
  assert.equal(loadConfig({ ADDA_MODE: "lab",
    DATABASE_URL: "postgres://u:p@LOCALHOST/adda" }).mode, "lab");
});

test("REV-12 env types: null/non-string is not unset, never crashes", async () => {
  for (const [key, value] of [
    ["ADDA_IDP", null], ["ADDA_APP_LINK_HOST", null],
    ["ADDA_FLAGS", null], ["ADDA_FLAGS", ["a05:on"]],
    ["ADDA_REGISTRATION", null], ["ADDA_LOG_LEVEL", null],
    ["PORT", null], ["OIDC_CLIENT_ID", 123],
    ["OIDC_CLIENT_SECRET", 12345678901234567890],
    ["DATABASE_URL", 123], ["ADDA_REGISTRATION_ALLOWLIST", 123],
    ["ADDA_SYNTHETIC_DATA", true], ["ADDA_DB_TLS_ACK", 1],
  ])
    assert.throws(() => loadConfig(deployedEnv({ [key]: value })),
      (e) => e.code === "invalid_config" &&
        e.errors.some((m) => m.includes(key + " must be a string")),
      `${key}=${JSON.stringify(value)}`);
  await assert.rejects(enrollment({}, { env: deployedEnv({
    ADDA_REGISTRATION_ALLOWLIST: 123 }) }), /must be a string/);
  await assert.rejects(enrollment({}, { env: deployedEnv({
    ADDA_FLAGS: ["eviction_notice:on"] }) }), /must be a string/);
  await assert.rejects(provider(false, { ADDA_MODE: "lab",
    OIDC_CLIENT_ID: 123, OIDC_ISSUER: "https://idp.adda-sec02-synthetic.com",
    OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123" /* B65-B realistic fixture */ }), /missing_config/);
});

test("REV-12 flag tokens: non-string coercion refused, strict forms pinned", () => {
  for (const value of [["privacy:on"], { toString: () => "privacy:on" },
      null, 123, true])
    assert.throws(() => parseFlags(value), /ADDA_FLAGS/,
      JSON.stringify(value));
  assert.throws(() => featureFlags(["privacy:on"], "staging", true),
    /ADDA_FLAGS/);
  for (const token of ["Privacy:on", "privacy:ON", "privacy :on",
      "privacy:on:extra", "privacy=", "privacy:on\u0000"])
    assert.throws(() => parseFlags(token), /ADDA_FLAGS/, token);
  assert.equal(parseFlags(" privacy:on , b05:off ").get("privacy"), true);
});

test("REV-12 synthetic object store: unknown mode / truthy ack refused", () => {
  for (const opts of [{ mode: "Production" }, { mode: "prod" },
      { mode: null }, { mode: "" }, { mode: "production" },
      { mode: "staging", syntheticAck: "false" },
      { mode: "staging", syntheticAck: 1 },
      { mode: "staging", syntheticAck: "1" }])
    assert.throws(() => syntheticObjectStore(opts), /synthetic/,
      JSON.stringify(opts));
  assert.ok(syntheticObjectStore({ mode: "lab" }));
  assert.ok(syntheticObjectStore({ mode: "staging", syntheticAck: true }));
});

test("REV-12 MLS retention: only exact dryRun=false deletes", async () => {
  for (const dryRun of [0, "", null, "false", "0", 1, undefined]) {
    let queries = 0;
    const db = { query: async () => { queries++; return {
      rows: [{ n: 0, candidateGroups: 0, members: 0, commits: 0,
        welcomes: 0, rekeyQueue: 0, keyPackages: 0, claimAudit: 0 }],
      rowCount: 0 }; } };
    const r = await pruneMlsRetention(db,
      { enabled: true, retentionDays: 30, dryRun });
    assert.equal(r.dryRun, true, JSON.stringify(dryRun));
    assert.equal(queries, 2, JSON.stringify(dryRun)); // count-only path
  }
});

test("REV-12 numeric parsing: PORT/tick decimal digits only", () => {
  for (const port of ["0x10", "4.184e3", " 4184", "4184 ", "+4184",
      "4184.0", "", "-1", "65536"])
    assert.throws(() => loadConfig(deployedEnv({ PORT: port })),
      /PORT/, JSON.stringify(port));
  assert.equal(loadConfig(deployedEnv({ PORT: "4184" })).port, 4184);
  for (const tick of [null, true, [], ["2000"], "0x1000", "1e9",
      " 2000 ", "2000.9", "Infinity", "-5", ""])
    assert.equal(workerTickMs({ ADDA_WORKER_TICK_MS: tick }), 5000,
      JSON.stringify(tick));
  assert.equal(workerTickMs({ ADDA_WORKER_TICK_MS: "2500" }), 2500);
  assert.equal(workerTickMs({ ADDA_WORKER_TICK_MS: "1" }), 1000);
});
