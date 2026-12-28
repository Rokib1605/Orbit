// P01 token/JWKS fetch timeout (synthetic hardening; wired in
// provider.mjs, no real tenant).
//
// Gap closed (AUTONOMOUS-NEXT2-B): discoveryGuard bounded only the
// discovery GET. After discovery, provider.mjs reset customFetch to
// a plain `fetch(url, opts)`, so the token exchange and the JWKS
// fetch inside authorizationCodeGrant() had NO timeout — a hung
// IdP token/JWKS endpoint hung finish() indefinitely, holding the
// ceremony/HTTP request (and its throttle bucket) open. The code
// may already be consumed at that point, so there is deliberately
// NO retry and NO breaker here: retrying a single-use code exchange
// cannot succeed and could double-present it. Fail fast, generic.
//
// timedFetch(fetchImpl, timeoutMs) -> fetch-shaped function.
// Every call gets its own deadline (token and JWKS are separate
// calls, each bounded); a caller-supplied signal (openid-client's
// own, if any) is merged, never replaced, so caller abort still
// wins. Invalid config throws at construction, fail-closed; there
// is no option that disables the timeout (timeoutMs must be a
// positive integer 100..60_000; default in provider.mjs 5_000).
export const IDP_FETCH_DEFAULT_TIMEOUT_MS = 5_000;

export function timedFetch(fetchImpl, timeoutMs = IDP_FETCH_DEFAULT_TIMEOUT_MS) {
  if (typeof fetchImpl !== "function" ||
      !Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000)
    throw new TypeError("idp_fetch_config_invalid");
  // B33-B BC3: a shapeless caller signal threw synchronously out
  // of AbortSignal.any and string/array opts spread into the
  // fetch call, so a caller awaiting the fetch-shaped result
  // never saw a rejection. Validate opts/signal and always
  // reject (async wrapper also turns a sync-throwing fetchImpl
  // into a rejection, like real fetch).
  return async (url, opts) => {
    if (opts !== undefined &&
        (!opts || typeof opts !== "object" || Array.isArray(opts)))
      throw new TypeError("idp_fetch_options_invalid");
    // B47-C: snapshot opts once (string + symbol keys); a
    // throwing/flipping getter is the pinned options error,
    // and fetch receives exactly the validated snapshot.
    let snap;
    try {
      snap = {};
      for (const k of Reflect.ownKeys(opts ?? {}))
        snap[k] = opts[k];
    } catch { throw new TypeError("idp_fetch_options_invalid"); }
    const caller = snap.signal;
    if (caller !== undefined && !(caller instanceof AbortSignal))
      throw new TypeError("idp_fetch_options_invalid");
    const deadline = AbortSignal.timeout(timeoutMs);
    return fetchImpl(url, {
      ...snap,
      signal: caller ? AbortSignal.any([caller, deadline]) : deadline,
    });
  };
}
