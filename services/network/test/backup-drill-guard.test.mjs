// Backup drill guards: the drill must refuse anything that is not an
// explicitly acknowledged disposable loopback database, and must
// never put credentials in child argv.
import assert from "node:assert/strict";
import test from "node:test";
import {
  DRILL_ACK,
  assertDrillAllowed,
  pgChildEnv,
} from "../../../scripts/backup-drill.mjs";

const ok = {
  ADDA_BACKUP_DRILL_ACK: DRILL_ACK,
  DATABASE_URL: "postgres://orbit_test@127.0.0.1:55432/postgres",
};

test("backup drill refuses without explicit disposable ack", () => {
  assert.throws(
    () => assertDrillAllowed({ DATABASE_URL: ok.DATABASE_URL }),
    /refused: set ADDA_BACKUP_DRILL_ACK/,
  );
  assert.throws(
    () => assertDrillAllowed({ ...ok, ADDA_BACKUP_DRILL_ACK: "yes" }),
    /refused/,
  );
});

test("backup drill refuses non-loopback and non-postgres URLs", () => {
  for (const url of [
    "postgres://u@db.adda-sec02-synthetic.com:5432/adda",
    "postgres://u@10.0.0.5:5432/adda",
    "mysql://u@127.0.0.1/adda",
    "not a url",
  ])
    assert.throws(
      () => assertDrillAllowed({ ...ok, DATABASE_URL: url }),
      /refused/,
      url,
    );
  assert.throws(
    () => assertDrillAllowed({ ADDA_BACKUP_DRILL_ACK: DRILL_ACK }),
    /DATABASE_URL is required/,
  );
});

test("backup drill refuses unsafe schema names, accepts loopback", () => {
  for (const schema of ['public"; DROP TABLE x; --', "Public", "a-b", ""])
    assert.throws(
      () => assertDrillAllowed({ ...ok, ADDA_BACKUP_SCHEMA: schema }),
      /invalid schema/,
      schema,
    );
  assert.equal(assertDrillAllowed(ok).schema, "public");
  assert.equal(
    assertDrillAllowed({ ...ok, ADDA_BACKUP_SCHEMA: "orbit_test_abc" }).schema,
    "orbit_test_abc",
  );
  assert.equal(
    assertDrillAllowed({
      ...ok,
      DATABASE_URL: "postgresql://u@localhost/adda",
    }).url.hostname,
    "localhost",
  );
});

test("backup drill passes credentials via env, not argv-shaped fields", () => {
  const env = pgChildEnv(
    new URL("postgres://user%40x:p%40ss@[::1]:55432/my%20db"),
  );
  assert.equal(env.PGHOST, "::1");
  assert.equal(env.PGPORT, "55432");
  assert.equal(env.PGUSER, "user@x");
  assert.equal(env.PGPASSWORD, "p@ss");
  assert.equal(env.PGDATABASE, "my db");
});
