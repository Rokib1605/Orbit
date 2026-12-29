// REV-15 adversarial (piece B): adjacent seams to REV-14's
// fail-open fixes — DATABASE_URL/drill port 0 (numeric 0 fell
// through pg val() to ambient PGPORT in the drill), ambient
// PGOPTIONS reaching drill clients, ambient PGPASSFILE as an
// invisible password source, cleanup mlsRetention getter/
// mutation flip, and string ports binding unix sockets instead
// of loopback TCP. Embedded/unit only; flags off; no
// production/crypto/auth/capacity claim.
import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../config.mjs";
import {
  DRILL_ACK, assertDrillAllowed, pgClientConfig,
} from "../../../scripts/backup-drill.mjs";
import { databaseCleanup } from "../cleanup.mjs";
import { createNetworkServer } from "../http.mjs";
import { createEnrollmentLab } from "../enrollment-lab.mjs";
import { store } from "../../identity/store.mjs";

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
const drillEnv = (extra = {}) => ({
  ADDA_BACKUP_DRILL_ACK: DRILL_ACK,
  DATABASE_URL: "postgres://u:p@127.0.0.1/adda_staging",
  ...extra,
});

test("REV-15 port 0: refused in config and drill, no PGPORT fallthrough", () => {
  // pgClientConfig's numeric 0 is falsy, so pg val() used
  // ambient PGPORT for the drill counts/admin clients (which
  // create/drop the drill database) while pg_dump got
  // PGPORT=0; config accepted ":0"/":000" as a reviewed port.
  for (const port of ["0", "000"])
    assert.throws(() => loadConfig(deployedEnv({
      DATABASE_URL:
        `postgres://u:p@db.adda-sec02-synthetic.com:${port}/adda?sslmode=verify-full`,
    })), /DATABASE_URL/, port);
  assert.throws(() => assertDrillAllowed(drillEnv({
    DATABASE_URL: "postgres://u:p@127.0.0.1:0/adda_staging",
  })), /port 0/);
  // Real ports still pass both gates.
  assert.equal(loadConfig(deployedEnv()).mode, "production");
  assert.equal(pgClientConfig(assertDrillAllowed(drillEnv()).url).port,
    5432);
});

test("REV-15 drill ambient PGOPTIONS cannot set session semantics", () => {
  // pgClientConfig pins no options, so PGOPTIONS reached the
  // drill clients verbatim ("-c role=admin" verified in
  // ConnectionParameters); options:"" cannot pin it off.
  assert.throws(() => assertDrillAllowed(drillEnv({
    PGOPTIONS: "-c role=admin",
  })), /ambient PGOPTIONS/);
  assert.equal(assertDrillAllowed(drillEnv({ PGOPTIONS: "" })).schema,
    "public");
});

test("REV-15 ambient PGPASSFILE: no invisible password source", () => {
  // A passwordless URL consults pgpass (PGPASSFILE or
  // ~/.pgpass, wildcard entries verified) in pg's
  // _getPassword; the drill's libpq children never see
  // PGPASSFILE (pgChildEnv strips it), so its clients and
  // dump authenticated from different sources.
  assert.throws(() => loadConfig(deployedEnv({
    DATABASE_URL: "postgres://u@db.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full",
    PGPASSFILE: "/tmp/evil.pgpass",
  })), /ambient PGPASSFILE/);
  assert.throws(() => assertDrillAllowed(drillEnv({
    DATABASE_URL: "postgres://u@127.0.0.1/adda_staging",
    PGPASSFILE: "/tmp/evil.pgpass",
  })), /PGPASSFILE/);
  // A URL password wins; pgpass is never consulted then.
  assert.equal(loadConfig(deployedEnv({
    PGPASSFILE: "/tmp/evil.pgpass",
  })).mode, "production");
  assert.equal(assertDrillAllowed(drillEnv({
    PGPASSFILE: "/tmp/evil.pgpass",
  })).schema, "public");
});

test("REV-15 cleanup mlsRetention: policy snapshotted at construction", async () => {
  // retentionDays/dryRun were re-read every tick from the
  // retained object: a getter/mutation after construction
  // could arm real pruning or shrink the validated window.
  let dryReads = 0;
  const policy = {
    enabled: true, retentionDays: 3650,
    get dryRun() { return ++dryReads === 1; },
  };
  const database = {
    transaction: (work) => work({
      query: async (sql) => sql.includes("pg_try_advisory")
        ? { rows: [{ locked: true }], rowCount: 1 }
        : sql.includes("candidateGroups")
          ? { rows: [{ candidateGroups: 0, members: 0, commits: 0,
              welcomes: 0, rekeyQueue: 0, keyPackages: 0,
              claimAudit: 0 }], rowCount: 1 }
          : { rows: [{ n: 0 }], rowCount: 0 },
    }),
  };
  const cleanup = databaseCleanup(database, () => 1_700_000_000_000,
    { mlsRetention: policy });
  policy.retentionDays = 30;
  const counts = await cleanup.runOnce();
  assert.equal(dryReads, 1);
  assert.equal(counts.mlsRetention.dryRun, true);
  assert.equal(counts.mlsRetention.retentionDays, 3650);
});

test("REV-15 string port: no unix-socket bind, alpha1 exact-true", async () => {
  // Node listen() treats a string port as an IPC path,
  // silently replacing the loopback TCP bind; null meant
  // ephemeral. Only integer TCP ports may bind now.
  const fake = { relationships: {}, delivery: {} };
  for (const port of ["/tmp/evil.sock", "4184", null, -1, 65536, 1.5])
    assert.throws(() => createNetworkServer(fake, { port }),
      /port/, String(port));
  await assert.rejects(
    createEnrollmentLab({}, { fixture: true, port: "/tmp/evil.sock" }),
    /loopback|port/);
  const app = createNetworkServer(fake, { port: 0 });
  const address = await app.listen();
  assert.equal(address.address, "127.0.0.1");
  await app.close();
  // Identity alpha lab: truthy "false" no longer installs it.
  const db = store(":memory:", Date.now, { alpha1: "false" });
  assert.equal(db.phone, undefined);
  assert.equal(db.deliver, undefined);
  db.close();
});
