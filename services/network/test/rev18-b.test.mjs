// REV-18 adversarial (piece B): adjacent seams to REV-17's
// fail-open fixes — backup-drill helpers still accepted ambient
// session-semantics PG* vars (REV-17 pinned only the password)
// and assertDrillAllowed coerced non-string env/schema, calls
// stale expiry reset forever via connected<->reconnecting
// toggles with a mutable CALL_STALE_MS table (REV-17 capped
// ringMs only), the staging compose guard refused only the
// literal network_mode: host (interpolation/anchor/service:
// passed), load-soak NaN args exited 0 as a zero-client
// false-success soak, and config accepted libpq comma
// multi-host DATABASE_URLs as reviewed remote hosts.
// Embedded/unit only; flags off; no
// production/crypto/auth/capacity claim.
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync,
  rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCall, transition, expireIfStale,
  CALL_STALE_MS, CALL_MAX_LIFETIME_MS } from "../calls.mjs";
import { loadConfig } from "../config.mjs";
import { assertDrillAllowed, pgChildEnv, pgClientConfig }
  from "../../../scripts/backup-drill.mjs";

function withEnv(vars, fn) {
  const saved = Object.fromEntries(
    Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(saved))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
}

test("REV-18 drill helpers: ambient session PG* + env coercion", () => {
  const url = new URL("postgres://u:p@127.0.0.1:5432/realdb");
  // REV-17 pinned the password in the helpers; ambient
  // PGOPTIONS/PGBINARY/PGCLIENT_ENCODING/PGREPLICATION still
  // reached the counts/admin pg Client verbatim (verified
  // "-c role=admin" in ConnectionParameters.options) while
  // pgChildEnv strips all four.
  for (const [k, v] of [["PGOPTIONS", "-c role=admin"],
      ["PGBINARY", "1"], ["PGCLIENT_ENCODING", "LATIN1"],
      ["PGREPLICATION", "database"]]) {
    withEnv({ [k]: v }, () => {
      assert.throws(() => pgClientConfig(url), new RegExp(k), k);
      assert.throws(() => pgChildEnv(url), new RegExp(k), k);
    });
  }
  withEnv({ PGOPTIONS: undefined, PGBINARY: undefined,
      PGCLIENT_ENCODING: undefined, PGREPLICATION: undefined },
    () => {
      assert.equal(pgClientConfig(url).database, "realdb");
      assert.equal(pgChildEnv(url).PGDATABASE, "realdb");
    });

  // assertDrillAllowed coerced non-string env: DATABASE_URL as
  // a one-element array parsed, schema null silently defaulted
  // to "public", and an object schema passed the regex via one
  // toString() then interpolated into the counts SQL via
  // another. Non-object env crashed with a TypeError.
  const base = { ADDA_BACKUP_DRILL_ACK: "disposable-loopback",
    DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db" };
  assert.equal(assertDrillAllowed(base).schema, "public");
  assert.equal(assertDrillAllowed(
    { ...base, ADDA_BACKUP_SCHEMA: "adda" }).schema, "adda");
  for (const bad of [null, "x", 123, []])
    assert.throws(() => assertDrillAllowed(bad),
      /refused: env must be an object/, JSON.stringify(bad));
  for (const env of [
    { ...base, DATABASE_URL: [base.DATABASE_URL] },
    { ...base, ADDA_BACKUP_SCHEMA: null },
    { ...base, ADDA_BACKUP_SCHEMA: ["public"] },
    { ...base, ADDA_BACKUP_SCHEMA: { toString: () => "public" } },
    { ...base, ADDA_PG_BIN_DIR: 123 },
    { ...base, ADDA_BACKUP_DRILL_KEEP: true },
  ])
    assert.throws(() => assertDrillAllowed(env),
      /refused: .* must be a string when set/);
});

test("REV-18 calls: absolute lifetime, frozen stale table", () => {
  // Per-state stale limits reset on every transition, so
  // toggling connected <-> reconnecting every 119 s kept a
  // call alive indefinitely (verified ~6.6 h; either party can
  // drive reconnect alone), defeating the 4 h ceiling.
  let call = createCall({ id: "c", caller: "a", callee: "b",
    now: 0 });
  call = transition(call, "ringing", { now: 0 });
  call = transition(call, "accepted", { now: 1000 });
  call = transition(call, "connecting", { now: 2000 });
  call = transition(call, "connected", { now: 3000 });
  let t = 3000;
  while (t < CALL_MAX_LIFETIME_MS) {
    t += 119_000;
    call = expireIfStale(
      transition(call, "reconnecting", { now: t }), t);
    if (call.state === "ended") break;
    t += 119_000;
    call = expireIfStale(
      transition(call, "connected", { now: t }), t);
    if (call.state === "ended") break;
  }
  assert.equal(call.state, "ended");
  assert.equal(call.endReason, "timeout");
  assert.ok(t >= CALL_MAX_LIFETIME_MS, `ended at ${t}`);
  // A plain connected call still gets its full ceiling.
  let plain = createCall({ id: "d", caller: "a", callee: "b",
    now: 0 });
  plain = transition(plain, "ringing", { now: 0 });
  plain = transition(plain, "accepted", { now: 1 });
  plain = transition(plain, "connecting", { now: 2 });
  plain = transition(plain, "connected", { now: 3 });
  assert.equal(expireIfStale(plain, 3 + 4 * 3600_000 - 1).state,
    "connected");
  assert.equal(expireIfStale(plain, 3 + 4 * 3600_000).state,
    "ended");

  // The exported stale table was mutable: any importer could
  // disable expiry process-wide. It is frozen policy now.
  assert.ok(Object.isFrozen(CALL_STALE_MS));
  assert.throws(() => { CALL_STALE_MS.connected = Infinity; },
    TypeError);
  assert.equal(CALL_STALE_MS.connected, 4 * 3600_000);

  // A non-integer now (NaN clock) made every deadline
  // comparison false, so calls never expired.
  assert.equal(expireIfStale(plain, NaN).state, "ended");
});

test("REV-18 staging compose guard: network_mode forms refuse", () => {
  // Only the literal "host" was refused; interpolation,
  // anchors and service:/container: netns sharing passed to
  // the compose invocation (verified with a fake docker), as
  // did duplicate long-syntax host_ip keys (last-wins here)
  // and long-syntax mode: host.
  const checklist = new URL(
    "../../../staging/staging-checklist.mjs", import.meta.url)
    .pathname;
  const run = (compose) => {
    const dir = mkdtempSync(join(tmpdir(), "rev18-compose-"));
    try {
      const log = join(dir, "docker.log");
      writeFileSync(join(dir, "docker"),
        `#!/bin/sh\necho "$@" >> ${log}\nexit 0\n`);
      chmodSync(join(dir, "docker"), 0o755);
      const file = join(dir, "docker-compose.yml");
      writeFileSync(file, compose);
      const env = { ...process.env,
        PATH: dir + ":" + (process.env.PATH ?? ""),
        ADDA_STAGING_CHECKLIST_ACK: "disposable-staging",
        ADDA_STAGING_COMPOSE_FILE: file };
      delete env.ADDA_STAGING_APP_PROFILE;
      const r = spawnSync(process.execPath,
        [checklist, "--execute", "--phase", "compose"],
        { env, encoding: "utf8" });
      return { status: r.status, stderr: r.stderr,
        docker: existsSync(log) ? readFileSync(log, "utf8") : "" };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const db = (extra = "",
      ports = '      - "127.0.0.1:54329:5432"') =>
    `services:\n  db:\n    image: postgres:16\n${extra}` +
    `    ports:\n${ports}\n`;
  for (const [name, compose] of [
    ["interpolated network_mode (the finding)",
      db("    network_mode: ${NETMODE:-host}\n")],
    ["anchored network_mode",
      "x-mode: &mode host\n" + db("    network_mode: *mode\n")],
    ["service netns sharing",
      db("    network_mode: service:other\n")],
    ["container netns sharing",
      db("    network_mode: container:abc\n")],
    ["duplicate long host_ip", db("",
      "      - target: 5432\n        published: 54329\n" +
      "        host_ip: 0.0.0.0\n        host_ip: 127.0.0.1")],
    ["long mode: host", db("",
      "      - target: 5432\n        published: 54329\n" +
      "        host_ip: 127.0.0.1\n        mode: host")],
  ]) {
    const r = run(compose);
    assert.equal(r.status, 2, `${name}: ${r.stderr}`);
    assert.equal(r.docker, "", `${name}: docker must not run`);
  }
  for (const [name, compose] of [
    ["plain loopback", db()],
    ["network_mode bridge", db("    network_mode: bridge\n")],
    ["network_mode none quoted",
      db('    network_mode: "none"\n')],
  ]) {
    const r = run(compose);
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    assert.ok(r.docker.includes("up -d db"), name);
  }
});

test("REV-18 load-soak: NaN/out-of-range args refuse, no false success", () => {
  // --clients abc --duration abc booted a zero-client fixture,
  // ran zero seconds and exited 0 with a null-filled report
  // (verified live). Strict decimal integers, refused rather
  // than clamped/coerced into a different run.
  const script = new URL("../../../scripts/load-soak.mjs",
    import.meta.url).pathname;
  for (const argv of [
    ["--clients", "abc", "--duration", "abc"],
    ["--clients", "0x10"],
    ["--clients", "8.9"],
    ["--clients", "1"],
    ["--clients", "257"],
    ["--duration", "4"],
    ["--duration", "3601"],
    ["--interval-ms", "abc"],
    ["--interval-ms", "249"],
    ["--clients"],
  ]) {
    const r = spawnSync(process.execPath, [script, ...argv],
      { encoding: "utf8", timeout: 30_000 });
    assert.equal(r.status, 2, `${argv.join(" ")}: ${r.stdout}`);
    assert.match(r.stderr, /Refusing --/);
  }
});

test("REV-18 config: comma multi-host DATABASE_URL refuses", () => {
  // "127.0.0.1,db.example" is libpq multi-host syntax (psql/
  // pg_dump given the same URL try the loopback first) while
  // URL/node-pg treat it as one literal hostname, so
  // production reviewed it as a remote TLS host and the
  // local-database check never saw the loopback (verified
  // accepted before the fix).
  // REV-20 union: fixture hosts repointed to
  // adda-sec02-synthetic.com (SEC-02 G1 refuses .example in
  // production, same repoint as the 17 INT-side tests).
  const production = {
    ADDA_MODE: "production", ADDA_IDP: "zitadel",
    ADDA_APP_LINK_HOST: "app.synthetic.adda-sec02-synthetic.com",
    OIDC_ISSUER: "https://id.synthetic.adda-sec02-synthetic.com",
    OIDC_CLIENT_ID: "cid",
    OIDC_CLIENT_SECRET: "synthetic-secret-0123456789",
    OIDC_REDIRECT_URI: "https://app.synthetic.adda-sec02-synthetic.com/cb",
  };
  for (const host of ["127.0.0.1,db.synthetic.example",
      "db.synthetic.example,127.0.0.1",
      "127.0.0.1%2Cdb.synthetic.example"]) {
    assert.throws(() => loadConfig({ ...production,
      DATABASE_URL:
        `postgres://u:p@${host}:5432/adda?sslmode=verify-full` }),
      /DATABASE_URL must specify a PostgreSQL host/, host);
  }
  // The plain reviewed remote shape still validates.
  loadConfig({ ...production,
    DATABASE_URL: "postgres://u:p@db.synthetic.adda-sec02-synthetic.com:5432/" +
      "adda?sslmode=verify-full" });
});
