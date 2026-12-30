// REV-17 adversarial (piece B): adjacent seams to REV-16's
// fail-open fixes — enrollment-lab ADDA_MODE flip after listen
// (REV-16 re-checked only at bind), backup-drill helper
// empty/non-string database override and passwordless-URL
// ambient-password divergence between pgClientConfig and
// pgChildEnv (REV-16 pinned host/user/port only), unbounded
// calls ringMs, and the staging-checklist compose guard
// accepting a bare "5432:5432" publish alongside the loopback
// mapping. Embedded/unit only; flags off; no
// production/crypto/auth/capacity claim.
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync,
  rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEnrollmentLab } from "../enrollment-lab.mjs";
import { createCall } from "../calls.mjs";
import {
  pgChildEnv, pgClientConfig,
} from "../../../scripts/backup-drill.mjs";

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

test("REV-17 enrollment lab: ADDA_MODE re-checked per request", async () => {
  // REV-16 re-checked at listen(); flipping lab -> production
  // after listen still served fixture requests (verified 200
  // begin). Now every request re-checks: 403 unavailable.
  const { publicKey } = generateKeyPairSync("ec",
    { namedCurve: "prime256v1" });
  const spki = publicKey.export({ type: "spki", format: "der" })
    .toString("base64url");
  const saved = process.env.ADDA_MODE;
  process.env.ADDA_MODE = "lab";
  const lab = await createEnrollmentLab(
    { transaction: async () => {} }, { fixture: true, port: 0 });
  try {
    const address = await lab.listen();
    const begin = async () => {
      const res = await fetch(
        `http://127.0.0.1:${address.port}/v1/enrollment-lab`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ version: 1, op: "begin",
            data: { spki, sample: "Rokib" } }),
        });
      return [res.status, await res.json()];
    };
    assert.equal((await begin())[0], 200);
    for (const mode of ["production", "staging", "bogus"]) {
      process.env.ADDA_MODE = mode;
      const [status, body] = await begin();
      assert.equal(status, 403, mode);
      assert.deepEqual(body,
        { version: 1, error: { code: "unavailable" } }, mode);
    }
    // Back in lab (explicit or unset default) it serves again.
    process.env.ADDA_MODE = "lab";
    assert.equal((await begin())[0], 200);
    delete process.env.ADDA_MODE;
    assert.equal((await begin())[0], 200);
  } finally {
    await lab.close();
    if (saved === undefined) delete process.env.ADDA_MODE;
    else process.env.ADDA_MODE = saved;
  }
});

test("REV-17 drill helpers: database override + ambient password", () => {
  const url = new URL("postgres://u:p@127.0.0.1:5432/realdb");
  // Empty/non-string override fell through pg val() to ambient
  // PGDATABASE (verified "" resolving to the ambient database
  // in a pg Client); null silently used the URL database.
  withEnv({ PGDATABASE: "ambient_db" }, () => {
    for (const bad of ["", 0, false, null, {}, []])
      assert.throws(() => pgClientConfig(url, bad),
        /database override/, JSON.stringify(bad));
  });
  assert.equal(pgClientConfig(url, "orbit_drill_x").database,
    "orbit_drill_x");
  assert.equal(pgClientConfig(url).database, "realdb");
  assert.equal(pgClientConfig(
    new URL("postgres://u:p@127.0.0.1:5432/")).database,
    "postgres");

  // Passwordless URL + ambient PGPASSWORD/PGPASSFILE: the pg
  // client authenticated from ambient env while pgChildEnv
  // stripped both. Both helpers now refuse, matching
  // assertAmbientPg on the runDrill path.
  const noPw = new URL("postgres://u@127.0.0.1:5432/realdb");
  withEnv({ PGPASSWORD: "ambient", PGPASSFILE: undefined }, () => {
    assert.throws(() => pgClientConfig(noPw), /PGPASSWORD/);
    assert.throws(() => pgChildEnv(noPw), /PGPASSWORD/);
  });
  withEnv({ PGPASSWORD: undefined,
      PGPASSFILE: "/tmp/ambient.pgpass" }, () => {
    assert.throws(() => pgClientConfig(noPw), /PGPASSFILE/);
    assert.throws(() => pgChildEnv(noPw), /PGPASSFILE/);
  });
  // No ambient source: passwordless (trust-auth loopback)
  // still works and stays pinned to no password.
  withEnv({ PGPASSWORD: undefined, PGPASSFILE: undefined }, () => {
    assert.equal(pgClientConfig(noPw).password, undefined);
    assert.equal(pgChildEnv(noPw).PGPASSWORD, undefined);
  });
  // URL password wins over ambient in both helpers, identically.
  withEnv({ PGPASSWORD: "ambient",
      PGPASSFILE: "/tmp/ambient.pgpass" }, () => {
    assert.equal(pgClientConfig(url).password, "p");
    assert.equal(pgChildEnv(url).PGPASSWORD, "p");
    assert.equal(pgChildEnv(url).PGPASSFILE, undefined);
  });
});

test("REV-17 calls: ringMs capped at 300000, default 45000", () => {
  // Any positive safe integer was accepted: ringMs ~9e15 held
  // both parties busy and retained call state effectively
  // forever, bypassing the ring timeout.
  const base = { id: "c", caller: "a", callee: "b", now: 1000 };
  assert.equal(createCall(base).ringDeadline, 1000 + 45_000);
  assert.equal(createCall({ ...base, ringMs: 300_000 })
    .ringDeadline, 1000 + 300_000);
  assert.equal(createCall({ ...base, ringMs: 1 }).ringDeadline, 1001);
  for (const ringMs of [300_001, 10 ** 12,
      Number.MAX_SAFE_INTEGER - 1000, 0, -1, NaN, Infinity,
      1.5, "45000"])
    assert.throws(() => createCall({ ...base, ringMs }),
      /invalid_call/, String(ringMs));
});

test("REV-17 staging compose guard: bare publish refuses", () => {
  // The guard was substring "127.0.0.1:54329" + explicit
  // 0.0.0.0 only, so loopback + bare "5432:5432" passed and
  // `up -d db` would publish Postgres on all interfaces
  // (verified through to the compose invocation with a fake
  // docker). Every published port must now be loopback-only.
  const checklist = new URL(
    "../../../staging/staging-checklist.mjs", import.meta.url)
    .pathname;
  const run = (compose) => {
    const dir = mkdtempSync(join(tmpdir(), "rev17-compose-"));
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
  const db = (ports) =>
    `services:\n  db:\n    image: postgres:16\n    ports:\n${ports}\n`;
  const loopback = '      - "127.0.0.1:54329:5432"';
  for (const [name, compose] of [
    ["bare alongside loopback (the finding)",
      db(`${loopback}\n      - "5432:5432"`)],
    ["bare unquoted", db(`${loopback}\n      - 5432:5432`)],
    ["bare flow style",
      db('      ["127.0.0.1:54329:5432", "5432:5432"]')
        .replace("ports:\n", "ports: ")],
    ["single container port", db(`${loopback}\n      - "5432"`)],
    ["explicit 0.0.0.0", db('      - "0.0.0.0:54329:5432"')],
    ["explicit [::]", db('      - "[::]:54329:5432"')],
    ["interpolated host port",
      db('      - "${DB_PORT:-54329}:5432"')],
    ["long syntax, no host_ip", db(`${loopback}\n` +
      "      - target: 5432\n        published: 5432")],
    ["long syntax, public host_ip", db(`${loopback}\n` +
      "      - target: 5432\n        published: 5432\n" +
      "        host_ip: 0.0.0.0")],
    ["db mapping only in a comment",
      "# 127.0.0.1:54329:5432\n" +
        db('      - "127.0.0.1:9999:5432"')],
    ["no db mapping at all", db('      - "127.0.0.1:4184:4184"')],
    ["network_mode host bypasses publishing",
      db(loopback).replace("    image: postgres:16\n",
        "    image: postgres:16\n    network_mode: host\n")],
  ]) {
    const r = run(compose);
    assert.equal(r.status, 2, `${name}: ${r.stderr}`);
    assert.equal(r.docker, "", `${name}: docker must not run`);
  }
  for (const [name, compose] of [
    ["loopback db + loopback app",
      db(`${loopback}\n      - "127.0.0.1:4184:4184"`)],
    ["flow loopback",
      db('      ["127.0.0.1:54329:5432"]')
        .replace("ports:\n", "ports: ")],
    ["long syntax loopback db", db(
      "      - target: 5432\n        published: 54329\n" +
      "        host_ip: 127.0.0.1")],
    ["ipv6 loopback extra",
      db(`${loopback}\n      - "[::1]:54329:5432"`)],
  ]) {
    const r = run(compose);
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    assert.ok(r.docker.includes("up -d db"), name);
  }
});
