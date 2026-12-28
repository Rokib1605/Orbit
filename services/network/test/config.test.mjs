// MB06 config validation, log redaction, readiness.
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { loadConfig, logLine, readiness } from "../config.mjs";

test("lab defaults pass; deployed mode fails closed", () => {
  assert.equal(loadConfig({}).mode, "lab");
  assert.throws(() => loadConfig({ ADDA_MODE: "staging" }),
    (e) => e.code === "invalid_config" && e.errors.length >= 3);
  const ok = loadConfig({
    ADDA_MODE: "staging",
    DATABASE_URL: "postgres://u:p@db.internal:5432/adda?sslmode=verify-full",
    OIDC_ISSUER: "https://id.adda-sec02-synthetic.com",
    OIDC_CLIENT_ID: "adda", OIDC_CLIENT_SECRET: "x".repeat(32),
    OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/callback",
  });
  assert.equal(ok.deployed, true);
  assert.equal(ok.oidc.hasSecret, true);
  assert.throws(() => loadConfig({
    ADDA_MODE: "production",
    DATABASE_URL: "postgres://u:p@db.internal/adda?sslmode=verify-full",
    OIDC_ISSUER: "https://id.adda-sec02-synthetic.com", OIDC_CLIENT_ID: "a",
    OIDC_CLIENT_SECRET: "x".repeat(32), ADDA_FLAGS: "a05:on",
  }), /a05/);
});

test("log lines drop sensitive fields", () => {
  const line = logLine("info", "rpc", {
    op: "send", status: 200, ms: 12,
    token: "secret-token", text: "hello", envelope: "abc",
  });
  const parsed = JSON.parse(line);
  assert.equal(parsed.op, "send");
  assert.ok(!("token" in parsed) && !("text" in parsed) &&
    !("envelope" in parsed) && !line.includes("secret"));
});

test("readiness reports applied migrations", async (t) => {
  const db = await testDatabase(t);
  const r = await readiness(db);
  assert.equal(r.ready, true);
  assert.ok(r.migrations >= 18);
  assert.equal((await readiness({
    transaction: async () => { throw new Error("down"); },
  })).ready, false);
});

import { disposableStagingUrl } from "../config.mjs";
import { featureFlags } from "../flags.mjs";
import { schemaVersion } from "../database.mjs";

test("staging smoke is restricted to the disposable compose database", () => {
  const env = { ADDA_MODE: "staging", ADDA_ALLOW_LOCAL_DB: "1",
    DATABASE_URL: "postgres://adda:password@127.0.0.1:54329/adda_staging",
    OIDC_ISSUER: "https://id.example.invalid", OIDC_CLIENT_ID: "fixture",
    OIDC_CLIENT_SECRET: "x".repeat(32),
    OIDC_REDIRECT_URI: "https://client.example.invalid/callback" };
  assert.equal(disposableStagingUrl(env), env.DATABASE_URL);
  assert.ok(!JSON.stringify(loadConfig(env)).includes("password"));
  for (const change of [{ ADDA_MODE: "production" }, { ADDA_MODE: "lab" },
    { DATABASE_URL: env.DATABASE_URL + "?host=remote" },
    { DATABASE_URL: env.DATABASE_URL.replace("127.0.0.1", "db.internal") },
    { DATABASE_URL: env.DATABASE_URL.replace("adda_staging", "real") },
    { OIDC_ISSUER: "https://user:pass@id.example.invalid" },
    { ADDA_FLAGS: "b01:on,  a05:on" }, { ADDA_FLAGS: "a05 : on" }])
    assert.throws(() => disposableStagingUrl({ ...env, ...change }));
  assert.equal(featureFlags("a05:on", "production").opEnabled("mls_commit"), false);
  assert.equal(featureFlags("b05:off").opEnabled("poll_convert"), false);
});

test("readiness rejects obsolete, incomplete and newer schemas", async () => {
  for (const [n, first, v] of [[18, 1, 18], [schemaVersion - 1, 1, schemaVersion],
    [schemaVersion + 1, 1, schemaVersion + 1], [schemaVersion, 0, schemaVersion]]) {
    const db = { transaction: fn => fn({query: async () => ({rows: [{n, first, v}]})}) };
    assert.equal((await readiness(db)).ready, false);
  }
});
