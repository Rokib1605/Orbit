import * as oidc from "openid-client";
import { check } from "./provider-support.mjs";
import { discoveryGuard } from "./discovery-guard.mjs";
import { timedFetch } from "./idp-fetch.mjs";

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
      check(!host.includes(":") &&
        !/^\d+(\.\d+){0,3}$/.test(host) &&
        host !== "localhost" && !host.endsWith(".localhost") &&
        !["invalid", "example", "test"].some(
          (tld) => host === tld || host.endsWith("." + tld)) &&
        !["example.com", "example.net", "example.org"].some(
          (d) => host === d || host.endsWith("." + d)),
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
        proof: { state, nonce, verifier },
      };
    },
    async finish(url, proof) {
      // B47-C: snapshot proof once; unreadable = unavailable.
      let state, nonce, verifier;
      try {
        state = proof?.state; nonce = proof?.nonce;
        verifier = proof?.verifier;
      } catch { check(false); }
      check([state, nonce, verifier].every((v) =>
        typeof v === "string" && v.length >= 1 && v.length <= 512));
      // G8: fresh discovery/JWKS before the single-use code
      // exchange (see discover() above). Capture the refreshed
      // configuration so a concurrent refresh cannot swap it
      // mid-exchange.
      const current = await refreshConfig();
      const result = await oidc.authorizationCodeGrant(current, url, {
        expectedState: state,
        expectedNonce: nonce,
        pkceCodeVerifier: verifier,
        idTokenExpected: true,
      });
      // B47-C: snapshot claims once; validated fields are the
      // returned fields, never a second getter read.
      const rawClaims = result.claims();
      let claims;
      try {
        claims = {
          iss: rawClaims?.iss, sub: rawClaims?.sub,
          aud: Array.isArray(rawClaims?.aud)
            ? [...rawClaims.aud] : rawClaims?.aud,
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
