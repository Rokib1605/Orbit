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
import { domainToUnicode } from "node:url";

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
const PLACEHOLDER_TLDS = ["invalid", "example", "test",
  "local", "internal", "onion", "home", "lan", "corp",
  "intranet", "alt", "arpa", "localdomain", "bit", "eth",
  "private"];
const isPlaceholderHost = (host) => {
  const h = host.toLowerCase().replace(/\.$/, "");
  // B67-A: example ccSLD (config.mjs parity).
  const labels = h.split(".");
  const exampleCcSld = labels.length >= 3 &&
    labels.at(-3) === "example" &&
    ["co", "org", "com", "net", "ac"].includes(labels.at(-2)) &&
    /^[a-z]{2}$/.test(labels.at(-1));
  // B68-A/C: template labels anywhere and bare public
  // suffixes (B67-B config parity); exampleCcSld above
  // is subsumed by the "example" label but kept explicit.
  if (labels.some((l) => ["example", "yourdomain",
      "your-domain", "yoursite", "your-site",
      "placeholder"].includes(l)))
    return true;
  if (["co.uk", "org.uk", "ac.uk", "com.au", "net.au",
      "org.au", "co.nz", "com.bd", "net.bd", "org.bd",
      "co.in", "com.br", "com.cn", "com.tw", "co.jp",
      "co.kr", "github.io", "gitlab.io", "appspot.com",
      "herokuapp.com", "netlify.app", "vercel.app",
      "firebaseapp.com", "web.app", "pages.dev",
      "workers.dev", "s3.amazonaws.com",
      "azurewebsites.net", "cloudfront.net"].includes(h))
    return true;
  return exampleCcSld ||
    h === "localhost" || h.endsWith(".localhost") ||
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

// B66-C: B65-B canonical-host / placeholder-credential
// parity (config.mjs). This validator is the documented
// re-check for callers bypassing loadConfig, yet non-lab
// accepted single-label/uppercase/trailing-dot/:443
// issuers, trailing-slash issuer paths and placeholder
// credentials that config refuses. Lab synthetic shapes
// are preserved (scope: mode !== "lab", matching the
// placeholder/IP refusal already here).
const PLACEHOLDER_WORDS = new Set([
  "changeme", "change-me", "placeholder", "example",
  "secret", "password", "letmein", "default", "test",
  "fixture", "dummy", "sample", "todo", "xxx",
  "your-client-id", "your-client-secret",
]);
// B67-A: full config.mjs placeholder class (B66-A/B):
// word+digit suffix, period to half length, phrases,
// weak-word+digits (incl. separator-squashed), repeated
// weak token, sequence/keyboard row+column walks.
const isPlaceholderCredential = (value) => {
  if (typeof value !== "string") return false;
  const v = value.trim().toLowerCase();
  if (v.startsWith("replace-") || v.startsWith("change-") ||
      v.startsWith("changeme") || PLACEHOLDER_WORDS.has(v))
    return true;
  for (const word of PLACEHOLDER_WORDS)
    if (v.startsWith(word) &&
        /^[0-9._-]*$/.test(v.slice(word.length)))
      return true;
  if (v.length >= 2 && new Set(v).size === 1) return true;
  for (let p = 1; v.length >= 12 && v.length >= 2 * p; p++) {
    let periodic = true;
    for (let i = p; i < v.length; i++)
      if (v[i] !== v[i % p]) { periodic = false; break; }
    if (periodic) return true;
  }
  const norm = v.replace(/_+/g, "-");
  if (/(^|-)(change-me|changeme|replace-me|replace-with|replace-this|insert|todo|fill-in|fill-this|placeholder)(-|$)/.test(norm) ||
      /(^|-)your-([a-z]+-)*(here|id|secret)(-|$)/.test(norm))
    return true;
  // B68-A/C: B67-B config parity -- RFC example/nil-ish/
  // repeated-digit UUID and my-*/demo-* template ids.
  if (v === "123e4567-e89b-12d3-a456-426614174000" ||
      /^0{8}-0{4}-[0-9a-f]{4}-[0-9a-f]{4}-0{11}[0-9a-f]$/.test(v) ||
      /^([0-9a-f])\1{7}-\1{4}-4\1{3}-[89ab]\1{3}-\1{12}$/.test(v) ||
      /^(my|demo)-[a-z0-9][a-z0-9-]*$/.test(norm))
    return true;
  if (/^(password|passwd|letmein|admin|secret|default|welcome|qwerty)[0-9!@#$%^&*._-]*$/.test(v) ||
      /^(password|passwd|letmein|admin|secret|default|welcome|qwerty)[0-9!@#$%^&*]*$/
        .test(v.replace(/[-_. ]/g, "")))
    return true;
  const tokens = norm.split("-").filter(
    (t) => t && !/^\d+$/.test(t));
  if (tokens.length >= 2 &&
      tokens.every((t) => t === tokens[0]) &&
      PLACEHOLDER_WORDS.has(tokens[0]))
    return true;
  const alnum = v.replace(/[^a-z0-9]/g, "");
  if (alnum.length >= 8) {
    let steps = 0;
    // B68-A/C: descending sequences (B67-B config parity).
    let downSteps = 0;
    for (let i = 1; i < alnum.length; i++) {
      const d = alnum.charCodeAt(i) - alnum.charCodeAt(i - 1);
      if (d === 1 ||
          (alnum[i - 1] === "9" && alnum[i] === "0"))
        steps++;
      if (d === -1 ||
          (alnum[i - 1] === "0" && alnum[i] === "9"))
        downSteps++;
    }
    if (steps >= (alnum.length - 1) * 0.75) return true;
    if (downSteps >= (alnum.length - 1) * 0.75)
      return true;
    for (const row of ["qwertyuiop", "asdfghjkl",
        "zxcvbnm", "1234567890",
        "1qaz2wsx3edc4rfv5tgb6yhn7ujm",
        "1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9ol0p",
        "qazwsxedcrfvtgbyhnujm"]) {
      for (const dir of [row, [...row].reverse().join("")]) {
        let best = 0;
        for (let i = 0; i < dir.length; i++)
          for (let j = i + 4; j <= dir.length; j++)
            if (alnum.includes(dir.slice(i, j)))
              best = Math.max(best, j - i);
        if (best >= 8 && best >= alnum.length * 0.5)
          return true;
      }
    }
  }
  return false;
};
// B67-A: secret equal to / derived from the public
// client id is not a secret (config.mjs parity).
const secretDerivedFromClientId = (clientId, secret) => {
  if (typeof clientId !== "string" ||
      typeof secret !== "string") return false;
  const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const c = squash(clientId), s = squash(secret);
  // B68-A/C: raw containment either direction (B67-B) and
  // separator-resquashed/reversed client id embedded in
  // the secret (config parity).
  return (clientId.length >= 8 &&
      (secret.includes(clientId) ||
        clientId.includes(secret))) ||
    (c.length >= 8 && s.length > 0 &&
      (s.includes(c) ||
        s.includes([...c].reverse().join("")))) ||
    (c.length >= 6 && s.length > 0 &&
      (s === c || (s.startsWith(c) &&
        /^\d+$/.test(s.slice(c.length)))));
};
// B67-A: canonical real host parity (config.mjs
// B66-A/B67-A): label <= 63, host <= 253, alpha-only
// TLD >= 2 or valid punycode, valid xn-- labels.
const isCanonicalRealHost = (raw, parsed,
    { allowDefaultPort = false } = {}) => {
  if (!parsed) return false;
  const authority =
    /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(raw)?.[1] ?? "";
  const expected = parsed.port
    ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  if (authority !== expected &&
      !(allowDefaultPort && authority === `${parsed.hostname}:443`))
    return false;
  const labels = parsed.hostname.split(".");
  if (labels.length < 2 || parsed.hostname.length > 253 ||
      !labels.every((label) => label.length <= 63 &&
        /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label) &&
        (!label.startsWith("xn--") ||
          domainToUnicode(label) !== label)))
    return false;
  const tld = labels.at(-1);
  return /^[a-z]{2,}$/.test(tld) ||
    /^xn--[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(tld);
};
// Issuer path: empty or canonical segments, no trailing
// slash (iss is byte-exact; config G6 parity).
const canonicalIssuerPath = (raw) => {
  const match = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*(\/[^?#]*)?/i
    .exec(raw);
  if (!match) return false;
  const path = match[1];
  return path === undefined || path === "" || (
    /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(path) &&
    !path.split("/").some((x) => x === "." || x === ".."));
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
    // B60-C: array options carrying fixture:true bypassed
    // provider presence in lab; arrays are shapeless.
    // B61-A BA61-5: function options carrying fixture
    // laundered the same way; plain objects only.
    if (!options || typeof options !== "object" ||
        Array.isArray(options))
      return { ok: false, reason: "provider_misconfigured" };
    fixture = options?.fixture === true;
    snap = Object.fromEntries(ENV_KEYS.map((k) => [k, env[k]]));
  } catch { return { ok: false, reason: "provider_misconfigured" }; }
  for (const k of ENV_KEYS)
    if (snap[k] !== undefined && typeof snap[k] !== "string")
      return { ok: false, reason: "provider_misconfigured" };
  const mode = snap.ADDA_MODE === undefined ? "lab" : snap.ADDA_MODE;
  if (!["lab", "staging", "production"].includes(mode))
    // B49-C: never echo an unvalidated mode (unbounded /
    // newline-bearing) into status() or operator logs.
    return { ok: false, mode: null, reason: "provider_misconfigured" };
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
      /^replace[-_]/i.test(clientId) || /^replace[-_]/i.test(secret) ||
      (mode !== "lab" && (secret !== secret.trim() ||
        isPlaceholderCredential(clientId) ||
        isPlaceholderCredential(secret) ||
        secretDerivedFromClientId(clientId, secret))))
    return { ok: false, mode, reason: "provider_misconfigured" };
  const issuerUrl = URL.parse(issuer);
  const loopbackHttp = snap.ADDA_OIDC_ALLOW_HTTP_LOOPBACK === "1" &&
    mode === "lab" && issuerUrl?.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(issuerUrl.hostname);
  if (!issuerUrl || issuerUrl.username || issuerUrl.password ||
      issuerUrl.search || issuerUrl.hash ||
      (issuerUrl.protocol !== "https:" && !loopbackHttp) ||
      (mode !== "lab" && (isPlaceholderHost(issuerUrl.hostname) ||
        isIpLiteral(issuerUrl.hostname) ||
        !isCanonicalRealHost(issuer, issuerUrl) ||
        !canonicalIssuerPath(issuer))))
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
      (mode !== "lab" && (isPlaceholderHost(redirectUrl.hostname) ||
        !isCanonicalRealHost(redirect, redirectUrl,
          { allowDefaultPort: true }))))
    return { ok: false, mode, reason: "provider_misconfigured" };
  if (appLinkHost) {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.([a-z]{2,}|xn--[a-z0-9][a-z0-9-]*[a-z0-9])$/
        .test(appLinkHost) ||
        appLinkHost.length > 253 ||
        appLinkHost.split(".").some((l) => l.length > 63 ||
          (l.startsWith("xn--") &&
            domainToUnicode(l) === l)) ||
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
    clock = snap.clock === undefined ? Date.now
      : typeof snap.clock === "function" ? snap.clock
      : () => { throw new Error("clock"); };
    fixture = snap.fixture === true;
    cooldownMs = Number.isSafeInteger(snap.retryCooldownMs) &&
      snap.retryCooldownMs >= 0 ? snap.retryCooldownMs : 30_000;
    if (typeof snap.loadEnrollment === "function")
      load = snap.loadEnrollment;
    fixtureSample = snap.fixtureSample;
    contract = validateAuthContract(snap.env ?? process.env,
      { fixture });
  } catch { /* fail-closed facade above */ }
  // B53-C: the database object was handed to the lazy
  // enrollment build by reference, so swapping
  // database.transaction after wiring (before the first op,
  // or between cooldown retries) retargeted the ceremony's
  // session-minting transactions, and a throwing transaction
  // getter crashed the op raw. Pin transaction exactly once
  // (intrinsic bind) into the frozen facade the build sees;
  // unreadable/shapeless wiring is a null transaction, which
  // enrollment/device-approval ops refuse sign_in (begin,
  // which needs no database, is unaffected). An explicit
  // non-function clock is a broken clock (enrollment parity),
  // not a silent fall back to the real clock: tick() below
  // then refuses discovery 503 until wiring is fixed.
  let pinnedDatabase;
  try {
    // B60-C: an array database carrying transaction pinned
    // it (notifications parity); shapeless is null.
    // B61-C: function database likewise (array was B60-C).
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    pinnedDatabase = Object.freeze({ transaction:
      typeof tx === "function"
        ? Function.prototype.bind.call(tx, database) : null });
  } catch { pinnedDatabase = Object.freeze({ transaction: null }); }
  let ready = null;       // Promise<enrollment> once built
  let failedAt = null;    // clock() of last build failure
  let failedBrokenClock = false;
  let lastReason = contract.ok ? null : contract.reason;

  // B49-C: a throwing clock crashed ceremony() raw (and masked
  // the provider failure when stamping the cooldown). An
  // unreadable clock cannot account the cooldown, so discovery
  // is not attempted under it; an already-built enrollment
  // keeps serving (its own clock handling is pinned there).
  const tick = () => {
    try {
      const value = clock();
      return Number.isSafeInteger(value) ? value : null;
    } catch { return null; }
  };

  async function ceremony() {
    if (!contract.ok) throw new AuthUnavailableError(contract.reason);
    if (ready) return ready;
    const now = tick();
    if (now === null)
      throw new AuthUnavailableError(
        lastReason ?? "provider_unreachable");
    // B38-C adversarial: the cooldown only applied when the
    // clock was a safe integer at/after failedAt, so a NaN or
    // stepped-back clock re-ran discovery on every request
    // (provider hammering). A broken/backward clock fails
    // closed inside the cooldown; if the failure itself was
    // stamped by a broken clock, the cooldown starts at the
    // first sane reading instead of bricking auth forever.
    if (failedBrokenClock) {
      failedBrokenClock = false;
      failedAt = now;
    }
    if (failedAt !== null &&
        (now < failedAt || now - failedAt < cooldownMs))
      throw new AuthUnavailableError(
        lastReason ?? "provider_unreachable");
    const building = (async () => {
      try {
        // B60-C: the validated env was handed over by
        // reference, so a failed build mutating it
        // retargeted the cooldown retry to an unvalidated
        // issuer/secret. Each build gets a fresh copy.
        const raw = await load(pinnedDatabase,
          { env: { ...contract.env }, clock, fixture });
        // B49-C: a shapeless enrollment result (null, no ops,
        // throwing/flipping op getters) was cached forever and
        // every op crashed raw TypeError with no recovery.
        // Snapshot each op exactly once; a result with no
        // usable op is a provider failure (cooldown + retry),
        // a missing single op fails that op closed 503 below.
        let ops = null;
        try {
          // B60-C: an array enrollment result carrying the
          // ops was cached as usable; shapeless is a
          // provider failure (cooldown + retry).
          if (raw && typeof raw === "object" &&
              !Array.isArray(raw))
            ops = Object.fromEntries(OPS.map((op) => {
              const fn = raw[op]; // exactly one read per op
              return [op, typeof fn === "function" ? fn : null];
            }));
        } catch { ops = null; }
        if (!ops || OPS.every((op) => ops[op] === null))
          throw new Error("enrollment_unavailable");
        lastReason = null; // recovered: no stale operator reason
        failedAt = null;
        failedBrokenClock = false;
        return { ops, self: raw };
      } catch (error) {
        // Discovery/config/PKCE-advertisement failures are
        // provider-unavailable, never a 500 and never a
        // session. The provider error detail stays server-side.
        const stamp = tick();
        if (stamp !== null) failedAt = stamp;
        else failedBrokenClock = true;
        let errorCode = null;
        try { errorCode = error?.code; } catch { errorCode = null; }
        lastReason = errorCode === "pkce_s256_not_advertised"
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
      const built = await ceremony();
      const fn = built.ops[op];
      if (typeof fn !== "function")
        throw new AuthUnavailableError("provider_unreachable");
      // B53-C: intrinsic call (b37-integrator gateOpen
      // parity): the built op's own .call could substitute a
      // different function than the snapshotted op, or throw
      // raw instead of running it (verified EVIL/raw).
      return Function.prototype.call.call(fn, built.self, ...args);
    };
  return facade;
}
