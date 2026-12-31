// REV-13 adversarial (piece B): adjacent seams to REV-12's
// fail-open fixes — non-object/inherited env silently selecting
// lab, percent-encoded and IPv6/localdomain loopback aliases,
// DATABASE_URL query-param authority overrides + ambient PG*
// fallback, loopback/placeholder App-Link and redirect hosts,
// synthetic-store lab default. Embedded/unit only; flags off;
// no production/crypto/auth/capacity claim.
import assert from "node:assert/strict";
import test from "node:test";
import { disposableStagingUrl, loadConfig, workerTickMs }
  from "../config.mjs";
import { syntheticObjectStore } from "../object-store.mjs";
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

test("REV-13 env object: non-object env is not lab, inherited counts", async () => {
  // {...null} / {..."production"} / {...[]} is {} — lab mode
  // with prototype features on. Now invalid_config.
  for (const env of [null, "production", 123, [], true])
    assert.throws(() => loadConfig(env),
      (e) => e.code === "invalid_config" &&
        e.errors.some((m) => m.includes("env must be an object")),
      JSON.stringify(env));
  // Inherited ADDA_MODE was dropped by the spread (lab); the
  // by-name snapshot sees it and applies production checks.
  assert.throws(
    () => loadConfig(Object.create({ ADDA_MODE: "production" })),
    /DATABASE_URL/);
  assert.equal(loadConfig({}).mode, "lab");
  assert.equal(workerTickMs(null), 5000);
  assert.equal(workerTickMs("2000"), 5000);
  assert.throws(() => disposableStagingUrl(null),
    (e) => e.code === "invalid_config");
  await assert.rejects(enrollment({}, { env: null }),
    /env must be an object/);
  await assert.rejects(provider(false, null), /missing_config/);
});

test("REV-13 hostname aliases: percent-encoded/IPv6/localdomain loopback", () => {
  // pg percent-decodes postgres: hosts; URL does not.
  for (const host of ["%6cocalhost", "127%2e0%2e0%2e1",
      "localhost%2e", "[::]", "[::ffff:0:1]", "[::7f00:1]",
      "localhost.localdomain", "foo.localhost.localdomain",
      "ip6-localhost", "ip6-loopback", "broadcasthost"])
    assert.throws(() => loadConfig(deployedEnv({
      DATABASE_URL: `postgres://u:p@${host}/adda`,
      ADDA_DB_TLS_ACK: "1",
    })), /Local databases/, host);
  for (const issuer of ["https://[::]", "https://[::ffff:0:1]",
      "https://localhost.localdomain", "https://ip6-localhost"])
    assert.throws(() => loadConfig(deployedEnv({ OIDC_ISSUER: issuer })),
      /OIDC_ISSUER/, issuer);
  // Recognised as local in lab, and a mapped public address is
  // not misclassified as loopback.
  assert.equal(loadConfig({ ADDA_MODE: "lab",
    DATABASE_URL: "postgres://u:p@%6cocalhost/adda" }).mode, "lab");
  assert.equal(loadConfig(deployedEnv({
    DATABASE_URL: "postgres://u:p@[::ffff:cb00:7101]:5432/adda?sslmode=verify-full",
  })).mode, "production");
});

test("REV-13 DATABASE_URL params: authority/session overrides refused", () => {
  // pg-connection-string query params override the URL user,
  // password and port, and set replication/encoding/timeouts;
  // case variants are libpq keywords. All startup errors now.
  for (const q of ["user=admin", "password=x", "port=1",
      "database=other", "dbname=other", "replication=database",
      "binary=true", "client_encoding=LATIN1",
      "statement_timeout=0", "lock_timeout=0", "query_timeout=0",
      "HOST=localhost", "SSLROOTCERT=/tmp/ca", "Options=-cx",
      "SSLMODE=disable", "connect_timeout=0", "channel_binding=disable"])
    assert.throws(() => loadConfig(deployedEnv({
      DATABASE_URL:
        "postgres://u:p@db.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full&" + q,
    })), /DATABASE_URL/, q);
  // Harmless/strengthening params still ride along.
  assert.equal(loadConfig(deployedEnv({
    DATABASE_URL: "postgres://u:p@db.adda-sec02-synthetic.com:5432/adda" +
      "?sslmode=verify-full&application_name=adda&sslnegotiation=direct",
  })).mode, "production");
});

test("REV-13 ambient PG*: omitted URL components cannot be overridden", () => {
  // pg ConnectionParameters falls back to PGPORT/PGUSER/
  // PGPASSWORD/PGSSLMODE for components the URL omits.
  for (const [url, pg] of [
    ["postgres://u:p@db.adda-sec02-synthetic.com/adda?sslmode=verify-full",
      { PGPORT: "6543" }],
    ["postgres://db.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full",
      { PGUSER: "envuser" }],
    ["postgres://u@db.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full",
      { PGPASSWORD: "envpass" }],
    ["postgres://u:p@db.adda-sec02-synthetic.com:5432/adda",
      { ADDA_DB_TLS_ACK: "1", PGSSLMODE: "no-verify" }],
  ])
    assert.throws(
      () => loadConfig(deployedEnv({ DATABASE_URL: url, ...pg })),
      /ambient PG/, url);
  // Explicit URL components win over ambient values in pg, so
  // they are not refused.
  assert.equal(loadConfig(deployedEnv({ PGPORT: "6543",
    PGUSER: "envuser", PGPASSWORD: "envpass",
    PGSSLMODE: "disable" })).mode, "production");
});

test("REV-13 App-Link/redirect: loopback/placeholder hosts refused", () => {
  for (const [host, redirect] of [
    ["foo.localhost", "https://foo.localhost/callback"],
    ["127.0.0.1", "https://127.0.0.1/callback"],
    ["app.example.invalid", "https://app.example.invalid/callback"],
    ["localhost.localdomain", "https://localhost.localdomain/callback"],
  ])
    assert.throws(() => loadConfig(deployedEnv({
      ADDA_IDP: "zitadel", ADDA_APP_LINK_HOST: host,
      OIDC_REDIRECT_URI: redirect,
    })), /ADDA_APP_LINK_HOST must be a real host/, host);
  // Production redirect loopback is refused even without IdP;
  // staging+IdP placeholder redirect likewise. Disposable
  // staging without IdP keeps its placeholder redirect.
  assert.throws(() => loadConfig(deployedEnv({
    OIDC_REDIRECT_URI: "https://foo.localhost/callback" })),
    /OIDC_REDIRECT_URI must be a real host in production/);
  assert.throws(() => loadConfig(deployedEnv({
    ADDA_MODE: "staging", ADDA_IDP: "zitadel",
    OIDC_REDIRECT_URI: "https://app.example.invalid/callback" })),
    /OIDC_REDIRECT_URI must be a real host when ADDA_IDP/);
  // SEC-02 fixture repoint: base env now pins an App Links
  // host (G2); disposable staging clears it explicitly.
  assert.equal(loadConfig(deployedEnv({ ADDA_MODE: "staging",
    ADDA_APP_LINK_HOST: "",
    OIDC_REDIRECT_URI: "https://client.example.invalid/callback" }))
    .mode, "staging");
  assert.equal(loadConfig(deployedEnv({ ADDA_IDP: "zitadel",
    ADDA_APP_LINK_HOST: "app.adda-sec02-synthetic.com" })).mode, "production");
});

test("REV-13 synthetic object store: mode required, no lab default", () => {
  for (const opts of [undefined, null, {}, "lab", [],
      { syntheticAck: true }])
    assert.throws(() => syntheticObjectStore(opts), /synthetic/,
      JSON.stringify(opts));
  assert.ok(syntheticObjectStore({ mode: "lab" }));
  assert.ok(syntheticObjectStore({ mode: "staging", syntheticAck: true }));
});
