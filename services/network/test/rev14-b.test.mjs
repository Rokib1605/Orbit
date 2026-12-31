// REV-14 adversarial (piece B): adjacent seams to REV-13's
// fail-open fixes — unix-socket and IDNA-unicode loopback DB
// hosts, DATABASE_URL param ban-list gaps (now an allowlist),
// ambient PGBINARY/PGCLIENT_ENCODING/PGREPLICATION/USER and
// empty-sslmode PGSSLMODE, backup-drill ambient PG* redirect.
// Embedded/unit only; flags off; no production/crypto/auth/
// capacity claim.
import assert from "node:assert/strict";
import test from "node:test";
import { disposableStagingUrl, loadConfig } from "../config.mjs";
import {
  DRILL_ACK, assertAmbientPg, assertDrillAllowed, pgClientConfig,
} from "../../../scripts/backup-drill.mjs";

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

test("REV-14 socket/unicode DB host: local, not remote", () => {
  // pg decodes %2F... to a unix-socket directory on this
  // machine (isDomainSocket); unicode hosts IDNA-normalize in
  // the resolver to loopback. Both passed production as
  // "remote" with the TLS ack before.
  for (const host of ["%2Fvar%2Frun%2Fpostgresql", "%2ftmp",
      "ｌocalhost", "127。0。0。1"])
    assert.throws(() => loadConfig(deployedEnv({
      DATABASE_URL: `postgres://u:p@${host}/adda`,
      ADDA_DB_TLS_ACK: "1",
    })), /Local databases/, host);
  // Recognised as local in lab; a real remote host still passes.
  assert.equal(loadConfig({ ADDA_MODE: "lab",
    DATABASE_URL: "postgres://u:p@%2Fvar%2Frun%2Fpostgresql/adda" })
    .mode, "lab");
  assert.equal(loadConfig(deployedEnv()).mode, "production");
  // Disposable staging stays pinned to TCP loopback: a socket
  // directory is not the disposable staging database.
  const staging = {
    ADDA_MODE: "staging", ADDA_ALLOW_LOCAL_DB: "1",
    DATABASE_URL: "postgres://u:p@127.0.0.1:54329/adda_staging",
    OIDC_ISSUER: "https://id.example.invalid",
    OIDC_CLIENT_ID: "fixture",
    OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123" /* B65-B realistic fixture */,
    OIDC_REDIRECT_URI: "https://client.example.invalid/callback",
  };
  assert.equal(disposableStagingUrl(staging), staging.DATABASE_URL);
  assert.throws(() => disposableStagingUrl({ ...staging,
    DATABASE_URL:
      "postgres://u:p@%2Fvar%2Frun%2Fpostgresql:54329/adda_staging" }),
    /disposable/);
});

test("REV-14 DATABASE_URL params: exact allowlist, no ban-list gaps", () => {
  // Unlisted params rode along under REV-13's ban list,
  // including ones pg/libpq honour (connectionTimeoutMillis
  // over database.mjs's 5000, sslca/gsslib for libpq, a lone
  // case-variant SSLMODE=disable).
  for (const q of ["sslca=/tmp/ca", "sslcrl=/tmp/crl",
      "gsslib=gssapi", "gssdelegation=1",
      "min_protocol_version=3.0", "connectionTimeoutMillis=999999",
      "keepAliveInitialDelayMillis=1", "enableChannelBinding=1",
      "db=other", "encoding=LATIN1", "foo=bar",
      "Application_Name=x", "sslmode2=disable", "=x"])
    assert.throws(() => loadConfig(deployedEnv({
      DATABASE_URL:
        "postgres://u:p@db.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full&" + q,
    })), /DATABASE_URL/, q);
  assert.throws(() => loadConfig(deployedEnv({
    DATABASE_URL: "postgres://u:p@db.adda-sec02-synthetic.com:5432/adda?SSLMODE=disable",
    ADDA_DB_TLS_ACK: "1",
  })), /DATABASE_URL/);
  // The four allowed params still ride along.
  assert.equal(loadConfig(deployedEnv({
    DATABASE_URL: "postgres://u:p@db.adda-sec02-synthetic.com:5432/adda" +
      "?sslmode=verify-full&application_name=adda" +
      "&fallback_application_name=adda&sslnegotiation=direct",
  })).mode, "production");
});

test("REV-14 ambient env: session PG*, USER, empty sslmode", () => {
  // PGBINARY/PGCLIENT_ENCODING/PGREPLICATION are read by pg
  // ConnectionParameters like the banned URL params.
  for (const pg of [{ PGBINARY: "true" },
      { PGCLIENT_ENCODING: "LATIN1" },
      { PGREPLICATION: "database" }])
    assert.throws(() => loadConfig(deployedEnv(pg)),
      /ambient PG/, JSON.stringify(pg));
  // No URL user: pg defaults to the OS USER, not just PGUSER.
  assert.throws(() => loadConfig(deployedEnv({
    DATABASE_URL: "postgres://db.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full",
    USER: "osuser",
  })), /ambient USER/);
  // Empty ?sslmode= leaves ssl unset in pg, so PGSSLMODE
  // applied despite the param being present.
  assert.throws(() => loadConfig(deployedEnv({
    DATABASE_URL: "postgres://u:p@db.adda-sec02-synthetic.com:5432/adda?sslmode=",
    ADDA_DB_TLS_ACK: "1", PGSSLMODE: "no-verify",
  })), /ambient PGSSLMODE/);
  // Explicit URL components still win; empty ambient values
  // fall through to pg defaults and are not refused.
  assert.equal(loadConfig(deployedEnv({ USER: "osuser",
    PGBINARY: "", PGCLIENT_ENCODING: "", PGREPLICATION: "" }))
    .mode, "production");
});

test("REV-14 backup drill: ambient PG* cannot redirect clients", () => {
  const ok = {
    ADDA_BACKUP_DRILL_ACK: DRILL_ACK,
    DATABASE_URL: "postgres://u:p@127.0.0.1/adda_staging",
  };
  assert.equal(assertDrillAllowed(ok).schema, "public");
  // URL must name its user; ambient session vars refused.
  assert.throws(() => assertDrillAllowed({ ...ok,
    DATABASE_URL: "postgres://127.0.0.1/adda_staging" }), /name its user/);
  for (const pg of [{ PGBINARY: "true" },
      { PGCLIENT_ENCODING: "LATIN1" },
      { PGREPLICATION: "database" }])
    assert.throws(() => assertDrillAllowed({ ...ok, ...pg }),
      /ambient PG/, JSON.stringify(pg));
  assert.throws(() => assertDrillAllowed({ ...ok,
    DATABASE_URL: "postgres://u@127.0.0.1/adda_staging",
    PGPASSWORD: "ambient" }), /PGPASSWORD/);
  // Client config is pinned to the checked URL (host/port/
  // user/database, ssl off), so ambient PGPORT/PGUSER/
  // PGSSLMODE have nothing left to override.
  const { url } = assertDrillAllowed(ok);
  assert.deepEqual(pgClientConfig(url), {
    host: "127.0.0.1", port: 5432, user: "u", password: "p",
    database: "adda_staging", ssl: false,
    connectionTimeoutMillis: 5000,
  });
  assert.equal(pgClientConfig(url, "orbit_drill_x").database,
    "orbit_drill_x");
  assert.throws(() => assertAmbientPg(
    { PGREPLICATION: "database" }, url), /PGREPLICATION/);
});
