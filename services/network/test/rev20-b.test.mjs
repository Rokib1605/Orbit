// REV-20 adversarial (piece B): adjacent seams to REV-19's
// fail-open fixes — backup-drill lenient optional env
// (KEEP=true silently dropped the drill DB, empty bin dir
// fell back to PATH), calls future-dated endedAt/invite
// timestamps surviving a clock correction, staging compose
// flow/anchored/tagged privileged + host namespaces the
// REV-19 arms were narrower than, checklist --help+--execute
// false success / app-profile coercion / health redirects,
// load-soak ambient flag re-derivation + pacing sleep past
// --duration, config ambient PGAPPNAME/PGSSLNEGOTIATION/
// PGHOSTADDR/PGSSLROOTCERT + encoded user/db/host delimiters
// + allowlisted param values unchecked, p3_* missing from
// the synthetic-only flag arm, and enrollment cap bypass by
// concurrency (caps counted settled entries only), source
// whitespace/control aliasing, and broken-clock ceremonies.
// Embedded/unit only; flags off; no
// production/crypto/auth/capacity claim.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync,
  rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callService } from "../calls.mjs";
import { loadConfig } from "../config.mjs";
import { featureFlags } from "../flags.mjs";
import { enrollment } from "../enrollment.mjs";
import { assertDrillAllowed }
  from "../../../scripts/backup-drill.mjs";

test("REV-20 drill: optional env values are strict", () => {
  // KEEP=true/yes silently meant drop (verified keep=false),
  // the destructive opposite of the operator's ask; an empty
  // bin dir silently fell back to PATH tools.
  const base = { ADDA_BACKUP_DRILL_ACK: "disposable-loopback",
    DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db" };
  for (const extra of [{ ADDA_BACKUP_DRILL_KEEP: "true" },
      { ADDA_BACKUP_DRILL_KEEP: "yes" },
      { ADDA_BACKUP_DRILL_KEEP: "" },
      { ADDA_PG_BIN_DIR: "" }])
    assert.throws(() => assertDrillAllowed({ ...base, ...extra }),
      /refused: ADDA_(BACKUP_DRILL_KEEP|PG_BIN_DIR)/,
      JSON.stringify(extra));
  assert.equal(assertDrillAllowed(
    { ...base, ADDA_BACKUP_DRILL_KEEP: "1" }).keep, true);
  assert.equal(assertDrillAllowed(
    { ...base, ADDA_BACKUP_DRILL_KEEP: "0" }).keep, false);
  assert.equal(assertDrillAllowed(
    { ...base, ADDA_PG_BIN_DIR: "/opt/pg/bin" }).binDir,
    "/opt/pg/bin");
});

test("REV-20 calls: future endedAt/invite stamps reclaim", async () => {
  // REV-19 fixed future createdAt; a call ENDED while the
  // clock was stepped forward stamps a future endedAt, and
  // after correction sweep retained it + its signal queue
  // indefinitely (verified removed=0). Invite timestamps
  // from the stepped clock rate-limited the account forever.
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  const db = { transaction: async (w) =>
    w({ query: async () => ({ rows: [{ ok: 1 }] }) }) };
  let now = 10_000_000_000;
  const svc = callService(db,
    async () => ({ accountId: A, deviceId: "d-a" }), () => now);
  const inv = await svc.invite("x", { callee: B });
  await svc.hangup("x", { id: inv.id });
  now = 1_000_000; // clock corrected far backward
  assert.equal(svc.sweep(), 1);
  await assert.rejects(svc.state("x", { id: inv.id }),
    (e) => e.code === "unavailable");

  let now2 = 10_000_000_000;
  const svc2 = callService(db,
    async () => ({ accountId: A, deviceId: "d-a" }), () => now2);
  for (let i = 0; i < 10; i++) {
    const c = await svc2.invite("x", { callee: B });
    await svc2.cancel("x", { id: c.id });
  }
  now2 = 1_000_000;
  assert.equal((await svc2.invite("x", { callee: B })).state,
    "ringing");
});

test("REV-20 staging compose guard: flow/anchored privilege", () => {
  // Flow privileged/pid, anchored/tagged/aliased privileged
  // values, userns_mode: host, and escaped/tagged keys inside
  // a flow mapping all reached the compose invocation
  // (verified fake docker); REV-19's arms were narrower here.
  const checklist = new URL(
    "../../../staging/staging-checklist.mjs", import.meta.url)
    .pathname;
  const run = (compose) => {
    const dir = mkdtempSync(join(tmpdir(), "rev20-compose-"));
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
    ["flow privileged",
      "services:\n  db: {image: postgres:16, " +
        "privileged: true}\n" + ports],
    ["flow pid host",
      "services:\n  db: {image: postgres:16, pid: host}\n" +
        ports],
    ["privileged anchor value",
      db("    privileged: &t true\n")],
    ["privileged tagged value",
      db("    privileged: !!bool true\n")],
    ["privileged alias",
      "x: &t true\n" + db("    privileged: *t\n")],
    ["privileged empty", db("    privileged:\n")],
    ["userns_mode host", db("    userns_mode: host\n")],
    ["flow escaped network_mode key",
      'services:\n  db: {image: postgres:16, ' +
        '"network_\\u006dode": host}\n' + ports],
    ["flow tagged network_mode key",
      "services:\n  db: {image: postgres:16, " +
        "!!str network_mode: host}\n" + ports],
    ["flow merge key",
      "x: &x {image: postgres:16}\n" +
        "services:\n  db: {<<: *x}\n" + ports],
  ]) {
    const r = run(compose);
    assert.equal(r.status, 2, `${name}: ${r.stderr}`);
    assert.equal(r.docker, "", `${name}: docker must not run`);
  }
  for (const [name, compose] of [
    ["plain loopback", db()],
    ["privileged false", db("    privileged: false\n")],
  ]) {
    const r = run(compose);
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    assert.ok(r.docker.includes("up -d db"), name);
  }
});

test("REV-20 checklist: help/profile strict, health no redirect",
  async () => {
    const checklist = new URL(
      "../../../staging/staging-checklist.mjs", import.meta.url)
      .pathname;
    // --help + --execute exited 0 executing nothing (verified).
    let r = spawnSync(process.execPath,
      [checklist, "--execute", "--phase", "compose", "--help"],
      { encoding: "utf8", env: { ...process.env,
        ADDA_STAGING_CHECKLIST_ACK: "disposable-staging" } });
    assert.equal(r.status, 2, r.stdout);
    r = spawnSync(process.execPath, [checklist, "--help"],
      { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    // APP_PROFILE=true silently meant off (verified exit 0).
    r = spawnSync(process.execPath,
      [checklist, "--phase", "compose"],
      { encoding: "utf8", env: { ...process.env,
        ADDA_STAGING_APP_PROFILE: "true" } });
    assert.equal(r.status, 2, r.stdout);

    // Health fetch followed redirects to an unagreed target.
    const target = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise((resolve) =>
      target.listen(0, "127.0.0.1", resolve));
    const front = createServer((req, res) => {
      if (req.url === "/healthz") {
        res.writeHead(302, { location:
          `http://127.0.0.1:${target.address().port}/healthz` });
        res.end();
      } else {
        res.writeHead(200,
          { "content-type": "application/json" });
        res.end("{}");
      }
    });
    await new Promise((resolve) =>
      front.listen(0, "127.0.0.1", resolve));
    try {
      const out = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath,
          [checklist, "--execute", "--phase", "health"],
          { env: { ...process.env,
            ADDA_STAGING_CHECKLIST_ACK: "disposable-staging",
            PORT: String(front.address().port) } });
        let stdout = "", stderr = "";
        child.stdout.on("data", (d) => { stdout += d; });
        child.stderr.on("data", (d) => { stderr += d; });
        child.on("error", reject);
        child.on("close", (status) =>
          resolve({ status, stdout, stderr }));
      });
      assert.equal(out.status, 1, out.stdout + out.stderr);
      assert.match(out.stdout, /GET \/healthz: status=302/);
    } finally {
      front.close();
      target.close();
    }
  });

test("REV-20 load-soak: ambient flags pinned, duration honoured",
  () => {
    // Ambient ADDA_MODE=production made every op unavailable
    // (verified n=0 samples, exit 1) and --interval-ms 60000
    // slept ~60 s past a 5 s duration (verified still running
    // at 25 s). One run proves both: pinned lab flags succeed
    // and the pacing sleep caps at the deadline.
    const soak = new URL("../../../scripts/load-soak.mjs",
      import.meta.url).pathname;
    const r = spawnSync(process.execPath,
      [soak, "--clients", "2", "--duration", "5",
        "--interval-ms", "60000", "--host", "127.0.0.1"],
      { encoding: "utf8", timeout: 55_000,
        env: { ...process.env, ADDA_MODE: "production",
          ADDA_FLAGS: "core:off,b01:off" } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const report = JSON.parse(
      r.stdout.slice(r.stdout.indexOf("{\n")));
    assert.deepEqual(report.errors, {});
    assert.ok(report.latencyMs.send.n >= 1,
      JSON.stringify(report.latencyMs));
  });

test("REV-20 config: ambient PG, encoded parts, param values",
  () => {
    const production = {
      ADDA_MODE: "production", ADDA_IDP: "zitadel",
      ADDA_APP_LINK_HOST: "app.synthetic.adda-sec02-synthetic.com",
      OIDC_ISSUER: "https://id.synthetic.adda-sec02-synthetic.com",
      OIDC_CLIENT_ID: "cid",
      OIDC_CLIENT_SECRET: "synthetic-secret-0123456789",
      OIDC_REDIRECT_URI: "https://app.synthetic.adda-sec02-synthetic.com/cb",
    };
    const good = "postgres://u:p@db.synthetic.adda-sec02-synthetic.com:5432/" +
      "adda?sslmode=verify-full";
    // PGAPPNAME/PGSSLNEGOTIATION reached a pg Client built as
    // database.mjs builds it (verified spoof/direct);
    // PGHOSTADDR/PGSSLROOTCERT are the libpq equivalents.
    for (const k of ["PGAPPNAME", "PGSSLNEGOTIATION",
        "PGHOSTADDR", "PGSSLROOTCERT"])
      assert.throws(() => loadConfig(
        { ...production, DATABASE_URL: good, [k]: "x" }),
        new RegExp(k), k);
    for (const [name, url] of [
      ["db name NUL",
        "postgres://u:p@db.synthetic.adda-sec02-synthetic.com:5432/" +
          "adda%00evil?sslmode=verify-full"],
      ["user NUL",
        "postgres://admin%00x:p@db.synthetic.adda-sec02-synthetic.com:5432/" +
          "adda?sslmode=verify-full"],
      ["db name slash",
        "postgres://u:p@db.synthetic.adda-sec02-synthetic.com:5432/" +
          "adda%2Fevil?sslmode=verify-full"],
      ["host mid-slash",
        "postgres://u:p@db.example%2Fevil.example:5432/" +
          "adda?sslmode=verify-full"],
      ["host brackets",
        "postgres://u:p@%5Bdb.example%5D:5432/" +
          "adda?sslmode=verify-full"],
      ["host dollar",
        "postgres://u:p@db$evil.example:5432/" +
          "adda?sslmode=verify-full"],
      ["sslnegotiation bogus", good + "&sslnegotiation=bogus"],
      ["application_name NUL",
        good + "&application_name=a%00b"],
    ])
      assert.throws(() => loadConfig(
        { ...production, DATABASE_URL: url }),
        /DATABASE_URL must specify a PostgreSQL host/, name);
    assert.throws(() => loadConfig({ ...production,
      ADDA_DB_TLS_ACK: "1",
      DATABASE_URL: "postgres://u:p@db.synthetic.adda-sec02-synthetic.com:5432/" +
        "adda?sslmode=bogus" }),
      /DATABASE_URL must specify a PostgreSQL host/);
    // Reviewed shapes still validate.
    loadConfig({ ...production, DATABASE_URL: good +
      "&sslnegotiation=direct&application_name=adda" });
    loadConfig({ ...production,
      DATABASE_URL: "postgres://user%40tenant:p@" +
        "db.synthetic.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full" });
    loadConfig({ ...production, ADDA_MODE: "staging",
      ADDA_ALLOW_LOCAL_DB: "1", ADDA_IDP: "",
      ADDA_APP_LINK_HOST: "",
      OIDC_ISSUER: "https://id.example.invalid",
      OIDC_REDIRECT_URI: "https://client.example.invalid/cb",
      DATABASE_URL:
        "postgres://u:p@%2Fvar%2Frun%2Fpostgresql/adda" });
  });

test("REV-20 flags: p3_* synthetic-only like privacy", () => {
  // p3_vault:on enabled in staging without the synthetic ack
  // (verified) and config accepted it in production.
  assert.equal(featureFlags("p3_vault:on", "staging", false)
    .enabled("p3_vault"), false);
  assert.equal(featureFlags("p3_vault:on", "staging", true)
    .enabled("p3_vault"), true);
  assert.equal(featureFlags("p3_vault:on", "production", true)
    .enabled("p3_vault"), false);
  assert.equal(featureFlags("p3_vault:on", "lab", false)
    .enabled("p3_vault"), true);
  const production = {
    ADDA_MODE: "production", ADDA_IDP: "zitadel",
    ADDA_APP_LINK_HOST: "app.synthetic.adda-sec02-synthetic.com",
    OIDC_ISSUER: "https://id.synthetic.adda-sec02-synthetic.com",
    OIDC_CLIENT_ID: "cid",
    OIDC_CLIENT_SECRET: "synthetic-secret-0123456789",
    OIDC_REDIRECT_URI: "https://app.synthetic.adda-sec02-synthetic.com/cb",
    DATABASE_URL: "postgres://u:p@db.synthetic.adda-sec02-synthetic.com:5432/" +
      "adda?sslmode=verify-full",
    ADDA_FLAGS: "p3_vault:on",
  };
  assert.throws(() => loadConfig(production), /p3_vault/);
  const staging = { ...production, ADDA_MODE: "staging",
    ADDA_ALLOW_LOCAL_DB: "1", ADDA_IDP: "",
    ADDA_APP_LINK_HOST: "",
    OIDC_ISSUER: "https://id.example.invalid",
    OIDC_REDIRECT_URI: "https://client.example.invalid/cb",
    DATABASE_URL: "postgres://u:p@127.0.0.1:54329/adda_staging" };
  assert.throws(() => loadConfig(staging), /p3_vault/);
  loadConfig({ ...staging, ADDA_SYNTHETIC_DATA: "1" });
});

test("REV-20 enrollment: concurrent caps, source alias, clock",
  async () => {
    const spki = () => generateKeyPairSync("ec",
      { namedCurve: "prime256v1" }).publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64url");
    const noDb = { transaction: async () => {
      throw new Error("no db"); } };
    // Caps counted settled entries only: concurrent begins
    // all passed (verified 30/30 source, 12/12 key).
    const auth = await enrollment(noDb, { fixture: true });
    const bySource = await Promise.allSettled(
      Array.from({ length: 30 },
        () => auth.begin(spki(), "Maya", "1.2.3.4")));
    assert.equal(bySource.filter(
      (r) => r.status === "fulfilled").length, 10);
    const auth2 = await enrollment(noDb, { fixture: true });
    const same = spki();
    const byKey = await Promise.allSettled(
      Array.from({ length: 12 },
        (_, i) => auth2.begin(same, "Maya", "10.0.0." + i)));
    assert.equal(byKey.filter(
      (r) => r.status === "fulfilled").length, 3);
    // Whitespace/control suffixes aliased one source into
    // many buckets (verified 110 begins at cap 10).
    const auth3 = await enrollment(noDb, { fixture: true });
    for (const bad of ["1.2.3.4 ", " 1.2.3.4", "1.2.3.4\t",
        "1.2.3.4\n", "1.2.3.4\u00a0", "1.2.3.4\u200b",
        "1.2.3.4\0", "1.2.3.4\u0001"])
      await assert.rejects(auth3.begin(spki(), "Maya", bad),
        (e) => e.code === "sign_in", JSON.stringify(bad));
    // Broken clock: NaN deadline never purged (verified
    // accepted); future-dated pending purged after correction.
    const auth4 = await enrollment(noDb,
      { fixture: true, clock: () => NaN });
    await assert.rejects(auth4.begin(spki(), "Maya", "1.2.3.4"),
      (e) => e.code === "sign_in");
    let now = 10_000_000;
    const auth5 = await enrollment(noDb,
      { fixture: true, clock: () => now });
    for (let i = 0; i < 10; i++)
      await auth5.begin(spki(), "Maya", "1.2.3.4");
    now = 0; // corrected: future-dated ceremonies reclaim
    await auth5.begin(spki(), "Maya", "1.2.3.4");
  });
