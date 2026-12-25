// REV-01 regression tests for adversarial review findings H1/H3/L1/M6.
import assert from "node:assert/strict";
import test from "node:test";
import { featureFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";

const deployed = (mode, flags) => ({
  ADDA_MODE: mode, ADDA_FLAGS: flags,
  DATABASE_URL: "postgres://adda:secret@db.example.com:5432/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://id.example.com", OIDC_CLIENT_ID: "adda",
  OIDC_CLIENT_SECRET: "x".repeat(32),
  OIDC_REDIRECT_URI: "https://app.example.com/callback",
});

test("H1 prototype features default off outside lab, forced off in production", () => {
  for (const op of ["typing_set","call_invite","meetup_create","schedule",
      "chat_pref_set","attachment_reserve","push_register"]) {
    assert.equal(featureFlags("", "lab").opEnabled(op), true, op);
    assert.equal(featureFlags("", "staging").opEnabled(op), false, op);
    assert.equal(featureFlags("", "production").opEnabled(op), false, op);
  }
  // Explicit synthetic opt-in works in staging, never production.
  assert.equal(featureFlags("b05:on", "staging").opEnabled("meetup_create"), true);
  assert.equal(featureFlags("b05:on", "production").opEnabled("meetup_create"), false);
  assert.equal(featureFlags("a05:on", "staging").opEnabled("mls_commit"), false);
  assert.throws(() => loadConfig(deployed("production", "b05:on")),
    /prototype features must stay off/);
  // REV-02: staging prototype opt-in needs synthetic-data ack.
  assert.throws(() => loadConfig(deployed("staging", "b05:on")),
    /ADDA_SYNTHETIC_DATA/);
  assert.equal(loadConfig({ ...deployed("staging", "b05:on"),
    ADDA_SYNTHETIC_DATA: "1" }).mode, "staging");
  assert.equal(loadConfig(deployed("production", "")).mode, "production");
});
