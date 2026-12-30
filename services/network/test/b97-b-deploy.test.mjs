// B97-B deploy hardening: secret files, DB TLS pinning,
// migration checksum/drift, Caddy edge template, health/
// readiness no-leak, graceful shutdown drain.
// Flags OFF / 0/56 / prod48 unchanged; no deployment here.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import {
  chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { loadConfig, disposableStagingUrl } from "../config.mjs";
import { validateAuthContract } from "../auth-ceremony.mjs";
import { migrate, schemaVersion } from "../database.mjs";
import { createNetworkServer } from "../http.mjs";
import { testDatabase } from "./database-fixture.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)),
  "..", "..", "..");
const SECRET = "file-secret-0123456789abcdef";
const staging = {
  ADDA_MODE: "staging", ADDA_ALLOW_LOCAL_DB: "1",
  DATABASE_URL: "postgres://adda:synthetic@127.0.0.1:54329/adda_staging",
  OIDC_ISSUER: "https://id.example.invalid",
  OIDC_CLIENT_ID: "fixture", OIDC_CLIENT_SECRET: SECRET,
  OIDC_REDIRECT_URI: "https://client.example.invalid/callback",
};
function secretDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "b97-b-secrets-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const write = (dir, name, content, mode) => {
  const path = join(dir, name);
  writeFileSync(path, content);
  if (mode !== undefined) chmodSync(path, mode);
  return path;
};
const refusal = (env) => {
  try { loadConfig(env); } catch (e) {
    assert.equal(e.code, "invalid_config");
    return e;
  }
  assert.fail("expected loadConfig refusal");
};

test("B97-B *_FILE secrets validate like direct values, never serialize", (t) => {
  const dir = secretDir(t);
  const env = { ...staging };
  delete env.OIDC_CLIENT_SECRET;
  delete env.DATABASE_URL;
  env.OIDC_CLIENT_SECRET_FILE = write(dir, "oidc", SECRET + "\n");
  env.DATABASE_URL_FILE = write(dir, "db", staging.DATABASE_URL + "\r\n");
  const config = loadConfig(env);
  assert.equal(config.oidc.hasSecret, true);
  assert.equal(config.oidcClientSecret, SECRET);
  assert.equal(config.databaseUrl, staging.DATABASE_URL);
  assert.deepEqual({ ...config.secretSources },
    { oidcClientSecret: "file", databaseUrl: "file",
      databasePassword: "none" });
  const serialized = JSON.stringify(config);
  assert.ok(!serialized.includes(SECRET));
  assert.ok(!serialized.includes("synthetic@"));
  assert.ok(!Object.keys(config).includes("oidcClientSecret"));
  assert.ok(!Object.keys(config).includes("databaseUrl"));
  // Disposable-staging guard sees the resolved URL.
  assert.equal(disposableStagingUrl(env), staging.DATABASE_URL);
  // Symlink to a regular file is the Docker-secrets norm.
  const link = join(dir, "oidc-link");
  symlinkSync(env.OIDC_CLIENT_SECRET_FILE, link);
  assert.equal(loadConfig({ ...env, OIDC_CLIENT_SECRET_FILE: link })
    .oidcClientSecret, SECRET);
});

test("B97-B DATABASE_PASSWORD_FILE splices exactly, ambiguity refused", (t) => {
  const dir = secretDir(t);
  const password = "p@ss w%rd:1/x";
  const env = { ...staging,
    DATABASE_URL: "postgres://adda@127.0.0.1:54329/adda_staging",
    DATABASE_PASSWORD_FILE: write(dir, "pw", password + "\n") };
  const config = loadConfig(env);
  assert.equal(decodeURIComponent(
    new URL(config.databaseUrl).password), password);
  assert.equal(config.secretSources.databasePassword, "file");
  assert.ok(!JSON.stringify(config).includes(password));
  // URL already carrying a password + password file: refuse.
  assert.match(refusal({ ...staging,
    DATABASE_PASSWORD_FILE: env.DATABASE_PASSWORD_FILE }).message,
    /DATABASE_PASSWORD_FILE requires a passwordless/);
  // Password file with no URL at all: refuse.
  const noUrl = { ...env };
  delete noUrl.DATABASE_URL;
  assert.match(refusal(noUrl).message, /DATABASE_PASSWORD_FILE/);
  // Direct DATABASE_PASSWORD is not a supported source.
  assert.match(refusal({ ...staging,
    DATABASE_PASSWORD: "direct-password-123" }).message,
    /DATABASE_PASSWORD is not supported/);
});

test("B97-B secret-file exact shape fails closed without leaking", (t) => {
  const dir = secretDir(t);
  const good = write(dir, "oidc", SECRET + "\n");
  const cases = [
    // Both sources set: even an unreadable file must refuse,
    // never silently start on the direct value (pre-B97 bug).
    [{ ...staging, OIDC_CLIENT_SECRET_FILE: join(dir, "absent") },
      /must not both be set/],
    [{ ...staging, OIDC_CLIENT_SECRET: "",
      OIDC_CLIENT_SECRET_FILE: good }, /must not both be set/],
    [{ ...staging, DATABASE_URL_FILE: good },
      /DATABASE_URL and DATABASE_URL_FILE must not both be set/],
  ];
  const fileOnly = { ...staging };
  delete fileOnly.OIDC_CLIENT_SECRET;
  for (const [name, path] of [
    ["unreadable", join(dir, "absent")],
    ["empty", write(dir, "empty", "")],
    ["newline-only", write(dir, "nl", "\n")],
    ["oversize", write(dir, "big", "x".repeat(2048))],
    ["directory", dir],
    ["relative", "secrets/oidc"],
    ["world-writable", write(dir, "ww", SECRET, 0o666)],
    ["embedded-newline", write(dir, "two", SECRET + "\nsecond-line\n")],
    ["control-char", write(dir, "ctl", SECRET + "\t\n")],
    ["invalid-utf8", write(dir, "bin", Buffer.from([0xff, 0xfe, 0x41]))],
  ]) cases.push([{ ...fileOnly, OIDC_CLIENT_SECRET_FILE: path },
    /OIDC_CLIENT_SECRET_FILE must name/]);
  cases.push([{ ...fileOnly, OIDC_CLIENT_SECRET_FILE: 42 },
    /OIDC_CLIENT_SECRET_FILE must be a string/]);
  for (const [env, pattern] of cases) {
    const err = refusal(env);
    assert.match(err.message, pattern);
    // Neither path nor content in the refusal (log-safe).
    assert.ok(!err.message.includes(dir), err.message);
    assert.ok(!err.message.includes(SECRET), err.message);
  }
  // File-sourced values get no validation exemptions: a short
  // file secret is refused by the existing deployed checks.
  assert.match(refusal({ ...fileOnly,
    OIDC_CLIENT_SECRET_FILE: write(dir, "short", "short\n") }).message,
    /at least 16/);
});

test("B97-B ceremony resolves OIDC_CLIENT_SECRET_FILE (config parity)", (t) => {
  const dir = secretDir(t);
  const env = {
    ADDA_MODE: "staging", ADDA_IDP: "zitadel",
    OIDC_ISSUER: "https://id.synthetic-tenant.adda-sec02-synthetic.com",
    OIDC_CLIENT_ID: "synthetic-client-id",
    OIDC_REDIRECT_URI:
      "https://app.synthetic.adda-sec02-synthetic.com/auth/callback",
    ADDA_APP_LINK_HOST: "app.synthetic.adda-sec02-synthetic.com",
    OIDC_CLIENT_SECRET_FILE: write(dir, "oidc", SECRET + "\n"),
  };
  assert.equal(validateAuthContract(env).ok, true);
  assert.equal(validateAuthContract(
    { ...env, OIDC_CLIENT_SECRET: SECRET }).ok, false);
  assert.equal(validateAuthContract(
    { ...env, OIDC_CLIENT_SECRET_FILE: join(dir, "absent") }).ok,
    false);
});

test("B97-B remote DB TLS: verify-full only, sslrootcert/ambient PG* refused", () => {
  const production = {
    ADDA_MODE: "production", ADDA_IDP: "zitadel",
    DATABASE_URL: "postgres://adda:synthetic@db.synthetic.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full",
    OIDC_ISSUER: "https://id.synthetic-tenant.adda-sec02-synthetic.com",
    OIDC_CLIENT_ID: "synthetic-client-id",
    OIDC_CLIENT_SECRET: SECRET,
    OIDC_REDIRECT_URI:
      "https://app.synthetic.adda-sec02-synthetic.com/auth/callback",
    ADDA_APP_LINK_HOST: "app.synthetic.adda-sec02-synthetic.com",
  };
  assert.equal(loadConfig(production).deployed, true);
  const url = (suffix) => production.DATABASE_URL.replace(
    "?sslmode=verify-full", suffix);
  for (const [env, pattern] of [
    [{ ...production, DATABASE_URL: url("") }, /sslmode=verify-full/],
    [{ ...production, DATABASE_URL: url("?sslmode=require") },
      /sslmode=verify-full/],
    // no-verify is not even an allowlisted sslmode value.
    [{ ...production, DATABASE_URL: url("?sslmode=no-verify") },
      /host and database/],
    [{ ...production,
      DATABASE_URL: url("?sslmode=verify-full&sslmode=disable") },
      /host and database/],
    // sslrootcert is refused, not honoured: private CA goes in
    // the system store / NODE_EXTRA_CA_CERTS (template docs).
    [{ ...production,
      DATABASE_URL: url("?sslmode=verify-full&sslrootcert=/etc/ca.pem") },
      /host and database/],
    [{ ...production, PGSSLROOTCERT: "/etc/ca.pem" },
      /ambient PGSSLROOTCERT/],
    [{ ...production, DATABASE_URL: url(""), PGSSLMODE: "no-verify" },
      /ambient PGSSLMODE|sslmode=verify-full/],
  ]) assert.match(refusal(env).message, pattern);
});

// Stateful fake ledger for migrate(): records every query.
function fakeLedger(initial = new Map()) {
  const queries = [];
  return { ledger: initial, queries,
    transaction: async (fn) => fn({ query: async (sql, params = []) => {
      queries.push(sql);
      if (sql.includes("pg_advisory_xact_lock")) return { rows: [] };
      if (sql.startsWith("CREATE TABLE")) return { rows: [] };
      if (sql.startsWith("SELECT version, checksum")) {
        const v = params[0];
        return { rows: initial.has(v)
          ? [{ version: v, checksum: initial.get(v) }] : [] };
      }
      if (sql.startsWith("UPDATE orbit_migrations")) {
        initial.set(params[1], params[0]); return { rows: [] };
      }
      if (sql.startsWith("INSERT INTO orbit_migrations")) {
        initial.set(params[0], params[1]); return { rows: [] };
      }
      return { rows: [] };
    } }) };
}
function shippedChecksums() {
  const dir = join(ROOT, "services/network/migrations");
  return readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()
    .map((f) => createHash("sha256")
      .update(readFileSync(join(dir, f))).digest("hex"));
}

test("B97-B migrate records sha256 checksums; re-migrate is a no-op", async () => {
  const checksums = shippedChecksums();
  assert.equal(checksums.length, schemaVersion);
  const db = fakeLedger();
  await migrate(db);
  assert.equal(db.ledger.size, schemaVersion);
  for (let v = 1; v <= schemaVersion; v++)
    assert.equal(db.ledger.get(v), checksums[v - 1]);
  const again = fakeLedger(db.ledger);
  await migrate(again);
  assert.ok(!again.queries.some((q) =>
    q.startsWith("INSERT") || q.startsWith("UPDATE")));
});

test("B97-B migrate refuses checksum drift before applying anything", async () => {
  const checksums = shippedChecksums();
  const ledger = new Map(checksums.map((c, i) => [i + 1, c]));
  ledger.set(1, "0".repeat(64)); // edited applied migration
  const db = fakeLedger(ledger);
  await assert.rejects(migrate(db), /migration_checksum_mismatch/);
  assert.ok(!db.queries.some((q) =>
    q.startsWith("INSERT") || q.startsWith("UPDATE")));
  // Malformed checksum shape is state-invalid, not drift.
  ledger.set(1, "not-a-digest");
  await assert.rejects(migrate(fakeLedger(ledger)),
    /migration_state_invalid/);
});

test("B97-B migrate refuses a gap in applied versions", async () => {
  const checksums = shippedChecksums();
  const ledger = new Map(checksums.map((c, i) => [i + 1, c]));
  ledger.delete(2); // later versions applied over a hole
  const db = fakeLedger(ledger);
  await assert.rejects(migrate(db), /migration_state_invalid/);
  assert.ok(!db.queries.some((q) => q.startsWith("INSERT")));
});

test("B97-B legacy ledger (NULL checksums) backfills, then enforces", async () => {
  const checksums = shippedChecksums();
  const ledger = new Map(checksums.map((_, i) => [i + 1, null]));
  const db = fakeLedger(ledger);
  await migrate(db);
  for (let v = 1; v <= schemaVersion; v++)
    assert.equal(ledger.get(v), checksums[v - 1]);
  assert.equal(db.queries.filter((q) =>
    q.startsWith("UPDATE orbit_migrations")).length, schemaVersion);
});

test("B97-B real embedded DB: checksum column + drift refusal", async (t) => {
  const db = await testDatabase(t); // fresh migrate via fixture
  await migrate(db); // no-op, checksums verify
  await db.transaction((q) => q.query(
    "UPDATE orbit_migrations SET checksum=$1 WHERE version=1",
    ["f".repeat(64)]));
  await assert.rejects(migrate(db), /migration_checksum_mismatch/);
});

test("B97-B Caddy template: TLS floor, header stripping, aligned caps", () => {
  const caddy = readFileSync(
    join(ROOT, "docs/staging/Caddyfile.template"), "utf8");
  const http = readFileSync(
    join(ROOT, "services/network/http.mjs"), "utf8");
  assert.ok(http.includes("64 * 1024")); // backend MAX_BODY
  for (const line of [
    "protocols tls1.2 tls1.3",
    "protocols h1 h2",
    "max_size 64KiB",
    "header_up Host 127.0.0.1:4184",
    "header_up X-Forwarded-For {remote_host}",
    "header_up X-Forwarded-Proto https",
    "header_up -X-Forwarded-Host",
    "header_up -X-Forwarded-Port",
    "header_up -Forwarded",
    "header_up -X-Real-IP",
    "header_up -X-Client-IP",
    "header_up -CF-Connecting-IP",
    "header_up -True-Client-IP",
    "dial_timeout 5s",
    "response_header_timeout 30s",
    'Strict-Transport-Security "max-age=31536000; includeSubDomains"',
    'X-Frame-Options "DENY"',
    'Referrer-Policy "no-referrer"',
    'Cache-Control "no-store"',
    "-Server",
    "-Via",
  ]) assert.ok(caddy.includes(line), line);
  assert.ok(!/max_size 64KB(?!i)/.test(caddy));
  assert.ok(!/Strict-Transport-Security "[^"]*preload/.test(caddy));
});

test("B97-B healthz/readyz leak nothing, carry hardening headers", async () => {
  const app = createNetworkServer({}, {
    readiness: async () => {
      throw new Error("postgres://adda:" + SECRET + "@db.internal");
    },
  });
  const { port } = await app.listen();
  try {
    for (const [path, status, body] of [
      ["/healthz", 200, { version: 1, ok: true }],
      ["/readyz", 503, { version: 1, ready: false }],
    ]) {
      const res = await fetch(`http://127.0.0.1:${port}${path}`);
      assert.equal(res.status, status);
      const text = await res.text();
      assert.deepEqual(JSON.parse(text), body);
      assert.ok(!text.includes(SECRET));
      assert.ok(!text.includes("migrations"));
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("x-frame-options"), "DENY");
      assert.equal(res.headers.get("referrer-policy"), "no-referrer");
      assert.equal(res.headers.get("server"), null);
    }
  } finally { await app.close(); }
});

test("B97-B shutdown drains in-flight work, refuses new, idempotent", async () => {
  let release, active;
  const gate = new Promise((r) => { release = r; });
  const started = new Promise((r) => { active = r; });
  const app = createNetworkServer({
    rotate: async () => { active(); await gate; return { ok: true }; },
  }, {});
  const { port } = await app.listen();
  const url = `http://127.0.0.1:${port}`;
  const inflight = fetch(url + "/v1/session/refresh", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ refresh: "1".repeat(43) }),
  });
  await started;
  const closing = app.close();
  assert.equal(app.close(), closing); // second signal: same drain
  // Drain must wait for the handler, not kill it.
  assert.equal(await Promise.race([
    closing.then(() => true), sleep(40, false)]), false);
  // No new work is accepted while draining.
  await assert.rejects(fetch(url + "/healthz"));
  release();
  const res = await inflight;
  assert.equal(res.status, 200);
  await res.json();
  await closing;
});

test("B97-B shutdown drops idle partial-header sockets promptly", async () => {
  const app = createNetworkServer({}, {});
  const { port } = await app.listen();
  const socket = connect(port, "127.0.0.1");
  socket.on("error", () => {});
  await new Promise((r) => socket.once("connect", r));
  socket.write("GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\n");
  const startedAt = Date.now();
  await app.close(); // must not wait out the 10s headersTimeout
  assert.ok(Date.now() - startedAt < 2000,
    `close took ${Date.now() - startedAt}ms`);
  socket.destroy();
});
