// B98-C: backup manifest/checksum, retention planner (dry-run,
// never deletes), restore verification checklist, offline
// lockfile audit, secrets-in-repo scan, log-redaction + flag-off
// spot checks. No deploy, no database, no network: advisory
// status is NOT proven here (npm audit 403s in this environment;
// auditLockfile proves pinned/registry/integrity shape only).
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  auditLockfile, createBackupManifest, parseBackupManifest,
  planBackupRetention, restoreVerificationChecklist,
  scanForRepoSecrets, verifyArchiveChecksum, SECRET_SCAN_ALLOWLIST,
} from "../../../scripts/backup-manifest.mjs";
import { featureFlags } from "../flags.mjs";
import { redactForLog, scrubString } from "../log-redaction.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
// database.mjs schemaVersion == migration file count; derived
// from disk so this suite runs without installed dependencies
// (pg) and cross-checks the ledger expectation against files.
const schemaVersion = readdirSync(join(ROOT, "services/network/migrations"))
  .filter((f) => /^\d{3}-.*\.sql$/.test(f)).length;
const DAY = 24 * 3600_000;
const NOW = Date.parse("2026-12-29T00:00:00Z");
const counts = (over = {}) => ({
  orbit_migrations: schemaVersion, orbit_accounts: 5,
  orbit_devices: 7, orbit_sessions: 3, orbit_events: 42, ...over,
});
const manifest = (id, ageDays, verified = true, over = {}) =>
  createBackupManifest({
    id, createdAt: new Date(NOW - ageDays * DAY).toISOString(),
    schemaVersion, archiveBytes: Buffer.from(`dump-${id}`),
    counts: counts(), verified, now: NOW, ...over,
  });

test("B98-C manifest records checksum/counts and detects tampering", () => {
  const bytes = Buffer.from("synthetic-dump-bytes");
  const m = createBackupManifest({
    id: "adda-2026-12-29", createdAt: "2026-12-29T00:00:00Z",
    schemaVersion, archiveBytes: bytes, counts: counts(),
    verified: true, commit: "abcdef1", now: NOW,
  });
  assert.equal(m.archive.bytes, bytes.length);
  assert.match(m.archive.sha256, /^[0-9a-f]{64}$/);
  assert.equal(verifyArchiveChecksum(m, bytes).ok, true);
  assert.equal(verifyArchiveChecksum(m, Buffer.from("synthetic-dump-byteX")).ok, false);
  assert.equal(verifyArchiveChecksum(m, Buffer.from("short")).ok, false);
  assert.equal(Object.isFrozen(m), true);
  // Round-trips through JSON (stored next to the dump).
  assert.deepEqual(parseBackupManifest(JSON.parse(JSON.stringify(m))), m);
});

test("B98-C manifest refuses secrets, gapped ledger, unsafe ids", () => {
  const base = {
    id: "b1", createdAt: "2026-12-29T00:00:00Z", schemaVersion,
    archiveBytes: Buffer.from("x"), counts: counts(), now: NOW,
  };
  for (const bad of [
    { ...base, databaseUrl: "postgres://u:p@h/db" },
    { ...base, password: "hunter2" },
    { ...base, counts: counts({ orbit_migrations: schemaVersion - 1 }) },
    { ...base, counts: counts({ orbit_events: -1 }) },
    { ...base, counts: { orbit_migrations: schemaVersion } },
    { ...base, id: "../escape" },
    { ...base, id: "UPPER" },
    { ...base, archiveBytes: Buffer.alloc(0) },
    { ...base, createdAt: "2027-01-01T00:00:00Z" },
    { ...base, verified: false, verifiedAt: "2026-12-29T00:00:00Z" },
    { ...base, commit: "not-hex!" },
  ]) assert.throws(() => createBackupManifest(bad), /refused:/);
});

test("B98-C retention never deletes last verified / younger-than-RPO", () => {
  const plan = planBackupRetention([
    manifest("newest-verified", 0.5),
    manifest("young-unverified", 0.5, false),
    manifest("verified-2", 10),
    manifest("verified-3", 20),
    manifest("verified-old", 60),
    manifest("unverified-old", 60, false),
  ], { now: NOW, rpoMs: DAY, keepVerified: 3, maxAgeMs: 30 * DAY });
  assert.equal(plan.dryRun, true, "dry-run is the default");
  assert.equal(plan.executeSupported, false);
  assert.deepEqual(plan.deleteCandidates.map((d) => d.id).sort(),
    ["unverified-old", "verified-old"]);
  const reason = Object.fromEntries(plan.keep.map((k) => [k.id, k.reason]));
  assert.equal(reason["newest-verified"], "last-verified");
  assert.equal(reason["young-unverified"], "younger-than-rpo");
  assert.equal(plan.remainingVerified, 3);
});

test("B98-C retention with no verified backup deletes nothing", () => {
  const plan = planBackupRetention(
    [manifest("u1", 90, false), manifest("u2", 120, false)],
    { now: NOW, maxAgeMs: 30 * DAY });
  assert.equal(plan.deleteCandidates.length, 0);
  assert.ok(plan.keep.every((k) => k.reason === "no-verified-restore-point"));
  const future = planBackupRetention(
    [manifest("v", 1), createBackupManifest({
      id: "future", createdAt: new Date(NOW + DAY).toISOString(),
      schemaVersion, archiveBytes: Buffer.from("f"), counts: counts(),
      verified: false })],
    { now: NOW, maxAgeMs: DAY, rpoMs: 0, keepVerified: 1 });
  assert.equal(future.keep.find((k) => k.id === "future").reason,
    "future-dated-clock-skew");
  assert.throws(() => planBackupRetention(
    [manifest("dup", 1), manifest("dup", 2)], { now: NOW }), /duplicate/);
  assert.throws(() => planBackupRetention([], { now: NOW, rpoMs: 2 * DAY, maxAgeMs: DAY }),
    /maxAgeMs/);
  assert.throws(() => planBackupRetention([], { now: NOW, keepVerified: 0 }),
    /keepVerified/);
});

test("B98-C restore checklist passes only on exact evidence", () => {
  const bytes = Buffer.from("dump-checklist");
  const m = createBackupManifest({
    id: "restore-me", createdAt: "2026-12-29T00:00:00Z",
    schemaVersion, archiveBytes: bytes, counts: counts(),
    verified: true, now: NOW,
  });
  const good = {
    manifest: m, archiveBytes: bytes, expectedSchemaVersion: schemaVersion,
    restored: { schemaVersion, counts: counts(),
      readiness: { ready: true, migrations: schemaVersion } },
  };
  assert.equal(restoreVerificationChecklist(good).ok, true);
  const cases = [
    [{ ...good, restored: { ...good.restored, counts: counts({ orbit_events: 41 }) } },
      "count-orbit_events"],
    [{ ...good, expectedSchemaVersion: schemaVersion - 1 },
      "schema-not-ahead-of-code"],
    [{ ...good, restored: { ...good.restored, readiness: { ready: false, migrations: 0 } } },
      "readiness"],
    [{ ...good, archiveBytes: undefined }, "archive-checksum"],
    [{ ...good, restored: { ...good.restored,
        counts: { ...counts(), orbit_secret: 1 } } }, "counts-no-unknown-tables"],
    [{ ...good, manifest: { ...m, schemaVersion: schemaVersion + 1 } },
      "manifest-valid"],
  ];
  for (const [input, failure] of cases) {
    const r = restoreVerificationChecklist(input);
    assert.equal(r.ok, false, failure);
    assert.ok(r.failures.includes(failure), `${failure} in ${r.failures}`);
  }
  // Attested checksum (bytes not re-supplied) is labelled, not hidden.
  const attested = restoreVerificationChecklist({ ...good,
    archiveBytes: undefined,
    restored: { ...good.restored, checksumVerified: true } });
  assert.equal(attested.ok, true);
  assert.match(attested.checks.find((c) => c.name === "archive-checksum").detail,
    /attested/);
});

test("B98-C offline lockfile audit: real tree is pinned/registry-only", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "services/network/package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(ROOT, "services/network/package-lock.json"), "utf8"));
  const r = auditLockfile(pkg, lock);
  assert.deepEqual(r.findings, []);
  assert.equal(r.ok, true);
  assert.deepEqual({ ...r.summary, licenses: { ...r.summary.licenses } }, {
    directProd: 3, directDev: 1, packages: 18, prodPackages: 17,
    devOnly: 1, optional: 1, installScripts: 0,
    licenses: { "Apache-2.0": 1, MIT: 15, ISC: 2 },
    advisoryStatus: "not-checked-by-this-tool (offline shape audit only)",
  });
});

test("B98-C offline lockfile audit catches supply-chain drift", () => {
  const pkg = { name: "x", dependencies: { a: "^1.0.0", b: "2.0.0" },
    scripts: { postinstall: "curl evil" } };
  const lock = { lockfileVersion: 3, packages: {
    "": { dependencies: { a: "^1.0.0", b: "2.0.0" } },
    "node_modules/a": { version: "1.2.3",
      resolved: "git+https://example.invalid/a.git",
      hasInstallScript: true },
    "node_modules/b": { version: "2.0.0",
      resolved: "https://registry.npmjs.org/b/-/b-2.0.0.tgz",
      integrity: "sha512-" + "A".repeat(86) + "==", license: "GPL-3.0-only",
      dependencies: { c: "file:../c" } },
  } };
  const codes = auditLockfile(pkg, lock).findings.map((f) => f.code);
  for (const code of ["unpinned-direct", "root-install-script",
    "non-registry-resolved", "missing-integrity", "install-script",
    "missing-license", "unknown-license", "git-or-file-dep"])
    assert.ok(codes.includes(code), code);
});

test("B98-C secret scan flags real shapes, allowlists templates only", () => {
  const key = "-----BEGIN " + "PRIVATE KEY-----";
  const url = "postgres" + "://adda:Sup3rSecretValue@db.example.invalid/adda";
  const r = scanForRepoSecrets([
    { path: "services/network/evil.mjs", text: `const u="${url}";\n${key}` },
    { path: "services/network/test/fixture.test.mjs", text: `const u="${url}";` },
    { path: "docs/ADDA_STAGING.md", text: `export X=${url}` },
  ]);
  assert.deepEqual(r.findings.map((f) => f.pattern).sort(),
    ["credentialed-url", "private-key"]);
  assert.equal(r.fixtureUrlsSkipped, 1);
  assert.equal(r.allowlisted.length, 1);
  assert.ok(!JSON.stringify(r).includes("Sup3rSecretValue"),
    "findings must never echo the secret");
});

test("B98-C secret scan over the whole tree finds no unallowlisted secret", () => {
  const files = [];
  const binary = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|dump|bin|wasm)$/i;
  (function visit(dir) {
    for (const name of readdirSync(dir).sort()) {
      if (name === "node_modules" || name === ".git") continue;
      const p = join(dir, name), st = statSync(p);
      if (st.isDirectory()) visit(p);
      else if (st.isFile() && !binary.test(name) && st.size <= 2 * 1024 * 1024)
        files.push({ path: relative(ROOT, p), text: readFileSync(p, "utf8") });
    }
  })(ROOT);
  const r = scanForRepoSecrets(files);
  assert.deepEqual(r.findings, []);
  assert.ok(r.filesScanned > 400, `scanned ${r.filesScanned}`);
  const allowedPaths = new Set(SECRET_SCAN_ALLOWLIST.map((a) => a.path));
  assert.ok(r.allowlisted.every((a) => allowedPaths.has(a.path)));
  assert.ok(r.fixtureUrlsSkipped > 0, "synthetic test URLs counted, not hidden");
});

test("B98-C log redaction + production flags stay fail-closed", () => {
  const secret = "Sup3rSecretValue";
  const url = "postgres" + `://adda:${secret}@db.example.invalid/adda`;
  assert.ok(!scrubString(`connect failed ${url}`).includes(secret));
  assert.ok(!JSON.stringify(redactForLog(
    { password: secret, databaseUrl: url, op: "backup" })).includes(secret));
  const prod = featureFlags("a05:on,privacy:on,core:on", "production", false);
  assert.ok(Object.values(prod.snapshot()).every((v) => v === false),
    "production snapshot must be all-off (0/56, rollback flag-off path)");
});

test("B98-C CLI retention refuses --execute; audit-lockfile passes", () => {
  const script = join(ROOT, "scripts/backup-manifest.mjs");
  const refused = spawnSync(process.execPath,
    [script, "retention", "--input", "x.json", "--execute"],
    { cwd: ROOT, encoding: "utf8" });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /never deletes/);
  const audit = spawnSync(process.execPath, [script, "audit-lockfile"],
    { cwd: ROOT, encoding: "utf8" });
  assert.equal(audit.status, 0, audit.stderr);
  assert.equal(JSON.parse(audit.stdout).summary.packages, 18);
});
