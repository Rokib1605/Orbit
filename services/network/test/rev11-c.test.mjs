// REV-11 adversarial (piece C): adjacent mode/flag parsing to
// the REV-10 unknown-ADDA_MODE fix. Fail-open truthiness seams
// fixed: syntheticAck non-boolean, fixture non-boolean, http
// env re-derivation; strict parsing pinned for the rest.
// Embedded/unit only; flags off; no production claim.
import assert from "node:assert/strict";
import test from "node:test";
import { enrollment } from "../enrollment.mjs";
import { provider } from "../../identity/provider.mjs";
import { featureFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { createNetworkServer } from "../http.mjs";

test("REV-11 syntheticAck: only exact true enables staging core/privacy", () => {
  for (const ack of ["false", "0", "1", 1, {}, [], null, undefined]) {
    const f = featureFlags("privacy:on,eviction_notice:on", "staging", ack);
    assert.equal(f.enabled("privacy"), false, JSON.stringify(ack));
    assert.equal(f.enabled("eviction_notice"), false, JSON.stringify(ack));
    assert.equal(f.opEnabled("send"), false, JSON.stringify(ack));
    assert.equal(f.snapshot().core, false, JSON.stringify(ack));
  }
  const on = featureFlags("privacy:on", "staging", true);
  assert.equal(on.enabled("privacy"), true);
  assert.equal(on.opEnabled("send"), true);
  assert.equal(on.snapshot().core, true);
});

test("REV-11 fixture: truthy non-boolean never mints fixture identity", async () => {
  for (const fixture of ["false", "true", 1, {}, []]) {
    await assert.rejects(provider(fixture, { ADDA_MODE: "lab" }),
      (e) => e?.code === "missing_config" || /missing_config/.test(String(e?.message ?? e)),
      JSON.stringify(fixture));
    await assert.rejects(
      enrollment({}, { fixture, env: {
        ADDA_MODE: "lab",
        OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/callback",
      } }),
      /missing_config/, JSON.stringify(fixture));
  }
  // REV-11: ADDA_MODE null is unknown, not unset/lab.
  await assert.rejects(provider(true, { ADDA_MODE: null }),
    /fixture_refused/);
  await assert.rejects(
    enrollment({}, { fixture: true, env: { ADDA_MODE: null } }),
    /fixture enrollment refused/);
  const id = await provider(true, { ADDA_MODE: "lab" });
  assert.equal(typeof id.begin, "function");
});

test("REV-11 mode case/whitespace/empty: flags off, config refuses", () => {
  for (const mode of ["LAB", " lab", "lab ", "", "prod", "Production", null, 0]) {
    const f = featureFlags("b05:on,privacy:on,core:on", mode, true);
    assert.equal(f.opEnabled("send"), false, JSON.stringify(mode));
    assert.equal(f.opEnabled("poll_create"), false, JSON.stringify(mode));
    assert.equal(f.enabled("privacy"), false, JSON.stringify(mode));
    assert.throws(() => loadConfig({ ADDA_MODE: mode }), /ADDA_MODE/,
      JSON.stringify(mode));
  }
});

const deployedEnv = (extra = {}) => ({
  ADDA_MODE: "production",
  DATABASE_URL: "postgres://u:p@db.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://idp.adda-sec02-synthetic.com",
  OIDC_CLIENT_ID: "adda",
  OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123", // B67-A: sequence fixture refused by B66-B placeholder rule
  OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/callback",
  // SEC-02 G2 fixture repoint: production pins App Links host.
  ADDA_APP_LINK_HOST: "app.adda-sec02-synthetic.com",
  ...extra,
});

test("REV-11 registration: deployed default closed, lab open, strict values", async () => {
  assert.equal(loadConfig(deployedEnv()).registration, "closed");
  assert.equal(loadConfig(deployedEnv({ ADDA_MODE: "staging" })).registration,
    "closed");
  assert.equal(loadConfig({ ADDA_MODE: "lab" }).registration, "open");
  for (const value of ["OPEN", " open", "open ", "", "closed,open", "allow-list"]) {
    assert.throws(() => loadConfig(deployedEnv({ ADDA_REGISTRATION: value })),
      /ADDA_REGISTRATION/, JSON.stringify(value));
    // Enrollment validates before any provider discovery.
    await assert.rejects(
      enrollment({}, { env: deployedEnv({ ADDA_REGISTRATION: value }) }),
      /ADDA_REGISTRATION must be/, JSON.stringify(value));
  }
});

test("REV-11 allowlist: commas/whitespace-only refused, real entry ok", () => {
  for (const list of ["", "   ", ",,,", " , , "]) {
    assert.throws(() => loadConfig(deployedEnv({
      ADDA_REGISTRATION: "allowlist",
      ADDA_REGISTRATION_ALLOWLIST: list,
    })), /ALLOWLIST/, JSON.stringify(list));
  }
  assert.equal(loadConfig(deployedEnv({
    ADDA_REGISTRATION: "allowlist",
    ADDA_REGISTRATION_ALLOWLIST: "https://idp.adda-sec02-synthetic.com|subject-1",
  })).registration, "allowlist");
});

test("REV-11 http: explicit production flags block core despite lab env", async (t) => {
  const prev = process.env.ADDA_MODE;
  delete process.env.ADDA_MODE; // rpc() default would be lab/core-on
  const http = createNetworkServer({}, {
    flags: featureFlags("", "production", false),
  });
  const address = await http.listen();
  t.after(async () => {
    await http.close();
    if (prev === undefined) delete process.env.ADDA_MODE;
    else process.env.ADDA_MODE = prev;
  });
  const res = await fetch(`http://127.0.0.1:${address.port}/v1/rpc`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + "A".repeat(43),
    },
    body: JSON.stringify({ version: 1, op: "send", data: {} }),
  });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error.code, "unavailable");
});
