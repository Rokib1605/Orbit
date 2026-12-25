// MB06 staging configuration validation. Fail closed: a staging or
// production process must refuse to start on missing/weak config
// instead of silently falling back to lab defaults. Secrets are
// validated for presence/shape only and never logged or returned.
import { schemaVersion } from "./database.mjs";
import { featureFlags } from "./flags.mjs";

const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MODES = ["lab", "staging", "production"];

export function loadConfig(env = process.env) {
  const errors = [];
  const mode = env.ADDA_MODE ?? "lab";
  if (!MODES.includes(mode)) errors.push("ADDA_MODE must be lab|staging|production");
  const deployed = mode !== "lab";

  const databaseUrl = env.DATABASE_URL ?? "";
  if (deployed) {
    const db = URL.parse(databaseUrl);
    if (!db?.hostname || !["postgres:", "postgresql:"].includes(db.protocol) ||
        db.pathname.length < 2 || db.searchParams.has("host") || db.searchParams.has("hostaddr"))
      errors.push("DATABASE_URL must specify a PostgreSQL host and database");
    else if (localHosts.has(db.hostname) &&
        (mode !== "staging" || env.ADDA_ALLOW_LOCAL_DB !== "1"))
      errors.push("Local databases require explicit disposable staging mode");
  }

  const port = Number(env.PORT ?? 4184);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    errors.push("PORT must be 1..65535");

  // Identity provider: required outside lab, never invented here.
  const oidc = {
    issuer: env.OIDC_ISSUER ?? "",
    clientId: env.OIDC_CLIENT_ID ?? "",
    hasSecret: Boolean(env.OIDC_CLIENT_SECRET),
  };
  if (deployed) {
    const issuer = URL.parse(oidc.issuer);
    if (issuer?.protocol !== "https:" || issuer.username || issuer.password ||
        issuer.search || issuer.hash)
      errors.push("OIDC_ISSUER must be an https URL outside lab mode");
    if (!oidc.clientId) errors.push("OIDC_CLIENT_ID is required outside lab mode");
    if (!oidc.hasSecret) errors.push("OIDC_CLIENT_SECRET is required outside lab mode");
    const redirect = URL.parse(env.OIDC_REDIRECT_URI ?? "");
    if (redirect?.protocol !== "https:" || redirect.username ||
        redirect.password || redirect.search || redirect.hash)
      errors.push("OIDC_REDIRECT_URI must be a fixed https URL outside lab mode");
  }

  const flags = env.ADDA_FLAGS ?? "";
  if (deployed && featureFlags(flags, "lab").enabled("a05"))
    errors.push("a05 (MLS) must stay off until CP02 gates pass");
  const prototypeOn = ["b01","b03","b05","b06","b07","a07"].some(f =>
    flags.split(",").some(part => part.replace(/\s/g, "") === f + ":on"));
  if (mode === "production" && prototypeOn)
    errors.push("prototype features must stay off in production until promoted");
  // REV-02 plaintext promotion blocker: polls/meetups (b05) and call
  // signalling (b03) carry server-readable fields. Staging opt-in is
  // synthetic-data only and must be acknowledged explicitly, so a
  // staging host can never silently accumulate real plaintext.
  if (mode === "staging" && prototypeOn && env.ADDA_SYNTHETIC_DATA !== "1")
    errors.push("prototype features in staging require ADDA_SYNTHETIC_DATA=1 (synthetic data only; polls/meetups are plaintext)");

  const logLevel = env.ADDA_LOG_LEVEL ?? "info";
  if (!["debug", "info", "warn", "error"].includes(logLevel))
    errors.push("ADDA_LOG_LEVEL must be debug|info|warn|error");

  if (errors.length) {
    const err = new Error("Invalid configuration: " + errors.join("; "));
    err.code = "invalid_config";
    err.errors = errors;
    throw err;
  }
  const config = { mode, deployed, port, oidc, flags, logLevel };
  // Avoid returning credentials from JSON.stringify or console.log.
  return Object.defineProperty(config, "databaseUrl", { value: databaseUrl });
}

// Privacy-preserving structured log line: fixed fields only, never
// message text, tokens, envelopes or request bodies.
export function logLine(level, event, fields = {}) {
  const safe = {};
  for (const [k, v] of Object.entries(fields))
    if (["op", "code", "status", "ms", "count", "epoch"].includes(k) &&
        (typeof v === "number" || typeof v === "boolean" ||
         (typeof v === "string" && /^[a-z0-9_:-]{1,64}$/.test(v))))
      safe[k] = v;
  return JSON.stringify({ ts: new Date().toISOString(), level, event, ...safe });
}

// Readiness: database reachable + migrations applied. Liveness is
// process-only (/healthz). Returns booleans, never connection details.
export async function readiness(database) {
  try {
    return await database.transaction(async (db) => {
      const { rows } = await db.query(
        "SELECT count(*)::int AS n, min(version) AS first, max(version) AS v FROM orbit_migrations");
      const { n, first, v } = rows[0];
      return { ready: first === 1 && n === schemaVersion && v === schemaVersion,
        migrations: n };
    });
  } catch {
    return { ready: false, migrations: 0 };
  }
}

// Never migrate an arbitrary DATABASE_URL inherited from an operator's shell.
export function disposableStagingUrl(env) {
  const config = loadConfig(env);
  const db = URL.parse(config.databaseUrl);
  if (config.mode !== "staging" || env.ADDA_ALLOW_LOCAL_DB !== "1" ||
      !db || !localHosts.has(db.hostname) || db.pathname !== "/adda_staging" ||
      db.search || db.hash || db.port !== "54329")
    throw new Error("Expected local disposable adda_staging database on port 54329");
  return config.databaseUrl;
}
