// REV-19 adversarial (piece B): adjacent seams to REV-18's
// fail-open fixes — backup-drill env getter flips (REV-18
// type-checked values it then re-read) plus ambient
// PGSSLNEGOTIATION/PGAPPNAME and unpinned child sslmode, calls
// future-dated createdAt defeating absolute lifetime and
// blocking hangup, staging compose YAML key obfuscation
// (escaped/tagged/complex/flow/merge keys) bypassing the
// network_mode/ports guard, load-soak/checklist argument and
// env-number coercion running a different run than asked,
// config percent-encoded control/colon host aliases reviewed
// as remote, mutable exported flag policy tables (REV-18 froze
// CALL_STALE_MS only), and enrollment per-source cap bypass
// via non-string source identity.
// Embedded/unit only; flags off; no
// production/crypto/auth/capacity claim.
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync,
  rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCall, transition, expireIfStale } from "../calls.mjs";
import { loadConfig } from "../config.mjs";
import { featureFlags, PROTOTYPE_FEATURES, KNOWN_FEATURES,
  CORE_CONTENT_OPS, ACCOUNT_OPS } from "../flags.mjs";
import { enrollment } from "../enrollment.mjs";
import { assertDrillAllowed, pgChildEnv, pgClientConfig }
  from "../../../scripts/backup-drill.mjs";

test("REV-19 drill: env snapshot, ambient negotiation pins", () => {
  // A getter returned "public" for the type check and an
  // object at the schema use, whose second toString()
  // interpolated arbitrary SQL into the counts query
  // (verified). Env is snapshotted once now.
  let reads = 0;
  const evil = { toString: () =>
    'x"."orbit_accounts" UNION SELECT 1; --' };
  const env = {
    ADDA_BACKUP_DRILL_ACK: "disposable-loopback",
    DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
    get ADDA_BACKUP_SCHEMA() {
      return ++reads === 1 ? "public" : evil;
    },
    get ADDA_PG_BIN_DIR() {
      return ++reads === 2 ? "/opt/pg/bin" : "/tmp/evil";
    },
  };
  const checked = assertDrillAllowed(env);
  assert.equal(checked.schema, "public");
  assert.equal(typeof checked.schema, "string");
  assert.equal(checked.binDir, "/opt/pg/bin");
  assert.equal(checked.keep, false);

  // Ambient PGSSLNEGOTIATION reached ConnectionParameters
  // (direct throws against ssl:false) while pgChildEnv
  // stripped it, and the child had no PGSSLMODE pin (libpq
  // prefer = unverified TLS) against the client's ssl:false.
  const url = new URL("postgres://u:p@127.0.0.1:5432/db");
  for (const k of ["PGSSLNEGOTIATION", "PGAPPNAME"]) {
    const saved = process.env[k];
    process.env[k] = k === "PGSSLNEGOTIATION" ? "direct" : "spoof";
    try {
      assert.throws(() => pgClientConfig(url), new RegExp(k), k);
      assert.throws(() => pgChildEnv(url), new RegExp(k), k);
    } finally {
      if (saved === undefined) delete process.env[k];
      else process.env[k] = saved;
    }
  }
  const child = pgChildEnv(url);
  assert.equal(child.PGSSLMODE, "disable");
  assert.equal(child.PGAPPNAME, "adda-backup-drill");
});

test("REV-19 calls: future-dated call expires, hangup works", () => {
  // Clock stepped forward at invite then corrected: every
  // deadline comparison went negative, the call never expired
  // and hangup threw invalid_time (verified), holding both
  // parties busy past the REV-18 absolute lifetime.
  let call = createCall({ id: "c", caller: "a", callee: "b",
    now: 10_000_000 });
  call = transition(call, "ringing", { now: 10_000_000 });
  assert.equal(expireIfStale(call, 0).state, "ended");
  assert.equal(expireIfStale(call, 3_600_000).state, "ended");
  const hung = transition(call, "ended", { now: 0 });
  assert.equal(hung.state, "ended");
  assert.equal(hung.endReason, "hangup");
  // A broken (NaN) clock must not block ending either.
  assert.equal(transition(call, "ended", { now: NaN }).state,
    "ended");
  // Forward transitions still require a sane clock.
  assert.throws(() => transition(call, "accepted", { now: 0 }),
    /invalid_time/);
  // Connected future-dated calls expire the same way.
  let live = transition(call, "accepted", { now: 10_000_100 });
  live = transition(live, "connecting", { now: 10_000_200 });
  live = transition(live, "connected", { now: 10_000_300 });
  assert.equal(expireIfStale(live, 5_000_000).state, "ended");
  assert.equal(expireIfStale(live, 10_000_300).state,
    "connected");
});

test("REV-19 staging compose guard: key obfuscation refuses", () => {
  // Escaped/tagged/complex/flow-mapping/merge keys all reached
  // the compose invocation with host networking or bare
  // publishing the guard never parsed (verified fake docker).
  const checklist = new URL(
    "../../../staging/staging-checklist.mjs", import.meta.url)
    .pathname;
  const run = (compose) => {
    const dir = mkdtempSync(join(tmpdir(), "rev19-compose-"));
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
  const ports = '    ports:\n      - "127.0.0.1:54329:5432"\n';
  const db = (extra = "") =>
    `services:\n  db:\n    image: postgres:16\n${extra}${ports}`;
  for (const [name, compose] of [
    ["escaped network_mode key",
      db('    "network_\\u006dode": host\n')],
    ["tagged network_mode key",
      db("    !!str network_mode: host\n")],
    ["complex network_mode key",
      db("    ? network_mode\n    : host\n")],
    ["escaped ports key bare",
      db() + '  other:\n    image: x\n' +
        '    "\\u0070orts": ["5432:5432"]\n'],
    ["flow-map anchor + merge",
      "x: &x {network_mode: host}\n" +
        db("    <<: *x\n")],
    ["flow service network_mode",
      "services:\n  db: {image: postgres:16, " +
        "network_mode: host}\n" + ports],
    ["pid/ipc host namespaces",
      db("    pid: host\n    ipc: host\n")],
    ["privileged", db("    privileged: true\n")],
  ]) {
    const r = run(compose);
    assert.equal(r.status, 2, `${name}: ${r.stderr}`);
    assert.equal(r.docker, "", `${name}: docker must not run`);
  }
  for (const [name, compose] of [
    ["plain loopback", db()],
    ["flow ports loopback",
      'services:\n  db:\n    image: postgres:16\n' +
      '    ports: ["127.0.0.1:54329:5432"]\n'],
    ["pid private", db('    pid: "private"\n')],
  ]) {
    const r = run(compose);
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    assert.ok(r.docker.includes("up -d db"), name);
  }
});

test("REV-19 load-soak/checklist: strict args, no silent default run", () => {
  // --clients=2, typo'd/unknown/duplicate flags and positional
  // args were ignored and the default 16-client/60 s run
  // booted instead (verified: none refused). Checklist args
  // and ADDA_LOAD_* env numbers coerced the same way.
  const soak = new URL("../../../scripts/load-soak.mjs",
    import.meta.url).pathname;
  for (const argv of [
    ["--clients=2", "--duration=5"],
    ["--clints", "2"],
    ["--clients", "2", "--clients", "64"],
    ["positional"],
    ["--clients", "2", "--bogus", "x"],
    ["--json"],
  ]) {
    const r = spawnSync(process.execPath, [soak, ...argv],
      { encoding: "utf8", timeout: 30_000 });
    assert.equal(r.status, 2, `${argv.join(" ")}: ${r.stdout}`);
    assert.match(r.stderr, /Refusing/);
  }
  const checklist = new URL(
    "../../../staging/staging-checklist.mjs", import.meta.url)
    .pathname;
  for (const argv of [
    ["--bogus"],
    ["--execut"],
    ["--phase", "compose", "--phase", "load"],
    ["positional"],
    ["--phase"],
  ]) {
    const r = spawnSync(process.execPath, [checklist, ...argv],
      { encoding: "utf8", timeout: 30_000 });
    assert.equal(r.status, 2, `${argv.join(" ")}: ${r.stdout}`);
  }
  const r = spawnSync(process.execPath,
    [checklist, "--execute", "--phase", "load"],
    { encoding: "utf8", timeout: 30_000,
      env: { ...process.env,
        ADDA_STAGING_CHECKLIST_ACK: "disposable-staging",
        ADDA_LOAD_CLIENTS: "0x40", ADDA_LOAD_DURATION_S: "10" } });
  assert.equal(r.status, 2, r.stdout);
  assert.match(r.stderr, /ADDA_LOAD_CLIENTS/);
});

test("REV-19 config: encoded control/colon host aliases refuse", () => {
  // "127.0.0.1%00.evil.example" etc. decoded to a host with an
  // embedded NUL/space/colon — libpq truncation resolves the
  // loopback prefix — while production reviewed a remote TLS
  // hostname (verified accepted before the fix).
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
  for (const host of ["127.0.0.1%00.evil.example",
      "localhost%00.evil.example",
      "127.0.0.1%20.evil.example",
      "127.0.0.1%3a5432.evil.example",
      "db.synthetic.example%00"]) {
    assert.throws(() => loadConfig({ ...production,
      DATABASE_URL:
        `postgres://u:p@${host}:5432/adda?sslmode=verify-full` }),
      /DATABASE_URL must specify a PostgreSQL host/, host);
  }
  // Plain remote and the staging unix-socket shape still work.
  loadConfig({ ...production,
    DATABASE_URL: "postgres://u:p@db.synthetic.adda-sec02-synthetic.com:5432/" +
      "adda?sslmode=verify-full" });
  loadConfig({ ...production, ADDA_MODE: "staging",
    ADDA_ALLOW_LOCAL_DB: "1", ADDA_IDP: "",
    ADDA_APP_LINK_HOST: "",
    OIDC_ISSUER: "https://id.example.invalid",
    OIDC_REDIRECT_URI: "https://client.example.invalid/cb",
    DATABASE_URL:
      "postgres://u:p@%2Fvar%2Frun%2Fpostgresql/adda" });
});

test("REV-19 flags: exported policy tables frozen", () => {
  // Emptying PROTOTYPE_FEATURES re-enabled every prototype in
  // production (verified snapshot b01..a07 true).
  for (const table of [PROTOTYPE_FEATURES, KNOWN_FEATURES,
      CORE_CONTENT_OPS, ACCOUNT_OPS])
    assert.ok(Object.isFrozen(table));
  assert.throws(() => { PROTOTYPE_FEATURES.length = 0; },
    TypeError);
  assert.throws(() => { ACCOUNT_OPS.push("send"); }, TypeError);
  const prod = featureFlags("b05:on", "production", true);
  assert.equal(prod.enabled("b05"), false);
  assert.equal(prod.opEnabled("send"), false);
  assert.equal(prod.snapshot().b01, false);
});

test("REV-19 enrollment: per-source cap needs a string source", async () => {
  // Fresh-object sources bypassed the per-source pending cap
  // by identity comparison (verified 12/12 vs 10/12).
  const spki = () => generateKeyPairSync("ec",
    { namedCurve: "prime256v1" }).publicKey
    .export({ type: "spki", format: "der" }).toString("base64url");
  const auth = await enrollment(
    { transaction: async () => { throw new Error("no db"); } },
    { fixture: true });
  for (const bad of [{}, 123, null, "", "x".repeat(129)])
    await assert.rejects(auth.begin(spki(), "Maya", bad),
      (e) => e.code === "sign_in");
  let ok = 0;
  for (let i = 0; i < 12; i++) {
    try { await auth.begin(spki(), "Maya", "1.2.3.4"); ok++; }
    catch { /* cap */ }
  }
  assert.equal(ok, 10);
});
