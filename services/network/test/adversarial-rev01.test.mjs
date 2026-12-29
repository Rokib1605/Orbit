// REV-01 regression tests for adversarial review findings H1/H3/L1/M6.
import assert from "node:assert/strict";
import test from "node:test";
import { featureFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";

// B70-A fixture: DB password was the literal
// placeholder word, now refused in production /
// named-IdP staging (B68-A); use a generated-
// looking synthetic value. Rule not weakened.
const deployed = (mode, flags) => ({
  ADDA_MODE: mode, ADDA_FLAGS: flags,
  DATABASE_URL: "postgres://adda:Xk9mQ2vR8tZp4wLn7sYd3f@db.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://id.adda-sec02-synthetic.com", OIDC_CLIENT_ID: "adda",
  OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123" /* B65-B realistic fixture */,
  OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/callback",
  // SEC-02 G2 fixture repoint: production pins App Links host.
  ADDA_APP_LINK_HOST: "app.adda-sec02-synthetic.com",
});

test("H1 prototype features default off outside lab, forced off in production", () => {
  for (const op of ["typing_set","call_invite","meetup_create","schedule",
      "chat_pref_set","attachment_reserve","push_register"]) {
    assert.equal(featureFlags("", "lab").opEnabled(op), true, op);
    assert.equal(featureFlags("", "staging").opEnabled(op), false, op);
    assert.equal(featureFlags("", "production").opEnabled(op), false, op);
  }
  // Explicit synthetic opt-in works in staging ONLY with the
  // synthetic-data ack (AUTONOMOUS-B arm in flags.mjs: prototypes
  // are synthetic-only in staging at runtime, not just at config
  // startup), never production. The ack is passed explicitly so
  // this does not depend on ADDA_SYNTHETIC_DATA in the test env.
  // B4-A note: the pre-B4 line asserted staging b05:on without
  // the ack and was the single B3 full-suite failure (line 25,
  // false !== true) -- not attachment_reserve, which is an a07
  // prototype op and remains lab-on above. Byte transfer is the
  // separate p04_attachment_bytes flag, default OFF incl. lab:
  assert.equal(featureFlags("b05:on", "staging", false).opEnabled("meetup_create"), false);
  assert.equal(featureFlags("b05:on", "staging", true).opEnabled("meetup_create"), true);
  assert.equal(featureFlags("b05:on", "production", true).opEnabled("meetup_create"), false);
  assert.equal(featureFlags("a05:on", "staging", true).opEnabled("mls_commit"), false);
  for (const mode of ["lab", "staging", "production"])
    assert.equal(featureFlags("", mode, true).enabled("p04_attachment_bytes"),
      false, mode);
  assert.equal(featureFlags("p04_attachment_bytes:on", "staging", false)
    .enabled("p04_attachment_bytes"), false);
  assert.equal(featureFlags("p04_attachment_bytes:on", "production", true)
    .enabled("p04_attachment_bytes"), false);
  assert.throws(() => loadConfig(deployed("production", "b05:on")),
    /prototype features must stay off/);
  // REV-02: staging prototype opt-in needs synthetic-data ack.
  assert.throws(() => loadConfig(deployed("staging", "b05:on")),
    /ADDA_SYNTHETIC_DATA/);
  assert.equal(loadConfig({ ...deployed("staging", "b05:on"),
    ADDA_SYNTHETIC_DATA: "1" }).mode, "staging");
  assert.equal(loadConfig(deployed("production", "")).mode, "production");
});
