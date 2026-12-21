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
    DATABASE_URL: "postgres://u:p@db.internal:5432/adda",
    OIDC_ISSUER: "https://id.example.com",
    OIDC_CLIENT_ID: "adda", OIDC_CLIENT_SECRET: "x".repeat(32),
  });
  assert.equal(ok.deployed, true);
  assert.equal(ok.oidc.hasSecret, true);
  assert.throws(() => loadConfig({
    ADDA_MODE: "production",
    DATABASE_URL: "postgres://u:p@db.internal/adda",
    OIDC_ISSUER: "https://id.example.com", OIDC_CLIENT_ID: "a",
    OIDC_CLIENT_SECRET: "s", ADDA_FLAGS: "a05:on",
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
