// MB06 staging configuration validation. Fail closed: a staging or
// production process must refuse to start on missing/weak config
// instead of silently falling back to lab defaults. Secrets are
// validated for presence/shape only and never logged or returned.
const MODES = ["lab", "staging", "production"];

export function loadConfig(env = process.env) {
  const errors = [];
  const mode = env.ADDA_MODE ?? "lab";
  if (!MODES.includes(mode)) errors.push("ADDA_MODE must be lab|staging|production");
  const deployed = mode !== "lab";

  const databaseUrl = env.DATABASE_URL ?? "";
  if (deployed && !/^postgres(ql)?:\/\//.test(databaseUrl))
    errors.push("DATABASE_URL (postgres://…) is required outside lab mode");
  if (deployed && /localhost|127\.0\.0\.1/.test(databaseUrl) &&
      env.ADDA_ALLOW_LOCAL_DB !== "1")
    errors.push("DATABASE_URL points at localhost; set ADDA_ALLOW_LOCAL_DB=1 only for disposable local staging");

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
    if (!/^https:\/\//.test(oidc.issuer))
      errors.push("OIDC_ISSUER must be an https URL outside lab mode");
    if (!oidc.clientId) errors.push("OIDC_CLIENT_ID is required outside lab mode");
    if (!oidc.hasSecret) errors.push("OIDC_CLIENT_SECRET is required outside lab mode");
  }

  const flags = env.ADDA_FLAGS ?? "";
  if (deployed && /(^|,)a05:on/.test(flags))
    errors.push("a05 (MLS) must stay off until CP02 gates pass");

  const logLevel = env.ADDA_LOG_LEVEL ?? "info";
  if (!["debug", "info", "warn", "error"].includes(logLevel))
    errors.push("ADDA_LOG_LEVEL must be debug|info|warn|error");

  if (errors.length) {
    const err = new Error("Invalid configuration: " + errors.join("; "));
    err.code = "invalid_config";
    err.errors = errors;
    throw err;
  }
  return { mode, deployed, databaseUrl, port, oidc, flags, logLevel };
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
        "SELECT max(version) AS v FROM orbit_migrations");
      return { ready: Number(rows[0]?.v) >= 18, migrations: Number(rows[0]?.v ?? 0) };
    });
  } catch {
    return { ready: false, migrations: 0 };
  }
}
