#!/usr/bin/env node
// B98-C backup manifest / retention planner / restore checklist /
// offline dependency + secret audit. Pure planners and checkers:
// nothing here deletes a backup, restores a database, deploys, or
// talks to a network. The disposable loopback drill that proves a
// dump restores stays scripts/backup-drill.mjs (guarded there);
// this module records what a dump was, decides what may be
// rotated away, and checks a restored database against the record
// before any cutover. Flags stay OFF; this is operator tooling,
// not a production backup system and not a capacity claim.
//
// CLI (all dry-run / read-only):
//   node scripts/backup-manifest.mjs manifest --file DUMP \
//     --id ID --schema-version N --counts orbit_migrations=N,... \
//     [--created-at ISO] [--commit HEX] [--verified]
//   node scripts/backup-manifest.mjs retention --input FILE.json
//     (JSON array of manifests; --execute is refused, always)
//   node scripts/backup-manifest.mjs audit-lockfile [PKG] [LOCK]
//   node scripts/backup-manifest.mjs scan-secrets [ROOT]
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

// Same core tables the drill counts (scripts/backup-drill.mjs).
export const CORE_TABLES = Object.freeze([
  "orbit_migrations", "orbit_accounts", "orbit_devices",
  "orbit_sessions", "orbit_events",
]);
const MANIFEST_KIND = "adda-backup-manifest";
const SKEW_MS = 5 * 60_000;

const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const refuse = (m) => { throw new Error(`refused: ${m}`); };

export function sha256Hex(bytes) {
  if (!(bytes instanceof Uint8Array)) refuse("archive bytes must be a Uint8Array");
  return createHash("sha256").update(bytes).digest("hex");
}

function snapshot(obj, keys, what) {
  if (!isPlain(obj)) refuse(`${what} must be an object`);
  const extra = Object.keys(obj).filter((k) => !keys.includes(k));
  if (extra.length) refuse(`${what} has unknown field(s): ${extra.sort().join(",")}`);
  // Read each consulted key once: a getter must not return one
  // value for validation and another for use (drill REV-19 pattern).
  return Object.fromEntries(keys.map((k) => [k, obj[k]]));
}

function parseTime(value, field) {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value))
    refuse(`${field} must be an ISO-8601 UTC timestamp`);
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) refuse(`${field} is not a real timestamp`);
  return ms;
}

function validateCounts(counts, schemaVersion) {
  if (!isPlain(counts)) refuse("counts must be an object");
  const keys = Object.keys(counts).sort();
  if (JSON.stringify(keys) !== JSON.stringify([...CORE_TABLES].sort()))
    refuse(`counts must name exactly the core tables: ${CORE_TABLES.join(",")}`);
  const out = {};
  for (const t of CORE_TABLES) {
    const n = counts[t];
    if (!Number.isSafeInteger(n) || n < 0)
      refuse(`counts.${t} must be a non-negative integer`);
    out[t] = n;
  }
  // The migration ledger holds one row per applied version with
  // no gaps (readiness() requires first=1, n=v=schemaVersion), so
  // a manifest whose ledger count disagrees with its schema
  // version describes a gapped or mislabelled dump.
  if (out.orbit_migrations !== schemaVersion)
    refuse("counts.orbit_migrations must equal schemaVersion (gapped ledger?)");
  return Object.freeze(out);
}

// Validate + normalise a manifest. Secret-bearing fields are
// unknown fields and refused: a manifest is safe to store next to
// the dump and to paste into an incident thread, so it must never
// carry a connection string, password, or token.
export function parseBackupManifest(input) {
  const m = snapshot(input,
    ["kind", "version", "id", "createdAt", "schema", "schemaVersion",
     "archive", "counts", "verified", "verifiedAt", "source"],
    "manifest");
  if (m.kind !== MANIFEST_KIND || m.version !== 1)
    refuse(`manifest kind/version must be ${MANIFEST_KIND} v1`);
  if (typeof m.id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,127}$/.test(m.id))
    refuse("manifest id must be a lowercase slug (no secrets, no paths)");
  const createdMs = parseTime(m.createdAt, "createdAt");
  const schema = m.schema ?? "public";
  if (typeof schema !== "string" || !/^[a-z][a-z0-9_]{0,62}$/.test(schema))
    refuse("manifest schema name is invalid");
  if (!Number.isSafeInteger(m.schemaVersion) || m.schemaVersion < 1)
    refuse("schemaVersion must be a positive integer");
  const archive = snapshot(m.archive, ["bytes", "sha256"], "manifest.archive");
  if (!Number.isSafeInteger(archive.bytes) || archive.bytes < 1)
    refuse("archive.bytes must be a positive integer (empty dump?)");
  if (typeof archive.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(archive.sha256))
    refuse("archive.sha256 must be lowercase hex sha256");
  const counts = validateCounts(m.counts, m.schemaVersion);
  if (typeof m.verified !== "boolean") refuse("verified must be a boolean");
  let verifiedAt = null;
  if (m.verified) {
    if (parseTime(m.verifiedAt, "verifiedAt") < createdMs)
      refuse("verifiedAt must not precede createdAt");
    verifiedAt = m.verifiedAt;
  } else if (m.verifiedAt !== undefined && m.verifiedAt !== null)
    refuse("unverified manifest must not carry verifiedAt");
  let source = null;
  if (m.source !== undefined && m.source !== null) {
    const s = snapshot(m.source, ["commit", "imageDigest"], "manifest.source");
    if (s.commit !== undefined &&
        (typeof s.commit !== "string" || !/^[0-9a-f]{7,64}$/.test(s.commit)))
      refuse("source.commit must be a hex commit id");
    if (s.imageDigest !== undefined &&
        (typeof s.imageDigest !== "string" ||
         !/^sha256:[0-9a-f]{64}$/.test(s.imageDigest)))
      refuse("source.imageDigest must be sha256:<hex>");
    source = Object.freeze({ ...(s.commit ? { commit: s.commit } : {}),
      ...(s.imageDigest ? { imageDigest: s.imageDigest } : {}) });
  }
  return Object.freeze({
    kind: MANIFEST_KIND, version: 1, id: m.id, createdAt: m.createdAt,
    schema, schemaVersion: m.schemaVersion,
    archive: Object.freeze({ bytes: archive.bytes, sha256: archive.sha256 }),
    counts, verified: m.verified, verifiedAt, source,
  });
}

export function createBackupManifest(input) {
  const m = snapshot(input,
    ["id", "createdAt", "schema", "schemaVersion", "archiveBytes",
     "counts", "verified", "verifiedAt", "commit", "imageDigest", "now"],
    "manifest input");
  if (!(m.archiveBytes instanceof Uint8Array) || m.archiveBytes.length < 1)
    refuse("archiveBytes must be the non-empty dump bytes");
  if (m.verified !== undefined && typeof m.verified !== "boolean")
    refuse("verified must be a boolean when set");
  if (m.verified !== true && m.verifiedAt !== undefined)
    refuse("verifiedAt without verified=true is contradictory");
  const createdAt = m.createdAt ?? new Date().toISOString();
  if (m.now !== undefined) {
    if (!Number.isFinite(m.now)) refuse("now must be epoch milliseconds");
    if (parseTime(createdAt, "createdAt") > m.now + SKEW_MS)
      refuse("createdAt is in the future (clock skew?)");
  }
  return parseBackupManifest({
    kind: MANIFEST_KIND, version: 1, id: m.id, createdAt,
    schema: m.schema, schemaVersion: m.schemaVersion,
    archive: { bytes: m.archiveBytes.length, sha256: sha256Hex(m.archiveBytes) },
    counts: m.counts, verified: m.verified === true,
    verifiedAt: m.verified === true
      ? (m.verifiedAt ?? createdAt) : null,
    source: (m.commit || m.imageDigest)
      ? { commit: m.commit, imageDigest: m.imageDigest } : null,
  });
}

export function verifyArchiveChecksum(manifest, bytes) {
  const m = parseBackupManifest(manifest);
  if (!(bytes instanceof Uint8Array))
    return { ok: false, detail: "archive bytes not supplied" };
  if (bytes.length !== m.archive.bytes)
    return { ok: false, detail: `archive size ${bytes.length} != manifest ${m.archive.bytes}` };
  const got = Buffer.from(sha256Hex(bytes), "hex");
  const want = Buffer.from(m.archive.sha256, "hex");
  return timingSafeEqual(got, want)
    ? { ok: true, detail: "sha256 matches manifest" }
    : { ok: false, detail: "sha256 mismatch (corrupt or wrong dump)" };
}

// Retention/rotation planner. Pure: returns a plan, deletes
// nothing, and has no execute path at all -- an operator (or a
// separately reviewed deleter) acts on deleteCandidates. Safety
// invariants, in priority order:
//   1. No verified backup at all -> delete nothing.
//   2. The newest verified backup is never a candidate.
//   3. Nothing younger than the RPO window is a candidate.
//   4. The newest keepVerified verified backups are kept.
//   5. Nothing inside maxAgeMs is a candidate; only older
//      backups beyond all protections above may rotate away.
//   6. Future-dated backups (clock skew) are kept and flagged.
export function planBackupRetention(backups, policy = {}) {
  if (!Array.isArray(backups)) refuse("backups must be an array of manifests");
  const p = snapshot(policy,
    ["now", "rpoMs", "keepVerified", "maxAgeMs", "dryRun"], "retention policy");
  const now = p.now ?? Date.now();
  const rpoMs = p.rpoMs ?? 24 * 3600_000;
  const keepVerified = p.keepVerified ?? 3;
  const maxAgeMs = p.maxAgeMs ?? 30 * 24 * 3600_000;
  const dryRun = p.dryRun ?? true;
  if (!Number.isFinite(now)) refuse("policy.now must be epoch milliseconds");
  if (!Number.isSafeInteger(rpoMs) || rpoMs < 0) refuse("policy.rpoMs must be a non-negative integer");
  if (!Number.isSafeInteger(keepVerified) || keepVerified < 1) refuse("policy.keepVerified must be >= 1");
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < rpoMs)
    refuse("policy.maxAgeMs must be an integer >= rpoMs");
  if (typeof dryRun !== "boolean") refuse("policy.dryRun must be a boolean");

  const parsed = backups.map(parseBackupManifest);
  const ids = new Set();
  for (const b of parsed) {
    if (ids.has(b.id)) refuse(`duplicate backup id ${b.id}`);
    ids.add(b.id);
  }
  const byNewest = [...parsed].sort((a, b) =>
    Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
  const verified = byNewest.filter((b) => b.verified);
  const newestVerified = verified[0] ?? null;
  const keepSet = new Set(verified.slice(0, keepVerified).map((b) => b.id));

  const keep = [], deleteCandidates = [];
  for (const b of byNewest) {
    const ageMs = now - Date.parse(b.createdAt);
    let reason = null;
    if (!newestVerified) reason = "no-verified-restore-point";
    else if (ageMs < -SKEW_MS) reason = "future-dated-clock-skew";
    else if (b.id === newestVerified.id) reason = "last-verified";
    else if (ageMs < rpoMs) reason = "younger-than-rpo";
    else if (keepSet.has(b.id)) reason = "within-keep-verified-count";
    else if (ageMs <= maxAgeMs) reason = "within-retention-window";
    if (reason) keep.push({ id: b.id, verified: b.verified, ageMs, reason });
    else deleteCandidates.push({ id: b.id, verified: b.verified, ageMs,
      reason: "older-than-retention-and-unprotected" });
  }
  const remainingVerified = keep.filter((k) => k.verified).length;
  if (newestVerified && remainingVerified < 1)
    refuse("internal: plan would delete the last verified backup");
  return Object.freeze({
    dryRun, executeSupported: false,
    note: "planner only: nothing was deleted; act on deleteCandidates separately",
    now: new Date(now).toISOString(), rpoMs, keepVerified, maxAgeMs,
    total: parsed.length, verifiedTotal: verified.length,
    remainingVerified, keep: Object.freeze(keep),
    deleteCandidates: Object.freeze(deleteCandidates),
  });
}

// Restore verification checklist: run against a restored database
// (fresh DB, dump restored, BEFORE pointing DATABASE_URL at it).
// Never throws on bad evidence -- a checklist reports failures.
// expectedSchemaVersion is the schema the code about to run
// expects (database.mjs schemaVersion): a restored DB ahead of
// the code is a rollback hazard and fails, it does not get
// "helpfully" migrated down (migrations are additive only).
export function restoreVerificationChecklist(input) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: ok === true, detail });
  let manifest = null;
  try {
    if (!isPlain(input)) refuse("checklist input must be an object");
    manifest = parseBackupManifest(input.manifest);
    add("manifest-valid", true, `${manifest.id} schema v${manifest.schemaVersion}`);
  } catch (e) {
    add("manifest-valid", false, e.message);
    return finish(checks);
  }
  const restored = isPlain(input.restored) ? input.restored : {};
  if (input.archiveBytes !== undefined) {
    const v = verifyArchiveChecksum(manifest, input.archiveBytes);
    add("archive-checksum", v.ok, v.detail);
  } else {
    add("archive-checksum", restored.checksumVerified === true,
      restored.checksumVerified === true
        ? "attested by operator (bytes not re-checked here)"
        : "not verified: supply archiveBytes or checksumVerified attestation");
  }
  add("schema-version-matches-manifest",
    restored.schemaVersion === manifest.schemaVersion,
    `restored=${restored.schemaVersion} manifest=${manifest.schemaVersion}`);
  const expected = input.expectedSchemaVersion;
  add("schema-not-ahead-of-code",
    Number.isSafeInteger(expected) && restored.schemaVersion <= expected,
    `restored=${restored.schemaVersion} code expects <= ${expected}` +
      (Number.isSafeInteger(expected) && restored.schemaVersion > expected
        ? " (old code must not start against a newer schema)" : ""));
  const counts = isPlain(restored.counts) ? restored.counts : {};
  for (const t of CORE_TABLES)
    add(`count-${t}`, counts[t] === manifest.counts[t],
      `restored=${counts[t]} manifest=${manifest.counts[t]}`);
  const extra = Object.keys(counts).filter((k) => !CORE_TABLES.includes(k));
  add("counts-no-unknown-tables", extra.length === 0,
    extra.length ? `unknown: ${extra.sort().join(",")}` : "core tables only");
  const readiness = restored.readiness;
  const ready = readiness === true ||
    (isPlain(readiness) && readiness.ready === true &&
     readiness.migrations === manifest.schemaVersion);
  add("readiness", ready,
    isPlain(readiness)
      ? `ready=${readiness.ready} migrations=${readiness.migrations}`
      : `readiness=${readiness}`);
  add("manifest-was-verified-or-now-verified",
    manifest.verified || checks.every((c) => c.ok),
    manifest.verified ? `drill-verified at ${manifest.verifiedAt}`
      : "manifest unverified: this checklist is the verification");
  return finish(checks);
  function finish(list) {
    return Object.freeze({
      ok: list.every((c) => c.ok),
      checks: Object.freeze(list),
      failures: Object.freeze(list.filter((c) => !c.ok).map((c) => c.name)),
    });
  }
}

// Offline lockfile audit. This is NOT `npm audit`: it cannot see
// advisories. It proves supply-chain shape only -- exact pins,
// registry-only resolution, sha512 integrity, licences present,
// no install scripts -- so a future advisory check has a pinned
// tree to check. Callers must label advisory status separately
// (in this environment npm audit returns 403 policy_denied).
const KNOWN_LICENSES = new Set(["MIT", "ISC", "Apache-2.0", "BSD-2-Clause",
  "BSD-3-Clause", "0BSD", "Unlicense", "CC0-1.0"]);
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function auditLockfile(pkg, lock) {
  const findings = [];
  const add = (code, name, detail) => findings.push({ code, package: name, detail });
  if (!isPlain(pkg) || !isPlain(lock) || !isPlain(lock.packages)) {
    add("lockfile-shape", null, "package.json / package-lock.json malformed");
    return { ok: false, findings, summary: null };
  }
  if (lock.lockfileVersion !== 3)
    add("lockfile-version", null, `lockfileVersion=${lock.lockfileVersion}, expected 3`);
  for (const field of ["preinstall", "install", "postinstall", "prepare"])
    if (isPlain(pkg.scripts) && pkg.scripts[field])
      add("root-install-script", pkg.name ?? null, `scripts.${field} present`);
  const direct = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  const root = lock.packages[""] ?? {};
  for (const [name, range] of Object.entries(direct)) {
    if (typeof range !== "string" || !EXACT_VERSION.test(range))
      add("unpinned-direct", name, `direct range ${JSON.stringify(range)} is not an exact version`);
    const lockedRoot = (root.dependencies?.[name] ?? root.devDependencies?.[name]);
    if (lockedRoot !== range)
      add("lock-root-mismatch", name, `lock root ${JSON.stringify(lockedRoot)} != package.json ${JSON.stringify(range)}`);
    const entry = lock.packages[`node_modules/${name}`];
    if (!entry) add("direct-not-locked", name, "no node_modules entry in lock");
    else if (entry.version !== range)
      add("direct-version-mismatch", name, `locked ${entry.version} != pinned ${range}`);
  }
  const licenses = {};
  let packages = 0, devOnly = 0, optional = 0, installScripts = 0;
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === "") continue;
    packages++;
    if (entry.dev === true) devOnly++;
    if (entry.optional === true) optional++;
    if (!EXACT_VERSION.test(entry.version ?? ""))
      add("version-not-exact", path, `version ${JSON.stringify(entry.version)}`);
    if (typeof entry.resolved !== "string" ||
        !entry.resolved.startsWith("https://registry.npmjs.org/") ||
        !entry.resolved.endsWith(".tgz"))
      add("non-registry-resolved", path,
        `resolved ${JSON.stringify(entry.resolved)} (git/file/http deps are refused)`);
    if (typeof entry.integrity !== "string" ||
        !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(entry.integrity))
      add("missing-integrity", path, "no sha512 integrity hash");
    if (entry.hasInstallScript === true) {
      installScripts++;
      add("install-script", path, "package runs an install script");
    }
    if (!entry.license) add("missing-license", path, "no license field in lock");
    else {
      licenses[entry.license] = (licenses[entry.license] ?? 0) + 1;
      if (!KNOWN_LICENSES.has(entry.license))
        add("unknown-license", path, `license ${entry.license} needs review`);
    }
    for (const [dep, range] of Object.entries(entry.dependencies ?? {}))
      if (/^(git|file|link|https?):/.test(range))
        add("git-or-file-dep", path, `${dep}: ${range}`);
  }
  return Object.freeze({
    ok: findings.length === 0,
    findings: Object.freeze(findings),
    summary: Object.freeze({
      directProd: Object.keys(pkg.dependencies ?? {}).length,
      directDev: Object.keys(pkg.devDependencies ?? {}).length,
      packages, prodPackages: packages - devOnly, devOnly, optional,
      installScripts, licenses: Object.freeze(licenses),
      advisoryStatus: "not-checked-by-this-tool (offline shape audit only)",
    }),
  });
}

// Secrets-in-repo scan. High-confidence shapes anywhere (tests
// included); credentialed connection URLs outside the test tree,
// with an explicit, auditable allowlist for the known synthetic
// loopback templates. Findings never echo the matched text.
// Pattern literals are assembled so this file does not flag
// itself; test fixtures must do the same.
const urlPat = new RegExp(
  "\\b(?:postgres(?:ql)?|mysql|mongodb|redis|amqp)" + "://[^/\\s:@'\"]+:[^/\\s@'\"]+@", "g");
const SECRET_PATTERNS = Object.freeze([
  { id: "private-key", re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/g },
  { id: "aws-access-key-id", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { id: "github-token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { id: "slack-token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { id: "credentialed-url", re: urlPat },
]);
export const SECRET_SCAN_ALLOWLIST = Object.freeze([
  { path: "docs/ADDA_CI_WORKFLOW_HANDOVER.md", pattern: "credentialed-url",
    reason: "disposable CI loopback test database template" },
  { path: "docs/ADDA_STAGING.md", pattern: "credentialed-url",
    reason: "disposable local staging loopback template" },
  { path: "docs/LOAD_PLAN.md", pattern: "credentialed-url",
    reason: "disposable loopback load-test template" },
  { path: "staging/staging-checklist.mjs", pattern: "credentialed-url",
    reason: "synthetic staging validator fixtures (loopback/synthetic host)" },
  { path: "staging/validate-staging-config.mjs", pattern: "credentialed-url",
    reason: "synthetic staging validator fixtures (loopback/synthetic host)" },
]);

export function scanForRepoSecrets(files, options = {}) {
  if (!Array.isArray(files)) refuse("files must be an array of {path, text}");
  const allowlist = options.allowlist ?? SECRET_SCAN_ALLOWLIST;
  const findings = [], allowlisted = [];
  let fixtureUrlsSkipped = 0;
  for (const file of files) {
    if (!isPlain(file) || typeof file.path !== "string" ||
        typeof file.text !== "string")
      refuse("each file must be {path: string, text: string}");
    const path = file.path.replaceAll("\\", "/").replace(/^\.\//, "");
    const inTestTree = /(^|\/)test\//.test(path) || path.endsWith(".test.mjs");
    for (const { id, re } of SECRET_PATTERNS) {
      re.lastIndex = 0;
      for (const match of file.text.matchAll(re)) {
        const line = file.text.slice(0, match.index).split("\n").length;
        if (id === "credentialed-url" && inTestTree) {
          fixtureUrlsSkipped++;
          continue;
        }
        const allowed = allowlist.find((a) => a.path === path && a.pattern === id);
        (allowed ? allowlisted : findings)
          .push({ path, line, pattern: id, ...(allowed ? { reason: allowed.reason } : {}) });
      }
    }
  }
  return Object.freeze({
    ok: findings.length === 0,
    filesScanned: files.length,
    findings: Object.freeze(findings),
    allowlisted: Object.freeze(allowlisted),
    fixtureUrlsSkipped,
  });
}

function walkTextFiles(root) {
  const out = [];
  const skip = new Set(["node_modules", ".git"]);
  const binary = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|dump|bin|wasm|so|dylib|dll)$/i;
  (function visit(dir) {
    for (const name of readdirSync(dir).sort()) {
      if (skip.has(name)) continue;
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) visit(p);
      else if (st.isFile() && !binary.test(name) && st.size <= 2 * 1024 * 1024)
        out.push({ path: relative(root, p), text: readFileSync(p, "utf8") });
    }
  })(root);
  return out;
}

function argValue(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

export function main(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === "manifest") {
      const counts = Object.fromEntries(
        (argValue(rest, "--counts") ?? "").split(",").filter(Boolean)
          .map((kv) => { const [k, v] = kv.split("="); return [k, Number(v)]; }));
      const manifest = createBackupManifest({
        id: argValue(rest, "--id"),
        createdAt: argValue(rest, "--created-at"),
        schemaVersion: Number(argValue(rest, "--schema-version")),
        archiveBytes: readFileSync(argValue(rest, "--file") ?? ""),
        counts,
        verified: rest.includes("--verified"),
        commit: argValue(rest, "--commit"),
      });
      console.log(JSON.stringify(manifest, null, 2));
      return 0;
    }
    if (cmd === "retention") {
      if (rest.includes("--execute"))
        refuse("--execute does not exist: retention is a dry-run planner, it never deletes");
      const backups = JSON.parse(readFileSync(argValue(rest, "--input") ?? "", "utf8"));
      console.log(JSON.stringify(planBackupRetention(backups, {
        now: argValue(rest, "--now") ? Date.parse(argValue(rest, "--now")) : undefined,
      }), null, 2));
      return 0;
    }
    if (cmd === "audit-lockfile") {
      const pkg = JSON.parse(readFileSync(rest[0] ?? "services/network/package.json", "utf8"));
      const lock = JSON.parse(readFileSync(rest[1] ?? "services/network/package-lock.json", "utf8"));
      const result = auditLockfile(pkg, lock);
      console.log(JSON.stringify(result, null, 2));
      return result.ok ? 0 : 1;
    }
    if (cmd === "scan-secrets") {
      const result = scanForRepoSecrets(walkTextFiles(rest[0] ?? "."));
      console.log(JSON.stringify(result, null, 2));
      return result.ok ? 0 : 1;
    }
    console.error("usage: backup-manifest.mjs manifest|retention|audit-lockfile|scan-secrets");
    return 2;
  } catch (e) {
    console.error(e.message);
    return e.message.startsWith("refused:") ? 2 : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = main();
