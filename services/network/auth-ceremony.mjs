// B37-B P01 real auth wiring: lazy ceremony facade mounted by
// server.mjs behind the oidc_ceremony flag (default OFF;
// production/unknown forced off in flags.mjs, explicit ":on"
// startup-refused in config.mjs -- gates unchanged).
//
// Fail-closed contract: when the flag is on but the identity
// provider is absent/misconfigured/unreachable, every ceremony
// op rejects with AuthUnavailableError (HTTP 503
// auth_unavailable) and NO session is minted. There is no
// fallback identity, no fixture outside explicit lab, and no
// credential is invented, defaulted or logged here: presence
// of OIDC_CLIENT_SECRET is checked, its value never leaves env.
//
// Construction is synchronous and network-free: the PKCE +
// App Links contract is validated up front, and enrollment()
// (which runs OIDC discovery, incl. the S256 advertisement
// check in provider.mjs) is built lazily on the first op.
// A discovery/config failure is cached only for a short
// cooldown so a provider that comes up later is picked up
// without a restart; success is cached for the process.
// Pending ceremonies live inside the cached enrollment()
// instance, so begin/finish/approval/recovery share state.
import { enrollment } from "./enrollment.mjs";

export class AuthUnavailableError extends Error {
  constructor(reason) {
    super("auth_unavailable");
    this.name = "AuthUnavailableError";
    this.code = "auth_unavailable";
    this.status = 503;
    // Operator-facing classification only (never a secret,
    // issuer URL, client id or provider response body).
    this.reason = reason;
  }
}

const ENV_KEYS = ["ADDA_MODE", "ADDA_REGISTRATION",
  "ADDA_REGISTRATION_ALLOWLIST", "ADDA_FLAGS",
  "ADDA_SYNTHETIC_DATA", "ADDA_APP_LINK_HOST", "OIDC_ISSUER",
  "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_REDIRECT_URI",
  "ADDA_OIDC_ALLOW_HTTP_LOOPBACK"];
const PLACEHOLDER_TLDS = ["invalid", "example", "test"];
const isPlaceholderHost = (host) => {
  const h = host.toLowerCase().replace(/\.$/, "");
  return h === "localhost" || h.endsWith(".localhost") ||
    PLACEHOLDER_TLDS.some((t) => h === t || h.endsWith("." + t)) ||
    ["example.com", "example.net", "example.org"].some(
      (d) => h === d || h.endsWith("." + d));
};
const isIpLiteral = (host) =>
  host.includes(":") || /^\d+(\.\d+){0,3}$/.test(host);
// Canonical path: no dot segments, no encoded/empty segments,
// no trailing slash (mirrors config.mjs isCanonicalUrlPath and
// provider.mjs checkRedirect; Zitadel exact-matches redirect_uri).
const canonicalPath = (raw) => {
  const path = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*(\/[^?#]*)?/i
    .exec(raw)?.[1] ?? null;
  return path !== null && path.length > 1 &&
    /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(path) &&
    !path.split("/").some((s) => s === "." || s === "..");
};

// Pure contract validation (no network, no secrets returned).
// Returns {ok:true, mode, redirectHost} or {ok:false, reason}.
// Reasons: provider_absent | provider_misconfigured |
// applink_mismatch. fixture:true is lab-only test wiring and
// skips provider presence (enrollment/provider still refuse
// fixture outside lab); server.mjs never passes it.
export function validateAuthContract(env, options = {}) {
  if (!env || typeof env !== "object" || Array.isArray(env))
    return { ok: false, reason: "provider_misconfigured" };
  // B46-C: a throwing env/options getter threw raw out of this
  // pure validator (and out of createAuthCeremony, crashing
  // server startup instead of mounting the fail-closed 503
  // facade). Unreadable wiring is provider_misconfigured.
  let fixture, snap;
  try {
    fixture = options?.fixture === true;
    snap = Object.fromEntries(ENV_KEYS.map((k) => [k, env[k]]));
  } catch { return { ok: false, reason: "provider_misconfigured" }; }
  for (const k of ENV_KEYS)
    if (snap[k] !== undefined && typeof snap[k] !== "string")
      return { ok: false, reason: "provider_misconfigured" };
  const mode = snap.ADDA_MODE === undefined ? "lab" : snap.ADDA_MODE;
  if (!["lab", "staging", "production"].includes(mode))
    return { ok: false, mode, reason: "provider_misconfigured" };
  if (fixture === true) {
    if (mode !== "lab")
      return { ok: false, mode, reason: "provider_misconfigured" };
    return { ok: true, mode, redirectHost: "client.invalid", env: snap };
  }
  const { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId,
    OIDC_CLIENT_SECRET: secret, OIDC_REDIRECT_URI: redirect,
    ADDA_APP_LINK_HOST: appLinkHost } = snap;
  if (!issuer || !clientId || !secret || !redirect)
    return { ok: false, mode, reason: "provider_absent" };
  if (/\s/.test(clientId) || secret.trim().length < 16 ||
      /^replace[-_]/i.test(clientId) || /^replace[-_]/i.test(secret))
    return { ok: false, mode, reason: "provider_misconfigured" };
  const issuerUrl = URL.parse(issuer);
  const loopbackHttp = snap.ADDA_OIDC_ALLOW_HTTP_LOOPBACK === "1" &&
    mode === "lab" && issuerUrl?.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(issuerUrl.hostname);
  if (!issuerUrl || issuerUrl.username || issuerUrl.password ||
      issuerUrl.search || issuerUrl.hash ||
      (issuerUrl.protocol !== "https:" && !loopbackHttp) ||
      (mode !== "lab" && (isPlaceholderHost(issuerUrl.hostname) ||
        isIpLiteral(issuerUrl.hostname))))
    return { ok: false, mode, reason: "provider_misconfigured" };
  // App Links contract: the OIDC redirect is a fixed https URL
  // on a real hostname (never a custom scheme, IP literal,
  // placeholder or non-default port), pinned to
  // ADDA_APP_LINK_HOST when the owner has configured one.
  // Deployed modes require the pin (config.mjs enforces the
  // same at startup; re-checked here so a caller that bypasses
  // loadConfig still fails closed).
  const redirectUrl = URL.parse(redirect);
  if (!redirectUrl || redirectUrl.protocol !== "https:" ||
      redirectUrl.username || redirectUrl.password ||
      redirectUrl.search || redirectUrl.hash || redirectUrl.port ||
      !canonicalPath(redirect) ||
      isIpLiteral(redirectUrl.hostname) ||
      (mode !== "lab" && isPlaceholderHost(redirectUrl.hostname)))
    return { ok: false, mode, reason: "provider_misconfigured" };
  if (appLinkHost) {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/
        .test(appLinkHost) ||
        (mode !== "lab" && isPlaceholderHost(appLinkHost)))
      return { ok: false, mode, reason: "provider_misconfigured" };
    if (redirectUrl.hostname !== appLinkHost)
      return { ok: false, mode, reason: "applink_mismatch" };
  } else if (mode !== "lab") {
    return { ok: false, mode, reason: "provider_absent" };
  }
  return { ok: true, mode, redirectHost: redirectUrl.hostname, env: snap };
}

const OPS = ["begin", "finish", "requestDeviceApproval",
  "reviewDevice", "decideDevice", "claimDevice", "recover"];

// options: {env, clock, fixture + fixtureSample (lab tests
// only; the synthetic identity name enrollment.begin needs in
// fixture mode -- server.mjs never passes either),
// retryCooldownMs, loadEnrollment (test seam for discovery
// failure; defaults to the real enrollment())}
export function createAuthCeremony(database, options = {}) {
  // B46-C: snapshot every option exactly once (fixtureSample was
  // re-read per begin, so mutating the options object after
  // wiring retargeted the fixture identity); unreadable or
  // non-object options yield the fail-closed facade, never a
  // construction crash in server.mjs.
  let clock = Date.now, fixture = false, cooldownMs = 30_000,
    load = (db, opts) => enrollment(db, opts), fixtureSample,
    contract = { ok: false, reason: "provider_misconfigured" };
  try {
    if (!options || typeof options !== "object" ||
        Array.isArray(options)) throw new Error("options");
    const snap = { clock: options.clock, fixture: options.fixture,
      retryCooldownMs: options.retryCooldownMs,
      loadEnrollment: options.loadEnrollment, env: options.env,
      fixtureSample: options.fixtureSample };
    clock = typeof snap.clock === "function" ? snap.clock : Date.now;
    fixture = snap.fixture === true;
    cooldownMs = Number.isSafeInteger(snap.retryCooldownMs) &&
      snap.retryCooldownMs >= 0 ? snap.retryCooldownMs : 30_000;
    if (typeof snap.loadEnrollment === "function")
      load = snap.loadEnrollment;
    fixtureSample = snap.fixtureSample;
    contract = validateAuthContract(snap.env ?? process.env,
      { fixture });
  } catch { /* fail-closed facade above */ }
  let ready = null;       // Promise<enrollment> once built
  let failedAt = null;    // clock() of last build failure
  let failedBrokenClock = false;
  let lastReason = contract.ok ? null : contract.reason;

  async function ceremony() {
    if (!contract.ok) throw new AuthUnavailableError(contract.reason);
    if (ready) return ready;
    const now = clock();
    // B38-C adversarial: the cooldown only applied when the
    // clock was a safe integer at/after failedAt, so a NaN or
    // stepped-back clock re-ran discovery on every request
    // (provider hammering). A broken/backward clock fails
    // closed inside the cooldown; if the failure itself was
    // stamped by a broken clock, the cooldown starts at the
    // first sane reading instead of bricking auth forever.
    if (failedBrokenClock && Number.isSafeInteger(now)) {
      failedBrokenClock = false;
      failedAt = now;
    }
    if (failedAt !== null || failedBrokenClock) {
      if (!Number.isSafeInteger(now) || failedBrokenClock ||
          now < failedAt || now - failedAt < cooldownMs)
        throw new AuthUnavailableError(
          lastReason ?? "provider_unreachable");
    }
    const building = (async () => {
      try {
        const built = await load(database,
          { env: contract.env, clock, fixture });
        lastReason = null; // recovered: no stale operator reason
        failedAt = null;
        failedBrokenClock = false;
        return built;
      } catch (error) {
        // Discovery/config/PKCE-advertisement failures are
        // provider-unavailable, never a 500 and never a
        // session. The provider error detail stays server-side.
        const stamp = clock();
        if (Number.isSafeInteger(stamp)) failedAt = stamp;
        else failedBrokenClock = true;
        lastReason = error?.code === "pkce_s256_not_advertised"
          ? "pkce_s256_not_advertised" : "provider_unreachable";
        if (ready === building) ready = null;
        throw new AuthUnavailableError(lastReason);
      }
    })();
    ready = building;
    // Concurrent first ops share one discovery (single-flight);
    // a rejection must not become an unhandled rejection for
    // callers that already received it via `building`.
    building.catch(() => {});
    return building;
  }

  const facade = {
    // Non-secret operator status for startup logs / health.
    status: () => ({
      configured: contract.ok,
      reason: contract.ok ? lastReason : contract.reason,
      mode: contract.mode ?? null,
      redirectHost: contract.ok ? contract.redirectHost : null,
    }),
  };
  for (const op of OPS)
    facade[op] = async (...args) => {
      if (op === "begin" && fixture)
        args = [args[0], fixtureSample, args[2]];
      return (await ceremony())[op](...args);
    };
  return facade;
}
