#!/usr/bin/env node
// REV-09C staging runbook execution prep: executable checklist
// derived from staging/01..04-*.md (REV-06 audit + Zitadel +
// OpenMLS + provider contracts) against this repo tree.
// REV-16 option A: shipped at repo-root staging/; all paths
// below are repo-relative (../services, ../scripts, ../docs).
//
// Default is DRY-RUN: it reports each step as ready / blocked /
// manual, checks tool + file presence and owner-input presence
// (names only, never values), and runs only the safe local
// synthetic config matrix against the real repo validator.
// It does NOT run docker/compose, contact a host, or touch a
// database in dry-run. On this machine docker/podman/pg tools
// are absent, so compose/backup steps report blocked honestly;
// nothing here claims staging was executed.
//
// --execute runs one --phase, and only behind guards:
//   ADDA_STAGING_CHECKLIST_ACK=disposable-staging   (required)
//   compose: ADDA_STAGING_COMPOSE_FILE=<path in repo docs/staging>
//            (no compose file exists in this tree), docker or
//            podman present, file must publish DB loopback-only
//            127.0.0.1:54329:5432 and every published port
//            loopback-only (bare mappings refuse); app profile only if
//            ADDA_STAGING_APP_PROFILE=1.
//   health:  loopback only, http://127.0.0.1:<PORT=4184>/healthz
//            + /readyz. No other host is accepted, ever.
//   backup:  disposableStagingUrl() must accept the env (exact
//            local adda_staging on 54329) AND the backup drill's
//            own ADDA_BACKUP_DRILL_ACK=disposable-loopback;
//            delegates to scripts/backup-drill.mjs,
//            whose guards re-check everything.
//   load:    scripts/load-soak.mjs, loopback synthetic
//            PGlite only (the script itself refuses non-loopback);
//            clients/duration from ADDA_LOAD_CLIENTS /
//            ADDA_LOAD_DURATION_S, validated + capped here.
//   config / preflight: local synthetic checks only, same as
//            dry-run; no real secret is read beyond presence.
// Exit codes: 0 ok (dry-run always 0 unless --strict), 1 a step
// ran and failed, 2 refused/blocked in --execute (or --strict
// dry-run with blocked steps). Secrets are never printed: env
// reporting is presence booleans only, and real-env config
// errors are reported as a count, not messages.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, disposableStagingUrl } from
  "../services/network/config.mjs";
import { featureFlags } from "../services/network/flags.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const args = process.argv.slice(2);
// REV-19 adversarial: unknown/duplicate/positional arguments
// were silently ignored (a typo'd --execut ran a dry-run that
// exited 0; duplicate --phase was first-wins), the same
// false-success class as REV-18's load-soak args. Only the
// documented flags, each at most once.
{
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const v = args[i];
    if (!["--help", "-h", "--json", "--strict", "--execute",
        "--phase"].includes(v) || seen.has(v) ||
        (v === "--phase" && (args[i + 1] === undefined ||
          args[i + 1].startsWith("--")))) {
      console.error("refused: unknown, duplicate or " +
        "value-less argument " + JSON.stringify(v));
      process.exit(2);
    }
    seen.add(v);
    if (v === "--phase") i++;
  }
}
const opt = (name) => {
  const i = args.indexOf(name);
  return i > -1 ? args[i + 1] : undefined;
};
// REV-20 adversarial: --help combined with --execute printed
// usage and exited 0 without executing anything (verified) —
// the false-success class REV-19 strict args exist to kill.
// Help is a sole argument or a refusal.
if ((args.includes("--help") || args.includes("-h")) &&
    args.length !== 1) {
  console.error("refused: --help must be the only argument");
  process.exit(2);
}
// REV-20 adversarial: ADDA_STAGING_APP_PROFILE=true/yes was
// silently treated as off (verified dry-run exit 0), so the
// app profile the operator asked for never started. Only the
// documented 0/1 values, like the drill KEEP flag.
if (process.env.ADDA_STAGING_APP_PROFILE !== undefined &&
    !["0", "1"].includes(process.env.ADDA_STAGING_APP_PROFILE)) {
  console.error("refused: ADDA_STAGING_APP_PROFILE must be 0 or 1 when set");
  process.exit(2);
}
if (args.includes("--help") || args.includes("-h")) {
  console.log("usage: staging-checklist.mjs [--json] [--strict] " +
    "[--execute --phase preflight|config|compose|health|backup|load]");
  process.exit(0);
}
const execute = args.includes("--execute");
const strict = args.includes("--strict");
const asJson = args.includes("--json");
const phase = opt("--phase") ?? "all";
const PHASES = ["preflight", "config", "compose", "health",
  "backup", "load"];
if (phase !== "all" && !PHASES.includes(phase)) {
  console.error("refused: unknown --phase " + phase);
  process.exit(2);
}
if (execute && phase === "all") {
  console.error("refused: --execute requires one --phase " +
    "(steps are run one at a time, in runbook order)");
  process.exit(2);
}
if (execute &&
    process.env.ADDA_STAGING_CHECKLIST_ACK !== "disposable-staging") {
  console.error("refused: set " +
    "ADDA_STAGING_CHECKLIST_ACK=disposable-staging to execute; " +
    "default is dry-run");
  process.exit(2);
}

const onPath = (name) => (process.env.PATH ?? "").split(":")
  .some((dir) => {
    try { accessSync(join(dir, name), constants.X_OK); return true; }
    catch { return false; }
  });
const present = (name) =>
  typeof process.env[name] === "string" && process.env[name] !== "";

// REV-17 adversarial: the compose guard was a substring check
// for "127.0.0.1:54329" plus an explicit-0.0.0.0 regex, so a
// file publishing BOTH "127.0.0.1:54329:5432" and bare
// "5432:5432" passed and `up -d db` would publish Postgres on
// all interfaces (compose binds a bare host:container mapping
// to 0.0.0.0/[::]; verified the guard let it through to the
// compose invocation). Parse every ports: entry instead, fail
// closed: each published mapping (short or long syntax, flow
// or block) must name a literal loopback host IP, and one
// mapping must be exactly 127.0.0.1:54329 -> 5432 (a comment or
// unrelated string containing that text no longer counts).
// Anything unparseable here — anchors, ${} interpolation, port
// ranges, multi-line flow, localhost hostnames — refuses;
// the shipped template uses plain quoted short syntax.
function composeLoopbackOnly(text) {
  // REV-19 adversarial: the key regexes below match plain or
  // simply-quoted keys only, so YAML key obfuscation bypassed
  // the whole guard (all verified reaching the compose
  // invocation with a fake docker): escaped quoted keys
  // ("network_\u006dode": host, "\u0070orts": ["5432:5432"]),
  // tagged keys (!!str network_mode: host), complex keys
  // (? network_mode / : host), flow mappings carrying the keys
  // (x: &x {network_mode: host} + <<: *x merge), and merge
  // keys importing mappings this text guard cannot see.
  // Fail closed on every construct it cannot parse; the
  // shipped template uses none of them.
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, "");
    // REV-20 adversarial: REV-19's flow/privileged arms were
    // narrower than its block arms (all verified reaching the
    // compose invocation): flow mappings carrying privileged/
    // pid (the flow regex named only network_mode/ports),
    // privileged with an anchored/tagged/aliased value
    // (&t true, !!bool true, *t — the value regex named only
    // literal true/yes/on), userns_mode: host (the remaining
    // host namespace), and escaped/tagged keys inside a flow
    // mapping (the escaped/tagged regexes anchor at line
    // start). Fail closed on every form the guard cannot
    // parse exactly; the shipped template uses none of them.
    if (/^\s*(?:-\s*)?["'][^"']*\\/.test(line) || // escaped key
        /["'][^"']*\\(?:u|x|U)[0-9a-fA-F]/.test(line) ||
        /^\s*(?:-\s*)?!/.test(line) || // tagged key/value
        /^\s*\?(?:\s|$)/.test(line) || // complex key
        /^\s*<<\s*:/.test(line) || // merge key
        /[{,]\s*(?:!!?\S+\s+)?["']?(?:network_mode|ports|pid|ipc|uts|cgroup|userns_mode|privileged|<<)["']?\s*:/.test(line))
      return false; // flow-mapping key
    // Host-namespace sharing / privilege widen exposure the
    // same way network_mode: host does; only plain container
    // namespaces are verifiable here.
    const ns = /^\s*["']?(pid|ipc|uts|cgroup|userns_mode)["']?\s*:\s*(.*)$/
      .exec(line);
    if (ns && !/^["']?(?:private|none)?["']?$/.test(ns[2].trim()))
      return false;
    const priv = /^\s*["']?privileged["']?\s*:\s*(.*)$/
      .exec(line);
    if (priv && !/^["']?(?:false|no|off)["']?$/i
        .test(priv[1].trim()))
      return false;
  }
  // Host networking bypasses port publishing entirely (the DB
  // would listen on the host's interfaces), same refusal.
  // REV-18 adversarial: only the literal value "host" was
  // refused, so network_mode: ${NETMODE:-host} (compose
  // interpolation), network_mode: *anchor, and
  // service:/container: (sharing another container's netns,
  // whose publishing this guard cannot see) all passed to the
  // compose invocation (verified with a fake docker). Fail
  // closed: the only network_mode values that cannot widen
  // exposure are the literals bridge/none; anything else —
  // interpolation, anchors, quoted-with-spaces, custom modes —
  // refuses. The shipped template sets no network_mode.
  for (const line of text.split(/\r?\n/)) {
    const nm = /^\s*["']?network_mode["']?\s*:\s*(.*)$/
      .exec(line.replace(/\s+#.*$/, ""));
    if (nm && !/^["']?(bridge|none)["']?$/.test(nm[1].trim()))
      return false;
  }
  let hasDb = false;
  const unquote = (v) => v.trim().replace(/^["']|["']$/g, "");
  const shortOk = (raw) => {
    const v = unquote(raw).replace(/\/(tcp|udp)$/i, "");
    if (v === "127.0.0.1:54329:5432") hasDb = true;
    return /^(127\.0\.0\.1|\[::1\]):\d+:\d+$/.test(v);
  };
  const longOk = (entry) => {
    const hostIp = unquote(entry.host_ip ?? "");
    if (hostIp !== "127.0.0.1" && hostIp !== "::1") return false;
    for (const k of ["published", "target"])
      if (entry[k] !== undefined && !/^\d+$/.test(unquote(entry[k])))
        return false;
    // REV-18 adversarial: long-syntax mode: host publishes on
    // the host directly (swarm semantics this guard cannot
    // verify loopback binding for); only ingress is plain.
    if (entry.mode !== undefined &&
        unquote(entry.mode) !== "ingress") return false;
    if (hostIp === "127.0.0.1" &&
        unquote(entry.published ?? "") === "54329" &&
        unquote(entry.target ?? "") === "5432") hasDb = true;
    return true;
  };
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const head = /^(\s*)["']?ports["']?\s*:\s*(.*)$/.exec(lines[i]);
    if (!head) continue;
    const indent = head[1].length;
    const rest = head[2].replace(/\s+#.*$/, "").trim()
      .replace(/,$/, "");
    if (rest) { // flow style on one line, or refuse
      if (!rest.startsWith("[") || !rest.endsWith("]"))
        return false;
      const entries = rest.slice(1, -1)
        .match(/"[^"]*"|'[^']*'|[^,\[\]]+/g) ?? [];
      if (!entries.every((e) => shortOk(e))) return false;
      continue;
    }
    // Block style: list items at >= the ports: indent (YAML
    // allows items level with their key), long-syntax fields
    // indented under their item.
    let entry = null;
    const flush = () => {
      const ok = entry === null || longOk(entry);
      entry = null;
      return ok;
    };
    while (++i < lines.length) {
      const line = lines[i].replace(/\s+#.*$/, "");
      if (!line.trim() || line.trim().startsWith("#")) continue;
      const cur = line.length - line.trimStart().length;
      const trimmed = line.trim();
      const isItem = trimmed === "-" || trimmed.startsWith("- ");
      if (isItem ? cur < indent : cur <= indent) { i--; break; }
      if (isItem) {
        if (!flush()) return false;
        const value = trimmed.slice(1).trim();
        if (!value) entry = {};
        else if (/^[A-Za-z_][\w-]*\s*:/.test(value)) {
          entry = {};
          const [k, ...v] = value.split(":");
          entry[k.trim()] = v.join(":").trim();
        } else if (!shortOk(value)) return false;
      } else {
        if (entry === null) return false;
        const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(trimmed);
        if (!kv) return false;
        // REV-18 adversarial: duplicate long-syntax keys
        // (host_ip: 0.0.0.0 then host_ip: 127.0.0.1) were
        // last-wins here, so the guard reviewed a different
        // mapping than a first-wins/strict YAML parser would
        // publish. Refuse duplicates outright.
        if (Object.hasOwn(entry, kv[1])) return false;
        entry[kv[1]] = kv[2].trim();
      }
    }
    if (!flush()) return false;
  }
  return hasDb;
}

// Exact owner inputs (docs 01 §Owner inputs, 02 checklist, 03
// owner/Muse 2 inputs, 04 provider inputs). CHECKLIST_* names are
// checklist-only presence markers, not app config: set them to
// any non-empty value once the decision exists; never put a
// secret in them. App secret envs are presence-checked only.
const OWNER_INPUTS = [
  ["CHECKLIST_OWNER_STAGING_HOST",
    "staging host (spec/OS/SSH route) or explicit local-Docker-only; budget ack if purchased [01]"],
  ["CHECKLIST_OWNER_STAGING_DOMAIN",
    "staging domain/subdomain + DNS control, or loopback-only decision [01]"],
  ["CHECKLIST_OWNER_SECRET_STORE",
    "secret-store choice for host (env file outside git / systemd creds / cloud manager) [01]"],
  ["CHECKLIST_OWNER_BACKUP_DESTINATION",
    "backup destination + retention + encryption (off-host), restore-rehearsal window [01]"],
  ["CHECKLIST_OWNER_DAU_ASSUMPTION",
    "DAU + peak-simultaneous planning assumption for 500 registered [01]"],
  ["CHECKLIST_OWNER_MONITORING",
    "monitoring/alert destination + log shipping [01]"],
  ["CHECKLIST_OWNER_ZITADEL_HOSTING",
    "Zitadel Cloud vs self-hosted + cost ack [02]"],
  ["CHECKLIST_OWNER_TENANT_DOMAIN",
    "tenant/issuer domain (real, no .invalid) [02]"],
  ["CHECKLIST_OWNER_APP_LINKS",
    "App Links host + assetlinks.json hosting + Android applicationId/signing fingerprint(s) from Muse 2 [02]"],
  ["CHECKLIST_OWNER_REGISTRATION_POLICY",
    "registration closed|allowlist|open + auth factors (passkeys primary, MFA, verified email) [02]"],
  ["CHECKLIST_OWNER_IDP_ADMIN",
    "IdP org admin holder + MFA + break-glass custody (names/roles only) [02]"],
  ["CHECKLIST_OWNER_OPENMLS_WORKFLOW",
    "owner commits openmls-spike workflow (GitHub App 403 on workflows) + Rust/Android FFI capacity [03]"],
  ["CHECKLIST_OWNER_TWO_PHONES",
    "two physical phones + owner time for MLS/call/App Links device criteria [03][04]"],
  ["CHECKLIST_OWNER_PUSH_PROVIDER",
    "FCM/APNs/WebPush project+keys via secret store, vault KMS choice [04]"],
  ["CHECKLIST_OWNER_OBJECT_STORE",
    "object-store provider/bucket/region/budget, signed-URL vs proxy [04]"],
  ["CHECKLIST_OWNER_TURN_HOST",
    "TURN host/provider, domain+TLS if turns:, bandwidth budget [04]"],
  ["OIDC_CLIENT_SECRET",
    "IdP client secret in secret store only (presence checked, value never printed) [02]"],
  ["DATABASE_URL",
    "staging DATABASE_URL in secret store only (presence checked, value never printed) [01]"],
];

const tools = Object.fromEntries(
  ["docker", "podman", "psql", "pg_dump", "pg_restore", "cargo"]
    .map((t) => [t, onPath(t)]));
const files = {
  "services/network/server.mjs":
    existsSync(join(ROOT, "services/network/server.mjs")),
  "Dockerfile": existsSync(join(ROOT, "Dockerfile")),
  "services/network/package-lock.json":
    existsSync(join(ROOT, "services/network/package-lock.json")),
  "scripts/staging-smoke.mjs":
    existsSync(join(ROOT, "scripts/staging-smoke.mjs")),
  "scripts/backup-drill.mjs":
    existsSync(join(ROOT, "scripts/backup-drill.mjs")),
  "scripts/load-soak.mjs":
    existsSync(join(ROOT, "scripts/load-soak.mjs")),
  "staging/validate-staging-config.mjs":
    existsSync(join(HERE, "validate-staging-config.mjs")),
  "docs/staging/docker-compose.yml":
    existsSync(join(ROOT, "docs/staging/docker-compose.yml")),
};

// Synthetic config matrix vs the REAL repo validator (the
// REV-06 harness in validate-staging-config.mjs now imports this
// same tree; REV-16 option A). All values
// synthetic; secret-shaped strings are fakes and never echoed.
function configMatrix() {
  const staging = {
    ADDA_MODE: "staging", ADDA_ALLOW_LOCAL_DB: "1",
    DATABASE_URL: "postgres://adda:synthetic@127.0.0.1:54329/adda_staging",
    OIDC_ISSUER: "https://id.example.invalid",
    OIDC_CLIENT_ID: "fixture",
    OIDC_CLIENT_SECRET: "synthetic-secret-0123456789abcdef",
    OIDC_REDIRECT_URI: "https://client.example.invalid/callback",
  };
  const zitadel = { ...staging, ADDA_IDP: "zitadel",
    OIDC_ISSUER: "https://id.synthetic-tenant.adda-sec02-synthetic.com",
    OIDC_CLIENT_ID: "synthetic-client-id",
    OIDC_REDIRECT_URI: "https://app.synthetic.adda-sec02-synthetic.com/auth/callback",
    ADDA_APP_LINK_HOST: "app.synthetic.adda-sec02-synthetic.com" };
  const production = { ...zitadel, ADDA_MODE: "production",
    ADDA_ALLOW_LOCAL_DB: "",
    DATABASE_URL: "postgres://adda:synthetic@db.synthetic.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full" };
  const cases = [
    ["lab defaults", {}, true],
    ["staging disposable synthetic", staging, true],
    ["staging missing everything refused", { ADDA_MODE: "staging" }, false],
    ["zitadel staging shape", zitadel, true],
    ["zitadel .invalid issuer refused",
      { ...zitadel, OIDC_ISSUER: "https://id.example.invalid" }, false],
    ["redirect host != app-links refused",
      { ...zitadel,
        OIDC_REDIRECT_URI: "https://other.synthetic.adda-sec02-synthetic.com/auth/callback" },
      false],
    ["production zitadel shape", production, true],
    ["a05:on refused staging",
      { ...staging, ADDA_FLAGS: "a05:on" }, false],
    ["a05:on refused production",
      { ...production, ADDA_FLAGS: "a05:on" }, false],
    ["privacy:on refused production",
      { ...production, ADDA_FLAGS: "privacy:on" }, false],
    ["mls_retention:on refused staging-no-ack",
      { ...staging, ADDA_FLAGS: "mls_retention:on",
        ADDA_MLS_RETENTION_DAYS: "365" }, false],
    ["mls_retention:on staging+ack+days ok",
      { ...staging, ADDA_FLAGS: "mls_retention:on",
        ADDA_SYNTHETIC_DATA: "1", ADDA_MLS_RETENTION_DAYS: "365" }, true],
    ["mls_retention:on without days refused",
      { ...staging, ADDA_FLAGS: "mls_retention:on",
        ADDA_SYNTHETIC_DATA: "1" }, false],
    ["prototype staging needs synthetic ack",
      { ...staging, ADDA_FLAGS: "b05:on" }, false],
    ["core:on production hard-off",
      { ...production, ADDA_FLAGS: "core:on" }, false],
    ["unknown flag refused",
      { ...staging, ADDA_FLAGS: "zz9:on" }, false],
  ];
  const results = cases.map(([name, env, ok]) => {
    let got;
    try { loadConfig(env); got = true; } catch { got = false; }
    return { name, pass: got === ok };
  });
  // a05 off in every deployed mode; privacy/mls_retention are
  // synthetic-only opt-ins: on in lab and staging+ack, forced
  // off in staging-no-ack and production.
  for (const [mode, ack, want] of [
    ["lab", true, [true, true, true]],
    ["staging", true, [false, true, true]],
    ["staging", false, [false, false, false]],
    ["production", true, [false, false, false]],
  ]) {
    const snap = featureFlags("a05:on,privacy:on,mls_retention:on",
      mode, ack).snapshot();
    results.push({
      name: `flags in ${mode} ack=${ack} (a05/privacy/mls_retention)`,
      pass: [snap.a05, snap.privacy, snap.mls_retention]
        .every((v, i) => v === want[i]),
    });
  }
  return results;
}

const steps = [];
const step = (phaseName, name, status, detail) =>
  steps.push({ phase: phaseName, name, status, detail });

// --- preflight (local, always safe) ---
step("preflight", "node >= 24", Number(process.versions.node
  .split(".")[0]) >= 24 ? "ready" : "blocked",
  "node " + process.versions.node);
for (const [t, ok] of Object.entries(tools))
  step("preflight", "tool: " + t, ok ? "ready" : "blocked",
    ok ? "on PATH" : "absent on this machine (unexecuted here)");
for (const [f, ok] of Object.entries(files))
  step("preflight", "file: " + f, ok ? "ready" : "blocked",
    ok ? "present" : "absent in this tree");

// --- config (synthetic matrix runs locally even in dry-run) ---
const matrix = configMatrix();
step("config", "synthetic config matrix vs repo loadConfig/flags",
  matrix.every((r) => r.pass) ? "ready" : "blocked",
  matrix.filter((r) => r.pass).length + "/" + matrix.length +
  " pass" + (matrix.some((r) => !r.pass)
    ? "; failing: " + matrix.filter((r) => !r.pass)
      .map((r) => r.name).join(", ") : ""));
step("config", "real staging env validates (owner host only)",
  present("ADDA_MODE") ? "manual" : "blocked",
  present("ADDA_MODE")
    ? "run --execute --phase config on the host; errors reported as count only"
    : "ADDA_MODE unset here; nothing real to validate");

// --- compose / health / backup / load (dry-run: plan + guards) ---
const composeTool = tools.docker ? "docker"
  : tools.podman ? "podman" : null;
const composeFile = process.env.ADDA_STAGING_COMPOSE_FILE ?? "";
step("compose", "compose config -q (validate template)",
  composeTool && composeFile && existsSync(composeFile)
    ? "ready" : "blocked",
  !composeTool ? "no docker/podman on this machine"
    : !composeFile ? "set ADDA_STAGING_COMPOSE_FILE (repo docs/staging/docker-compose.yml)"
    : !existsSync(composeFile) ? "compose file path does not exist"
    : composeTool + " compose -f <file> config -q");
step("compose", "compose up -d db + pg_isready healthcheck",
  composeTool && composeFile ? "ready" : "blocked",
  "db loopback 127.0.0.1:54329 only; then scripts/" +
  "staging-smoke.mjs expects {ready:true,migrations:<schemaVersion>}");
step("compose", "app profile build + loopback 4184 (opt-in)",
  process.env.ADDA_STAGING_APP_PROFILE === "1" && composeTool
    ? "ready" : "blocked",
  "requires ADDA_STAGING_APP_PROFILE=1; placeholder OIDC must be " +
  "replaced via secret store, never edited-and-committed");
step("health", "GET 127.0.0.1:4184/healthz + /readyz",
  "manual", "loopback only; run after compose app step on host");
let disposableOk = false;
try { disposableStagingUrl(process.env); disposableOk = true; }
catch { /* reported below, no env values echoed */ }
step("backup", "backup drill (dump->restore->count match->drop)",
  disposableOk && present("ADDA_BACKUP_DRILL_ACK") &&
    tools.pg_dump && tools.pg_restore ? "ready" : "blocked",
  [!disposableOk && "env is not exact disposable adda_staging:54329",
   !present("ADDA_BACKUP_DRILL_ACK") &&
     "ADDA_BACKUP_DRILL_ACK unset",
   !(tools.pg_dump && tools.pg_restore) &&
     "pg_dump/pg_restore absent (no backup taken or verified)"]
    .filter(Boolean).join("; ") || "guards satisfied");
step("load", "load-soak synthetic loopback (S0 smoke 8c/10s)",
  "ready", "embedded PGlite fixture numbers only, not capacity; " +
  "real-PG stages S1-S7 in 01-*.md need staging host + harness " +
  "real-PG mode (not implemented)");
step("load", "500-registered measurement stages S1-S7",
  "manual", "owner DAU assumption + disposable real-PG staging " +
  "required; no capacity claim until run with artifacts [01]");

const ownerInputs = OWNER_INPUTS.map(([env, what]) => ({
  env, what, present: present(env),
}));

let exitCode = 0;
const executed = [];
if (execute) {
  const run = (label, cmd, argv, env = process.env) => {
    const r = spawnSync(cmd, argv,
      { env, encoding: "utf8", timeout: 180_000 });
    executed.push({ label, status: r.status ?? 1,
      // Child output may contain counts/ports only by design of
      // the delegated scripts; cap it and never include env.
      output: String(r.stdout ?? "").slice(0, 2000),
      error: String(r.stderr ?? "").slice(0, 500) });
    if (r.status !== 0) exitCode = r.status === 2 ? 2 : 1;
    return r.status === 0;
  };
  if (phase === "preflight" || phase === "config") {
    // Local checks above already ran; config also validates the
    // real env if one is set, reporting only an error count.
    if (phase === "config" && present("ADDA_MODE")) {
      try {
        loadConfig(process.env);
        executed.push({ label: "real env loadConfig", status: 0 });
      } catch (e) {
        executed.push({ label: "real env loadConfig", status: 1,
          errorCount: e.errors?.length ?? 1 });
        exitCode = 1;
      }
    }
    if (matrix.some((r) => !r.pass)) exitCode = 1;
  } else if (phase === "compose") {
    if (!composeTool || !composeFile || !existsSync(composeFile)) {
      console.error("refused: compose needs docker/podman + " +
        "ADDA_STAGING_COMPOSE_FILE pointing at an existing file");
      process.exit(2);
    }
    const text = readFileSync(composeFile, "utf8");
    if (!composeLoopbackOnly(text) ||
        /0\.0\.0\.0:\d+:/.test(text)) {
      console.error("refused: compose file must publish DB " +
        "loopback-only 127.0.0.1:54329:5432 and every " +
        "published port loopback-only (a bare host:container " +
        "mapping publishes on all interfaces)");
      process.exit(2);
    }
    if (run("compose config -q", composeTool,
        ["compose", "-f", composeFile, "config", "-q"]) &&
        run("compose up -d db", composeTool,
          ["compose", "-f", composeFile, "up", "-d", "db"]) &&
        process.env.ADDA_STAGING_APP_PROFILE === "1")
      run("compose up -d app (profile)", composeTool,
        ["compose", "-f", composeFile, "--profile", "app",
          "up", "-d", "app"]);
  } else if (phase === "health") {
    // REV-19: Number() coercion accepted "0x10"/" 4184 "/"1e3"
    // forms (config.mjs REV-12 pattern); decimal digits only.
    const port = /^\d+$/.test(process.env.PORT ?? "4184")
      ? Number(process.env.PORT ?? "4184") : NaN;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      console.error("refused: PORT must be 1..65535");
      process.exit(2);
    }
    for (const path of ["/healthz", "/readyz"]) {
      try {
        // REV-20 adversarial: fetch followed redirects, so a
        // loopback service answering 302 to somewhere else
        // entirely could report healthy from a target this
        // phase never agreed to contact. Loopback health is
        // the literal endpoint or a failure.
        const res = await fetch(`http://127.0.0.1:${port}${path}`,
          { signal: AbortSignal.timeout(5000),
            redirect: "manual" });
        executed.push({ label: "GET " + path, status: res.status });
        if (!res.ok) exitCode = 1;
      } catch {
        executed.push({ label: "GET " + path, status: 0,
          error: "unreachable on loopback" });
        exitCode = 1;
      }
    }
  } else if (phase === "backup") {
    if (!disposableOk) {
      console.error("refused: env is not the exact disposable " +
        "adda_staging database on 127.0.0.1:54329");
      process.exit(2);
    }
    run("backup-drill", process.execPath,
      [join(ROOT, "scripts/backup-drill.mjs")]);
  } else if (phase === "load") {
    // REV-19: same Number() coercion ("0x40" ran 64 clients);
    // decimal digits only, refused rather than reinterpreted.
    const strictInt = (raw, fallback) =>
      raw === undefined ? fallback
        : /^\d+$/.test(raw) ? Number(raw) : NaN;
    const clients = strictInt(process.env.ADDA_LOAD_CLIENTS, 8);
    const duration = strictInt(process.env.ADDA_LOAD_DURATION_S, 10);
    if (!Number.isInteger(clients) || clients < 2 || clients > 64 ||
        !Number.isInteger(duration) || duration < 5 || duration > 900) {
      console.error("refused: ADDA_LOAD_CLIENTS 2..64, " +
        "ADDA_LOAD_DURATION_S 5..900 (checklist caps; longer " +
        "stages are a reviewed plan, see 01-*.md)");
      process.exit(2);
    }
    run("load-soak", process.execPath,
      [join(ROOT, "scripts/load-soak.mjs"),
        "--clients", String(clients),
        "--duration", String(duration), "--host", "127.0.0.1"]);
  }
}

const report = {
  checklist: "rev09c-staging", mode: execute ? "execute" : "dry-run",
  phase, syntheticOnly: true, node: process.version,
  tools, steps,
  ownerInputsMissing: ownerInputs.filter((o) => !o.present)
    .map((o) => o.env),
  ownerInputs,
  ...(execute ? { executed } : {}),
  honesty: execute
    ? "only the phase listed under executed ran; other phases " +
      "were NOT executed"
    : "dry-run executed only the synthetic config matrix " +
      "locally; compose/health/backup/load were NOT executed",
};
if (asJson) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`staging checklist (${report.mode}, phase=${phase})`);
  for (const s of steps)
    if (phase === "all" || s.phase === phase)
      console.log(`[${s.status}] ${s.phase}: ${s.name} — ${s.detail}`);
  console.log("owner inputs missing (" +
    report.ownerInputsMissing.length + "): " +
    (report.ownerInputsMissing.join(", ") || "none"));
  for (const e of executed)
    console.log(`executed ${e.label}: status=${e.status}` +
      (e.error ? " " + e.error : ""));
  console.log(report.honesty);
}
if (!execute && strict &&
    steps.some((s) => s.status === "blocked")) exitCode = 2;
process.exit(exitCode);
