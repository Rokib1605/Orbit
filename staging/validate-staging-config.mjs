#!/usr/bin/env node
// REV-06 staging/Zitadel config validation harness (local only).
// Exercises the REAL validator in this repo tree
// (services/network/config.mjs loadConfig/disposableStagingUrl +
// flags.mjs featureFlags) against a matrix of synthetic envs, and
// statically checks the staging templates in docs/staging/. No
// network, no real tenant/credential/host is contacted or
// invented; every value below is synthetic. Exit 0 only if every
// case matches expectation.
// Usage: node staging/validate-staging-config.mjs [--json out.json]
//
// REV-16 option A: shipped at repo-root staging/ with
// repo-relative imports/templates. The REV-09C stale-tree guard
// (refuse unless ADDA_VALIDATE_LEGACY_REV05R=1) is removed: it
// existed only because this harness imported the old rev05r
// tree; it now validates the tree it ships in, so a green run
// proves this tree. staging-checklist.mjs remains the runbook
// checklist; this harness is the config/template matrix.
import { readFileSync, writeFileSync } from "node:fs";
import { loadConfig, disposableStagingUrl } from
  "../services/network/config.mjs";
import { featureFlags } from "../services/network/flags.mjs";

const SECRET = "synthetic-secret-0123456789abcdef"; // >=16 chars, fake
const staging = {
  ADDA_MODE: "staging", ADDA_ALLOW_LOCAL_DB: "1",
  DATABASE_URL: "postgres://adda:synthetic@127.0.0.1:54329/adda_staging",
  OIDC_ISSUER: "https://id.example.invalid", OIDC_CLIENT_ID: "fixture",
  OIDC_CLIENT_SECRET: SECRET,
  OIDC_REDIRECT_URI: "https://client.example.invalid/callback",
};
const zitadel = {
  ...staging, ADDA_IDP: "zitadel",
  OIDC_ISSUER: "https://id.synthetic-tenant.adda-sec02-synthetic.com",
  OIDC_CLIENT_ID: "synthetic-client-id",
  OIDC_REDIRECT_URI: "https://app.synthetic.adda-sec02-synthetic.com/auth/callback",
  ADDA_APP_LINK_HOST: "app.synthetic.adda-sec02-synthetic.com",
};
const production = {
  ...zitadel, ADDA_MODE: "production", ADDA_ALLOW_LOCAL_DB: "",
  DATABASE_URL: "postgres://adda:synthetic@db.synthetic.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full",
};

// [name, env, expect: "ok" | substring the error must contain]
const cases = [
  ["lab defaults", {}, "ok"],
  ["staging disposable synthetic (compose shape)", staging, "ok"],
  ["staging missing everything fails closed", { ADDA_MODE: "staging" }, "DATABASE_URL"],
  ["zitadel staging synthetic tenant shape", zitadel, "ok"],
  ["zitadel placeholder .invalid issuer refused",
    { ...zitadel, OIDC_ISSUER: "https://id.example.invalid" }, "real IdP issuer"],
  ["zitadel localhost issuer refused",
    { ...zitadel, OIDC_ISSUER: "https://localhost:8443" }, "real IdP issuer"],
  ["redirect host != App Links host refused",
    { ...zitadel, OIDC_REDIRECT_URI: "https://other.synthetic.adda-sec02-synthetic.com/auth/callback" },
    "must equal ADDA_APP_LINK_HOST"],
  ["app link host with scheme refused",
    { ...zitadel, ADDA_APP_LINK_HOST: "https://app.synthetic.adda-sec02-synthetic.com" }, "bare hostname"],
  ["unknown ADDA_IDP refused", { ...zitadel, ADDA_IDP: "auth0" }, "zitadel|logto"],
  ["production zitadel shape ok", production, "ok"],
  ["production without App Links host refused",
    { ...production, ADDA_APP_LINK_HOST: "" }, "ADDA_APP_LINK_HOST is required in production"],
  ["short client secret refused",
    { ...zitadel, OIDC_CLIENT_SECRET: "short" }, "at least 16"],
  ["http issuer refused outside lab",
    { ...zitadel, OIDC_ISSUER: "http://id.synthetic.adda-sec02-synthetic.com" }, "https URL"],
  ["http redirect refused outside lab",
    { ...zitadel, OIDC_REDIRECT_URI: "http://app.synthetic.adda-sec02-synthetic.com/auth/callback" },
    "fixed https URL"],
  ["a05:on refused in staging", { ...staging, ADDA_FLAGS: "a05:on" }, "a05 (MLS) must stay off"],
  ["a05:on refused in production", { ...production, ADDA_FLAGS: "a05:on" }, "a05 (MLS) must stay off"],
  ["prototype in staging needs synthetic ack",
    { ...staging, ADDA_FLAGS: "b05:on" }, "ADDA_SYNTHETIC_DATA=1"],
  ["prototype in staging with synthetic ack ok",
    { ...staging, ADDA_FLAGS: "b05:on", ADDA_SYNTHETIC_DATA: "1" }, "ok"],
  ["core:on in production hard-off (X1)",
    { ...production, ADDA_FLAGS: "core:on" }, "hard-off in production"],
  ["OIDC http-loopback seam refused in staging",
    { ...staging, ADDA_OIDC_ALLOW_HTTP_LOOPBACK: "1" }, "lab/test-only"],
  ["remote DB without sslmode=verify-full refused",
    { ...production, DATABASE_URL: "postgres://adda:synthetic@db.synthetic.adda-sec02-synthetic.com:5432/adda" },
    "sslmode=verify-full"],
  ["lab refuses remote DATABASE_URL",
    { DATABASE_URL: "postgres://adda:synthetic@db.synthetic.adda-sec02-synthetic.com:5432/adda" },
    "lab mode refuses a remote"],
  ["local DB in production refused",
    { ...production, DATABASE_URL: staging.DATABASE_URL },
    "Local databases require explicit disposable staging"],
  ["registration allowlist without list refused",
    { ...staging, ADDA_REGISTRATION: "allowlist" }, "ADDA_REGISTRATION_ALLOWLIST"],
  ["malformed flag token refused", { ...staging, ADDA_FLAGS: "b05:on:extra" }, "invalid token"],
  ["unknown flag refused", { ...staging, ADDA_FLAGS: "zz9:on" }, "invalid token"],
];

const results = [];
for (const [name, env, expect] of cases) {
  let got;
  try { loadConfig(env); got = "ok"; }
  catch (e) { got = e.message; }
  const pass = expect === "ok" ? got === "ok" : got.includes(expect);
  results.push({ name, expect, pass, ...(pass ? {} : { got }) });
}

// disposableStagingUrl: exact compose DB only.
for (const [name, env, ok] of [
  ["disposableStagingUrl accepts compose DB", staging, true],
  ["disposableStagingUrl refuses wrong port",
    { ...staging, DATABASE_URL: staging.DATABASE_URL.replace("54329", "5432") }, false],
  ["disposableStagingUrl refuses production", production, false],
]) {
  let pass;
  try { disposableStagingUrl(env); pass = ok; } catch { pass = !ok; }
  results.push({ name, expect: ok ? "ok" : "refused", pass });
}

// a05 must be off in every mode even when explicitly requested.
for (const mode of ["lab", "staging", "production"]) {
  const snap = featureFlags("a05:on", mode, true).snapshot();
  results.push({
    name: `a05 snapshot in ${mode} with a05:on requested`,
    expect: mode === "lab" ? "lab-only synthetic on" : "off",
    pass: mode === "lab" ? snap.a05 === true : snap.a05 === false,
    a05: snap.a05, core: snap.core,
  });
}
// Secret must never appear in serialized config.
results.push({
  name: "serialized config contains no secret / databaseUrl",
  expect: "absent",
  pass: !JSON.stringify(loadConfig(zitadel)).includes(SECRET) &&
        !JSON.stringify(loadConfig(zitadel)).includes("synthetic@"),
});

// Static template checks (no YAML dependency; shape assertions only).
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const compose = read("../docs/staging/docker-compose.yml");
const zitadelTpl = read("../docs/staging/zitadel.env.template");
const workflow = read("../docs/staging/openmls-spike.workflow.yml");
const caddy = read("../docs/staging/Caddyfile.template");
for (const [name, pass] of [
  ["compose: db loopback-only 127.0.0.1:54329", compose.includes('"127.0.0.1:54329:5432"')],
  ["compose: app behind profile, loopback 4184",
    compose.includes('profiles: ["app"]') && compose.includes('"127.0.0.1:4184:4184"')],
  ["compose: db healthcheck pg_isready", compose.includes("pg_isready")],
  ["compose: placeholder OIDC issuer (.invalid), no real tenant",
    compose.includes("https://id.example.invalid")],
  ["zitadel template: placeholders only (example.com/replace-with)",
    zitadelTpl.includes("example.com") && zitadelTpl.includes("replace-with")],
  ["zitadel template: ADDA_IDP=zitadel + App Links host present",
    zitadelTpl.includes("ADDA_IDP=zitadel") && zitadelTpl.includes("ADDA_APP_LINK_HOST=")],
  ["openmls workflow: manual dispatch only", workflow.includes("workflow_dispatch")],
  ["openmls workflow: fail-closed crate check",
    workflow.includes("test -f spikes/openmls/Cargo.toml")],
  ["openmls workflow: cargo audit is NON-GATING (|| true) — known gap",
    workflow.includes("cargo audit") && workflow.includes("|| true")],
  ["caddy template: placeholder host + HSTS + 64KB cap",
    caddy.includes("staging.example.invalid") &&
    caddy.includes("Strict-Transport-Security") && caddy.includes("max_size 64KB")],
]) results.push({ name, expect: "present", pass });

const failed = results.filter((r) => !r.pass);
const report = {
  harness: "rev06-staging-config-validation", syntheticOnly: true,
  node: process.version, total: results.length,
  passed: results.length - failed.length, failed: failed.length, results,
};
console.log(JSON.stringify(report, null, 2));
const jsonAt = process.argv.indexOf("--json");
if (jsonAt > -1) writeFileSync(process.argv[jsonAt + 1],
  JSON.stringify(report, null, 2) + "\n");
process.exit(failed.length ? 1 : 0);
