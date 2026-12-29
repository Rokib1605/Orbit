import * as oidc from "openid-client";
import { domainToUnicode } from "node:url";
import { check } from "./store.mjs";
import { discoveryGuard } from "./discovery-guard.mjs";
import { timedFetch } from "./idp-fetch.mjs";

// B66-C: B65-B canonical-host / placeholder-credential
// parity (network/config.mjs) for direct provider()
// construction, which previously checked presence only:
// deployed single-label/IP/placeholder issuers, short or
// placeholder secrets and plain-http issuers reached
// discovery instead of refusing locally as missing_config.
// Lab fixture/mock shapes are preserved (canonical and
// credential rules scope to mode !== "lab"; protocol,
// userinfo/query/fragment and issuer-path canonicality
// apply to every real issuer, iss being byte-exact).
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
const canonicalIssuerPath = (raw) => {
  const match = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*(\/[^?#]*)?/i
    .exec(raw);
  if (!match) return false;
  const path = match[1];
  return path === undefined || path === "" || (
    /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(path) &&
    !path.split("/").some((x) => x === "." || x === ".."));
};
const isPlaceholderOrLocalHost = (hostname) => {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  // B67-A: reserved/non-DNS TLDs + example ccSLD
  // (config.mjs parity).
  const labels = host.split(".");
  const exampleCcSld = labels.length >= 3 &&
    labels.at(-3) === "example" &&
    ["co", "org", "com", "net", "ac"].includes(labels.at(-2)) &&
    /^[a-z]{2}$/.test(labels.at(-1));
  // B68-A/C: template labels anywhere and bare public
  // suffixes (B67-B config parity).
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
      "azurewebsites.net", "cloudfront.net"].includes(host))
    return true;
  return exampleCcSld ||
    host === "localhost" || host.endsWith(".localhost") ||
    ["invalid", "example", "test", "local", "internal",
      "onion", "home", "lan", "corp", "intranet", "alt",
      "arpa", "localdomain", "bit", "eth", "private"].some(
      (t) => host === t || host.endsWith("." + t)) ||
    ["example.com", "example.net", "example.org"].some(
      (d) => host === d || host.endsWith("." + d));
};

// The fixture module is only loaded when the local lab explicitly requests it.
// options.discoveryGuard: {timeoutMs, failureThreshold,
// cooldownMs, maxCooldownMs, now, schedule, cancel} overrides for
// synthetic tests; defaults are the guard's (3 s timeout, breaker
// 3 failures / 30 s cooldown). Invalid values throw at
// construction, fail-closed. No option disables the guard.
// options.idpFetchTimeoutMs bounds each post-discovery IdP fetch
// (token exchange, JWKS) separately; default 5 s, no disable.
export async function provider(fixture, env = process.env, options = {}) {
  // REV-11 adversarial: only exact true is fixture. A truthy
  // non-boolean ("false", 1) previously minted fixture identity
  // in lab; it now falls through to real-provider config checks.
  fixture = fixture === true;
  // REV-13 adversarial: non-object env crashed with a TypeError;
  // snapshot the consulted keys by name once (inherited values
  // count, a getter cannot flip ADDA_MODE mid-check).
  check(env && typeof env === "object" && !Array.isArray(env),
    500, "missing_config");
  // B47-C: unreadable env/options are missing_config, never a
  // raw getter crash; options are snapshotted once so mutating
  // the wiring object cannot retarget timeouts/guard later.
  try {
    env = Object.fromEntries(
      ["ADDA_MODE", "OIDC_CLIENT_ID", "OIDC_ISSUER",
        "OIDC_CLIENT_SECRET", "ADDA_OIDC_ALLOW_HTTP_LOOPBACK"]
        .map((k) => [k, env[k]]));
  } catch { check(false, 500, "missing_config"); }
  check(options && typeof options === "object" &&
    !Array.isArray(options), 500, "missing_config");
  let idpFetchTimeoutMs, guardOptions;
  try {
    idpFetchTimeoutMs = options.idpFetchTimeoutMs;
    const g = options.discoveryGuard;
    check(g === undefined ||
      (g && typeof g === "object" && !Array.isArray(g)),
      500, "missing_config");
    guardOptions = g === undefined ? {} : {
      timeoutMs: g.timeoutMs,
      failureThreshold: g.failureThreshold,
      cooldownMs: g.cooldownMs,
      maxCooldownMs: g.maxCooldownMs,
      now: g.now, schedule: g.schedule, cancel: g.cancel,
    };
  } catch (e) {
    if (e && e.message === "missing_config") throw e;
    check(false, 500, "missing_config");
  }
  // REV-06 ID-1 + REV-10 adversarial: fixture identities must
  // never load outside explicit lab mode; an unrecognised
  // ADDA_MODE (typo/case) fails closed like production, whatever
  // the caller wired (mirrors enrollment.mjs A14).
  const mode = env.ADDA_MODE === undefined ? "lab" : env.ADDA_MODE;
  if (fixture && mode !== "lab")
    check(false, 500, "fixture_refused_in_deployed_mode");
  const id = fixture ? "orbit-local" : env.OIDC_CLIENT_ID;
  const issuer = fixture ? "https://orbit.invalid" : env.OIDC_ISSUER;
  check(
    typeof id === "string" && id && typeof issuer === "string" && issuer &&
      (fixture || (typeof env.OIDC_CLIENT_SECRET === "string" &&
        env.OIDC_CLIENT_SECRET)),
    500,
    "missing_config",
  );
  const stub = fixture
    ? await (await import("./fixture.mjs")).fixture(id, issuer)
    : null;
  // REV-05 mock-IdP seam: plain-HTTP discovery is allowed ONLY for
  // an explicit lab/test opt-in against a loopback issuer (the
  // mock ceremony test). loadConfig refuses this flag in staging/
  // production, and the check here re-verifies loopback + non-
  // deployed mode so a mis-set env cannot downgrade a real issuer.
  const issuerUrl = URL.parse(issuer);
  check(issuerUrl, 500, "missing_config");
  const loopbackHttp =
    env.ADDA_OIDC_ALLOW_HTTP_LOOPBACK === "1" &&
    mode === "lab" &&
    issuerUrl.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(issuerUrl.hostname);
  if (!fixture) {
    check((issuerUrl.protocol === "https:" || loopbackHttp) &&
      !issuerUrl.username && !issuerUrl.password &&
      !issuerUrl.search && !issuerUrl.hash &&
      canonicalIssuerPath(issuer), 500, "missing_config");
    if (mode !== "lab")
      check(isCanonicalRealHost(issuer, issuerUrl) &&
        !isPlaceholderOrLocalHost(issuerUrl.hostname) &&
        !/\s/.test(id) && !isPlaceholderCredential(id) &&
        typeof env.OIDC_CLIENT_SECRET === "string" &&
        env.OIDC_CLIENT_SECRET.trim().length >= 16 &&
        env.OIDC_CLIENT_SECRET === env.OIDC_CLIENT_SECRET.trim() &&
        !isPlaceholderCredential(env.OIDC_CLIENT_SECRET) &&
        !secretDerivedFromClientId(id, env.OIDC_CLIENT_SECRET),
        500, "missing_config");
  }
  // SEC-02 G8: openid-client caches JWKS per Configuration
  // (unknown-kid refetch only once the cache is >=60 s old,
  // expiry at >=300 s), so a Zitadel key rotation inside one
  // long-lived provider() instance rejected the new kid and
  // kept verifying the retired key until restart. Retrying
  // after a failed finish cannot fix this: the authorization
  // code is single-use and already consumed by the token
  // exchange that failed verification. Instead finish()
  // re-runs discovery BEFORE exchanging the code, so the
  // verification below always uses a fresh Configuration with
  // an empty JWKS cache and fetches the current JWKS. Bounded:
  // concurrent finishes share one in-flight rediscovery
  // (single-flight), sequential finishes cost one discovery
  // GET each, and finish is ceremony-gated by callers
  // (enrollment burns the pending ceremony per attempt).
  // Rediscovery failure rejects before the code is exchanged,
  // so no identity is minted and the code is not burned at
  // the IdP. The fixture stub is exempt (no network, fixed
  // synthetic key). begin() uses the construction/last-finish
  // configuration; authorize-endpoint staleness there is an
  // availability retry, never a verification weakening.
  // P01 discovery guard: timeout + circuit breaker around the
  // discovery FETCH only (construction and every G8 rediscovery).
  // Fail-closed: timeout/error/open breaker throws generic
  // discovery_unavailable before any code exchange, so the
  // single-use code is not burned at the IdP and no stale config
  // is ever used. The PKCE S256 check (G10) stays OUTSIDE the
  // guard so pkce_s256_not_advertised remains a distinct,
  // non-transient refusal and does not count toward the breaker.
  // The guard AbortSignal is merged into the discovery fetch via
  // customFetch; it is reset on the resolved Configuration so a
  // later token/JWKS request never inherits a discovery signal.
  timedFetch(fetch, idpFetchTimeoutMs); // validate eagerly
  const guard = discoveryGuard({
    ...guardOptions,
    discover: async (signal) => {
      const fresh = await oidc.discovery(
        issuerUrl,
        id,
        env.OIDC_CLIENT_SECRET,
        undefined,
        {
          ...(loopbackHttp
            ? { execute: [oidc.allowInsecureRequests] } : {}),
          [oidc.customFetch]: (url, opts) => fetch(url, {
            ...opts,
            signal: opts?.signal
              ? AbortSignal.any([opts.signal, signal]) : signal,
          }),
        },
      );
      // AUTONOMOUS-NEXT2-B: post-discovery fetches (token, JWKS)
      // get their own per-call deadline instead of the previous
      // unbounded plain fetch; the discovery guard signal is NOT
      // reused (it is already spent/aborted by then). No retry:
      // the code is single-use. See idp-fetch.mjs.
      fresh[oidc.customFetch] =
        timedFetch(fetch, idpFetchTimeoutMs);
      return fresh;
    },
  });
  const discover = async () => {
    const fresh = await guard.discover();
    oidc.enableNonRepudiationChecks(fresh);
    // SEC-02 G10: the client always sends an S256 challenge,
    // but never checked the tenant advertises it; a plain-only
    // (or PKCE-less) tenant passed locally and failed only at
    // authorize time in the browser. Refuse at discovery --
    // construction and every G8 rediscovery -- so a tenant
    // change that drops S256 fails closed before any code is
    // exchanged. supportsPKCE() reads
    // code_challenge_methods_supported from discovery.
    check(fresh.serverMetadata().supportsPKCE("S256"),
      500, "pkce_s256_not_advertised");
    return fresh;
  };
  let config = stub?.config ?? (await discover());
  if (stub) {
    oidc.enableNonRepudiationChecks(config);
    // G10 applies to the fixture too: fixture.mjs advertises
    // S256 and enforces the verifier digest at its token
    // endpoint, so the check is uniform, not exempted.
    check(config.serverMetadata().supportsPKCE("S256"),
      500, "pkce_s256_not_advertised");
  }
  let refreshing = null;
  const refreshConfig = () => {
    if (stub) return Promise.resolve(config);
    if (!refreshing) {
      const pending = discover().then((fresh) => {
        config = fresh;
        return fresh;
      });
      refreshing = pending;
      const clear = () => {
        if (refreshing === pending) refreshing = null;
      };
      pending.then(clear, clear);
    }
    return refreshing;
  };
  // SEC-02 G11: provider.begin used to accept any redirect_uri
  // (http, custom scheme); enrollment.mjs was the only guard,
  // so any other caller inherited a hijackable redirect.
  // Defense in depth: a fixed https URL (no userinfo/query/
  // fragment, canonical path) is required. Two lab-only
  // exceptions, neither reachable deployed: the fixture
  // identity server redirects to http://localhost:<port>/
  // callback, and the fixture enrollment redirect is
  // https://client.invalid/... (placeholder host, https).
  // Deployed/unknown modes additionally refuse placeholder,
  // loopback and IP-literal redirect hosts.
  const checkRedirect = (redirect_uri) => {
    const url = typeof redirect_uri === "string"
      ? URL.parse(redirect_uri) : null;
    const rawPath = url
      ? /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*(\/[^?#]*)?/i
          .exec(redirect_uri)?.[1] ?? "" : null;
    const canonical = rawPath === "" ||
      (/^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(rawPath) &&
        !rawPath.split("/").some((s) => s === "." || s === ".."));
    const fixtureLoopback = fixture && mode === "lab" &&
      url?.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    check(url && canonical && !url.username && !url.password &&
      !url.search && !url.hash &&
      (url.protocol === "https:" || fixtureLoopback),
      500, "invalid_redirect_uri");
    if (mode !== "lab") {
      const host = url.hostname.toLowerCase().replace(/\.$/, "");
      // B66-C: canonical host form (uppercase/trailing-dot/
      // underscore/single-label/numeric-TLD refused; the
      // explicit :443 form stays accepted, G5 pinned).
      check(isCanonicalRealHost(redirect_uri, url,
          { allowDefaultPort: true }) &&
        !host.includes(":") &&
        !/^\d+(\.\d+){0,3}$/.test(host) &&
        !isPlaceholderOrLocalHost(host),
        500, "invalid_redirect_uri");
    }
  };
  return {
    // Breaker metrics only (state/counts, no issuer or error
    // detail) for alerting/tests; fixture never discovers.
    discoverySnapshot: () => guard.snapshot(),
    async begin(redirect_uri, account) {
      checkRedirect(redirect_uri);
      const verifier = oidc.randomPKCECodeVerifier(),
        nonce = oidc.randomNonce(),
        state = oidc.randomState();
      const params = {
        redirect_uri,
        scope: "openid email profile",
        nonce,
        state,
        code_challenge_method: "S256",
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      };
      const url = oidc.buildAuthorizationUrl(config, params);
      return {
        url: stub ? stub.redirect(params, account) : url.href,
        // B51-A BA51-1: bind the callback to this redirect
        // (finish validates origin+path before exchange).
        proof: { state, nonce, verifier, redirect_uri },
      };
    },
    async finish(url, proof) {
      // B47-C: snapshot proof once; unreadable = unavailable.
      let state, nonce, verifier, redirectUri;
      try {
        state = proof?.state; nonce = proof?.nonce;
        verifier = proof?.verifier;
        redirectUri = proof?.redirect_uri;
      } catch { check(false); }
      check(redirectUri === undefined ||
        (typeof redirectUri === "string" &&
          redirectUri.length >= 1 && redirectUri.length <= 2048));
      check([state, nonce, verifier].every((v) =>
        typeof v === "string" && v.length >= 1 && v.length <= 512));
      // B49-A BA49-5: snapshot + validate the callback BEFORE
      // rediscovery/exchange. A duplicate code/state, wrong
      // state, error param, fragment or unreadable url shape
      // previously reached openid-client raw (and, for a real
      // IdP, triggered a discovery GET + breaker accounting
      // per garbage callback, with the single-use code's
      // fate left to library ordering). Exactly one code and
      // one state matching the proof, no error, no fragment;
      // the snapshot string is the only value used below.
      let callback;
      try {
        callback = typeof url === "string" ? url : String(url);
      } catch { callback = null; }
      const parsed = typeof callback === "string" &&
        callback.length >= 1 && callback.length <= 8192 &&
        !callback.includes("#") ? URL.parse(callback) : null;
      // B51-A BA51-1: the callback base must be a redirect
      // begin() could have issued (https or fixture
      // loopback, canonical path, no userinfo) and, when
      // the proof carries it, exactly begin's redirect_uri.
      // Wrong scheme/host/path/port previously reached the
      // token exchange and burned the single-use code on
      // the IdP's redirect_uri mismatch.
      const callbackBase = parsed
        ? parsed.origin +
          (parsed.pathname === "/" ? "" : parsed.pathname)
        : null;
      let baseOk = false;
      try {
        if (parsed && !parsed.username && !parsed.password) {
          checkRedirect(callbackBase);
          baseOk = redirectUri === undefined ||
            callbackBase === redirectUri;
        }
      } catch { baseOk = false; }
      check(parsed && baseOk &&
        !parsed.searchParams.has("error") &&
        parsed.searchParams.getAll("code").length === 1 &&
        parsed.searchParams.get("code").length >= 1 &&
        parsed.searchParams.get("code").length <= 2048 &&
        parsed.searchParams.getAll("state").length === 1 &&
        parsed.searchParams.get("state") === state);
      // G8: fresh discovery/JWKS before the single-use code
      // exchange (see discover() above). Capture the refreshed
      // configuration so a concurrent refresh cannot swap it
      // mid-exchange.
      const current = await refreshConfig();
      const result = await oidc.authorizationCodeGrant(current, parsed, {
        expectedState: state,
        expectedNonce: nonce,
        pkceCodeVerifier: verifier,
        idTokenExpected: true,
      });
      // B47-C: snapshot claims once; validated fields are the
      // returned fields, never a second getter read.
      let claims;
      try {
        // B65-C: claims() throwing escaped raw, aud was read
        // twice (Array.isArray, then spread), and the spread
        // invoked a custom iterator that could yield the
        // client id the elements never contained (or hang).
        // Snapshot aud exactly once: length once, capped,
        // index reads only, iterator never invoked.
        const rawClaims = result.claims();
        const rawAud = rawClaims?.aud;
        let audSnap = rawAud;
        if (Array.isArray(rawAud)) {
          const len = rawAud.length;
          check(Number.isSafeInteger(len) && len >= 0 && len <= 64);
          audSnap = [];
          for (let i = 0; i < len; i++) audSnap.push(rawAud[i]);
        }
        claims = {
          iss: rawClaims?.iss, sub: rawClaims?.sub,
          aud: audSnap,
          exp: rawClaims?.exp, iat: rawClaims?.iat,
          email: rawClaims?.email,
          email_verified: rawClaims?.email_verified,
          given_name: rawClaims?.given_name,
        };
      } catch { check(false); }
      // openid-client verifies signature, issuer, audience, expiry and
      // nonce. Re-assert the identity-binding claims here so a library
      // or provider change cannot silently weaken account identity:
      // identity is (iss, sub) only, never email.
      const aud = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud];
      check(
        claims?.iss === issuer &&
          aud.includes(id) &&
          typeof claims.sub === "string" &&
          claims.sub.length >= 1 && claims.sub.length <= 255 &&
          Number.isFinite(claims.exp) && claims.exp * 1000 > Date.now() &&
          // SEC-02 G9: iat was unbounded (1 h-future and
          // 30 d-old tokens accepted; only exp/nbf checked).
          // The id_token is minted at the token exchange this
          // finish() just performed, so it must be fresh:
          // finite numeric iat, at most 60 s in the future
          // (clock skew) and at most 10 min old. A replayed
          // or pre-minted token with a long exp no longer
          // binds an identity.
          Number.isFinite(claims.iat) &&
          claims.iat * 1000 <= Date.now() + 60_000 &&
          claims.iat * 1000 >= Date.now() - 600_000,
      );
      // Email is profile data, not identity. OTP/passkey providers may
      // not supply it; when present it must be verified before use.
      check(
        claims.email === undefined ||
          (claims.email_verified === true &&
            typeof claims.email === "string" &&
            claims.email.length > 0 && claims.email.length <= 320),
      );
      return {
        issuer: claims.iss,
        subject: claims.sub,
        alias:
          typeof claims.given_name === "string"
            ? claims.given_name.slice(0, 30)
            : "Friend",
      };
    },
  };
}
