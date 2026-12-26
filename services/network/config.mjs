// MB06 staging configuration validation. Fail closed: a staging or
// production process must refuse to start on missing/weak config
// instead of silently falling back to lab defaults. Secrets are
// validated for presence/shape only and never logged or returned.
import { schemaVersion } from "./database.mjs";
import { parseFlags, PROTOTYPE_FEATURES } from "./flags.mjs";

const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MODES = ["lab", "staging", "production"];

export function loadConfig(env = process.env) {
  const errors = [];
  const mode = env.ADDA_MODE ?? "lab";
  if (!MODES.includes(mode)) errors.push("ADDA_MODE must be lab|staging|production");
  const deployed = mode !== "lab";

  const databaseUrl = env.DATABASE_URL ?? "";
  // A13 (REV-03 review): lab must never point at a remote database
  // (prototype flags default on in lab); deployed remote databases
  // require TLS verify-full or an explicit operator acknowledgement
  // for a private-network hop. Disposable local staging is exempt.
  if (databaseUrl) {
    const db = URL.parse(databaseUrl);
    if (!db?.hostname || !["postgres:", "postgresql:"].includes(db.protocol) ||
        db.pathname.length < 2 || db.searchParams.has("host") || db.searchParams.has("hostaddr"))
      errors.push("DATABASE_URL must specify a PostgreSQL host and database");
    else if (!deployed && !localHosts.has(db.hostname))
      errors.push("lab mode refuses a remote DATABASE_URL (use staging with synthetic-data ack)");
    else if (deployed && localHosts.has(db.hostname) &&
        (mode !== "staging" || env.ADDA_ALLOW_LOCAL_DB !== "1"))
      errors.push("Local databases require explicit disposable staging mode");
    else if (deployed && !localHosts.has(db.hostname) &&
        db.searchParams.get("sslmode") !== "verify-full" &&
        env.ADDA_DB_TLS_ACK !== "1")
      errors.push("remote DATABASE_URL requires sslmode=verify-full (or ADDA_DB_TLS_ACK=1 for a private-network hop)");
  } else if (deployed) {
    errors.push("DATABASE_URL must specify a PostgreSQL host and database");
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
    else if ((env.OIDC_CLIENT_SECRET ?? "").length < 16)
      errors.push("OIDC_CLIENT_SECRET must be at least 16 characters outside lab mode");
    const redirect = URL.parse(env.OIDC_REDIRECT_URI ?? "");
    if (redirect?.protocol !== "https:" || redirect.username ||
        redirect.password || redirect.search || redirect.hash)
      errors.push("OIDC_REDIRECT_URI must be a fixed https URL outside lab mode");
  }

  // REV-03 IdP selection (gate decision: Zitadel primary, Logto
  // fallback; docs/ADDA_GATE_DECISIONS.md + docs/staging/
  // zitadel.env.template). Naming a real IdP tightens validation:
  // placeholder issuers are refused and production requires the
  // Android App Links host so the OIDC redirect cannot silently
  // fall back to a hijackable custom scheme. No tenant, domain or
  // credential is invented here; owner supplies them.
  const idp = env.ADDA_IDP ?? "";
  const appLinkHost = env.ADDA_APP_LINK_HOST ?? "";
  if (idp && !["zitadel", "logto"].includes(idp))
    errors.push("ADDA_IDP must be zitadel|logto when set");
  if (appLinkHost && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(appLinkHost))
    errors.push("ADDA_APP_LINK_HOST must be a bare hostname (no scheme, port or path)");
  if (deployed && idp) {
    const issuer = URL.parse(oidc.issuer);
    if (issuer && (issuer.hostname.endsWith(".invalid") ||
        localHosts.has(issuer.hostname)))
      errors.push("OIDC_ISSUER must be the real IdP issuer when ADDA_IDP is set (no placeholder/localhost)");
    const redirect = URL.parse(env.OIDC_REDIRECT_URI ?? "");
    if (appLinkHost && redirect && redirect.hostname !== appLinkHost)
      errors.push("OIDC_REDIRECT_URI host must equal ADDA_APP_LINK_HOST");
    if (mode === "production" && !appLinkHost)
      errors.push("ADDA_APP_LINK_HOST is required in production when ADDA_IDP is set");
  }

  const flags = env.ADDA_FLAGS ?? "";
  // A5/X1: one strict parser shared with flags.mjs. Malformed or
  // unknown tokens are a startup error, never silently ignored, so
  // config and runtime cannot disagree about what is enabled.
  let parsedFlags = new Map();
  try { parsedFlags = parseFlags(flags); }
  catch (e) { errors.push(e.message); }
  if (deployed && parsedFlags.get("a05") === true)
    errors.push("a05 (MLS) must stay off until CP02 gates pass");
  const prototypeOn = PROTOTYPE_FEATURES.some(f => parsedFlags.get(f) === true);
  if (mode === "production" && prototypeOn)
    errors.push("prototype features must stay off in production until promoted");
  // REV-02 plaintext promotion blocker + X1 core gate: prototype
  // opt-in and core content ops in staging are synthetic-data only
  // and must be acknowledged explicitly, so a staging host can
  // never silently accumulate real plaintext. Production core is
  // hard-off in flags.mjs until MLS+IdP promotion.
  if (mode === "staging" && (prototypeOn || parsedFlags.get("core") === true) &&
      env.ADDA_SYNTHETIC_DATA !== "1")
    errors.push("prototype/core features in staging require ADDA_SYNTHETIC_DATA=1 (synthetic data only; polls/meetups/core envelopes are plaintext until CP02)");
  if (mode === "production" && parsedFlags.get("core") === true)
    errors.push("core content ops are hard-off in production until MLS+IdP gates pass (X1)");

  // A4 registration policy: closed by default outside lab. "open"
  // or an allowlist must be chosen explicitly by the owner.
  const registration = env.ADDA_REGISTRATION ?? (deployed ? "closed" : "open");
  if (!["closed", "open", "allowlist"].includes(registration))
    errors.push("ADDA_REGISTRATION must be closed|open|allowlist");
  if (registration === "allowlist" && !(env.ADDA_REGISTRATION_ALLOWLIST ?? "").trim())
    errors.push("ADDA_REGISTRATION=allowlist requires ADDA_REGISTRATION_ALLOWLIST");

  // REV-05: the OIDC loopback-HTTP seam exists only so the mock-IdP
  // ceremony test can run discovery/JWKS/token against 127.0.0.1.
  // It is a startup error in any deployed mode, so it can never
  // weaken a staging/production issuer to plain HTTP.
  if (deployed && env.ADDA_OIDC_ALLOW_HTTP_LOOPBACK === "1")
    errors.push("ADDA_OIDC_ALLOW_HTTP_LOOPBACK is lab/test-only and refused outside lab mode");

  const logLevel = env.ADDA_LOG_LEVEL ?? "info";
  if (!["debug", "info", "warn", "error"].includes(logLevel))
    errors.push("ADDA_LOG_LEVEL must be debug|info|warn|error");

  if (errors.length) {
    const err = new Error("Invalid configuration: " + errors.join("; "));
    err.code = "invalid_config";
    err.errors = errors;
    throw err;
  }
  const config = { mode, deployed, port, oidc, flags, logLevel,
    idp: idp || null, appLinkHost: appLinkHost || null, registration };
  // Avoid returning credentials from JSON.stringify or console.log.
  return Object.defineProperty(config, "databaseUrl", { value: databaseUrl });
}

// REV-05 hardening: ADDA_WORKER_TICK_MS=abc previously parsed to
// NaN, Math.max(1000, NaN) is NaN, and setInterval(fn, NaN) fires
// every ~1 ms — a self-inflicted database hammer. Parse strictly:
// finite integer clamped to 1 s..1 h, anything else is the default.
export function workerTickMs(env = process.env) {
  const raw = env.ADDA_WORKER_TICK_MS;
  if (raw === undefined || raw === "") return 5000;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 5000;
  return Math.min(3_600_000, Math.max(1000, Math.floor(n)));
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
