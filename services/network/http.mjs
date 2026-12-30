// Synthetic authenticated HTTP adapter. Never expose this listener publicly;
// managed identity, verified devices, HTTPS and CP02 are separate gates.
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { rpc } from "./rpc.mjs";
import { NetworkFailure } from "./delivery.mjs";
import { attributeSource, bindAddressClass, normalizeIp,
  parseTrustedProxies } from "./source-attribution.mjs";
import { safeLogLine } from "./log-redaction.mjs";
import { createRefreshLimiter } from "./refresh-limiter.mjs";
import { pinMetrics } from "./metrics.mjs";

const MAX_BODY = 64 * 1024;
// AUTONOMOUS-B adversarial: throttle buckets keyed by rotating
// values (refresh-token hash, attributed ceremony source) grew
// without bound inside their 60 s window -- cleanup only removed
// EXPIRED entries once size passed 10000, so >10k distinct keys/min
// meant unbounded memory plus an O(n) prune scan per request.
// Cap distinct keys: a NEW key at capacity fails closed (429)
// until entries expire; existing keys keep their allowance.
// Pruning is itself rate-limited so a flood of new keys cannot
// force repeated full scans. Exported for unit tests.
export function createBucketLimiter(options = {}) {
  // B56-C: options were destructured in the signature, so a
  // throwing getter / null / array crashed raw instead of
  // the pinned options refusal below (refresh-limiter
  // parity). Snapshot each option exactly once; unreadable
  // or shapeless wiring is the same refusal as bad values.
  let maxKeys, windowMs, now;
  try {
    if (!options || typeof options !== "object" ||
        Array.isArray(options))
      throw new Error("invalid bucket limiter options");
    const maxOpt = options.maxKeys, windowOpt = options.windowMs,
      nowOpt = options.now;
    maxKeys = maxOpt === undefined ? 10000 : maxOpt;
    windowMs = windowOpt === undefined ? 60000 : windowOpt;
    now = nowOpt === undefined ? Date.now : nowOpt;
  } catch {
    throw new Error("invalid bucket limiter options");
  }
  // AUTONOMOUS-NEXT2-A adversarial: unvalidated options failed
  // open -- maxKeys:NaN made the distinct-key cap comparison
  // always false (unbounded map, the exact AUTONOMOUS-B bug),
  // and windowMs<=0 reset the bucket on every call so a single
  // key was never limited. Validate like the sibling factories.
  if (!Number.isSafeInteger(maxKeys) || maxKeys < 1 ||
      !Number.isFinite(windowMs) || windowMs <= 0 ||
      typeof now !== "function")
    throw new Error("invalid bucket limiter options");
  const buckets = new Map();
  let lastPrune = 0;
  const allowed = (key, limit) => {
    // B24-B AT5: maxKeys bounds the entry count, not retained
    // bytes -- 10000 distinct 100k-char keys retained ~1 GB in
    // one window. Real keys are hashes/sources/op names (<=64);
    // refuse anything longer instead of retaining it.
    if (typeof key !== "string" || key.length > 256 ||
        !Number.isSafeInteger(limit) || limit < 1) return false;
    let t;
    try { t = now(); } catch { return false; }
    // A broken clock fails closed: NaN resetAt never expires
    // and never prunes, pinning buckets forever.
    if (!Number.isFinite(t)) return false;
    let b = buckets.get(key);
    if (!b) {
      if (buckets.size >= maxKeys) {
        // B9-B AE3: a lastPrune stamped while the clock was
        // stepped forward made t-lastPrune negative for years,
        // so pruning never ran again after correction.
        if (t - lastPrune >= 1000 || lastPrune > t) {
          lastPrune = t;
          for (const [k, v] of buckets)
            if (t >= v.resetAt || v.resetAt - t > windowMs)
              buckets.delete(k);
        }
        if (buckets.size >= maxKeys) return false;
      }
      b = { count: 0, resetAt: t + windowMs };
      buckets.set(key, b);
    }
    // B9-B AE3: a bucket minted while the clock was stepped
    // forward kept a resetAt years out after correction, so
    // its count never reset and the key stayed rate-limited
    // (verified still refused an hour after correction). A
    // reset further out than the whole window is a broken
    // clock: start a fresh window.
    if (t >= b.resetAt || b.resetAt - t > windowMs) {
      b.count = 0; b.resetAt = t + windowMs;
    }
    return ++b.count <= limit;
  };
  return { allowed, size: () => buckets.size };
}
// B96-A: bind classification lives in source-attribution.mjs
// (bindAddressClass), shared with config.mjs ADDA_BIND_HOST
// validation; loopback is the default, an exact private
// bridge literal needs the explicit ack option below.
const fail = (res, status, code) => send(res, status, {version: 1, error: {code}});
function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    // B97-B defence in depth (the Caddy edge sets these too):
    // a JSON API response must never be framed or leak a
    // referrer if a client/browser reaches it directly.
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "connection": "close",
  });
  res.end(text);
}
async function readJson(req) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? ""))
    return {error: "unsupported_media_type", status: 415};
  if (Number(req.headers["content-length"]) > MAX_BODY)
    return {error: "too_large", status: 413};
  const chunks = [];
  let size = 0;
  // Do not destroy the socket before sending the bounded rejection.
  for await (const chunk of req.iterator({destroyOnReturn: false})) {
    size += chunk.length;
    if (size > MAX_BODY) return {error: "too_large", status: 413};
    chunks.push(chunk);
  }
  try {
    return {value: JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(Buffer.concat(chunks)))};
  } catch {
    return {error: "invalid_request", status: 400};
  }
}
function bearer(req) {
  return /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? "")?.[1];
}
export function createNetworkServer(session, options = {}) {
  // B51-C: options were destructured (a throwing getter crashed
  // construction raw) and ceremony/flags/session methods were
  // re-read per request, so swapping ceremony.begin or
  // flags.enabled after wiring retargeted the auth routes /
  // opened a flag-off route, and the enabled typeof-check and
  // call could see different functions. Snapshot every option
  // and wiring method exactly once (intrinsic bind); unreadable
  // wiring fails closed (no ceremony, flags unavailable rather
  // than the rpc lab default, trust nobody), never raw.
  const flagsUnavailable = Object.freeze({
    enabled: () => false, opEnabled: () => false });
  const opt = (field, fallback) => {
    try {
      if (!options || typeof options !== "object" ||
          Array.isArray(options)) return fallback;
      const value = options[field];
      return value === undefined ? fallback : value;
    } catch { return fallback; }
  };
  const rawHost = opt("host", "127.0.0.1");
  // Canonical form is what listen() and the Host-authority
  // check below both use (mapped/expanded spellings collapse).
  const host = typeof rawHost === "string" &&
      rawHost === rawHost.trim() && !rawHost.includes("%")
    ? normalizeIp(rawHost) ?? rawHost : rawHost;
  const privateBindAck = opt("privateBindAck", false);
  const port = opt("port", 0);
  const readiness = opt("readiness", null);
  const maxInflight = opt("maxInflight", 256);
  // Explicit non-object options must not fall through to the
  // rpc() lab-flag default; omitted options keep it (tests).
  let flags;
  if (!options || typeof options !== "object" ||
      Array.isArray(options))
    flags = options === undefined ? undefined : flagsUnavailable;
  else {
    // A throwing flags getter is unavailable, never the lab
    // default opt() would fall back to.
    try { flags = options.flags; } catch { flags = flagsUnavailable; }
  }
  const ceremony = opt("ceremony", null);
  // B93-A: optional instrumentation, snapshot once + pinned.
  // Unusable/throwing metrics pin to null or fail-open per call;
  // no metrics route is exposed (snapshot is programmatic only,
  // see app.metrics below) so this cannot leak to clients.
  const metricsOpt = opt("metrics", null);
  const m = pinMetrics(metricsOpt);
  const trustedProxies = opt("trustedProxies", undefined);
  const logger = opt("logger", null);
  const pinMethod = (obj, name) => {
    try {
      // B63-C: array ceremony/flags/session pinned methods.
      if (!obj || typeof obj !== "object" ||
          Array.isArray(obj)) return null;
      const fn = obj[name];
      return typeof fn === "function"
        ? Function.prototype.bind.call(fn, obj) : null;
    } catch { return null; }
  };
  const ceremonyMethods = Object.freeze(Object.fromEntries(
    ["begin", "finish", "requestDeviceApproval", "reviewDevice",
     "decideDevice", "claimDevice", "recover"]
      .map((name) => [name, pinMethod(ceremony, name)])));
  const flagsEnabled = flags === undefined
    ? null : pinMethod(flags, "enabled");
  const sessionRotate = pinMethod(session, "rotate");
  // Codex HTTP lifecycle: configurable admission cap (default is
  // union's hardcoded 256); invalid values fail at construction.
  if (!Number.isSafeInteger(maxInflight) || maxInflight < 1 || maxInflight > 256)
    throw new TypeError("Invalid HTTP admission limit");
  // P01 trusted-proxy wiring: default (undefined/empty) trusts
  // nobody, so ceremony source is the socket peer exactly as
  // before wiring and every forwarded header is ignored. A
  // configured set (config.mjs ADDA_TRUSTED_PROXIES, passed by
  // server.mjs) honours XFF only from those peers. Invalid
  // config throws here, at construction, fail-closed.
  const trusted = parseTrustedProxies(trustedProxies ?? []);
  // Optional error logger (server.mjs passes console.error).
  // Default null = no logging, exactly as before wiring. Lines
  // go through safeLogLine redaction; a throwing logger must
  // never break the response path.
  const logError = (event, fields) => {
    if (typeof logger !== "function") return;
    try { logger(safeLogLine("error", event, fields)); } catch { /* ignore */ }
  };
  // B96-A defence in depth: config.mjs already validated
  // ADDA_BIND_HOST, but a direct caller must not widen the
  // listener by passing a host alone. Loopback literals bind
  // as before; an exact private literal binds only with
  // privateBindAck === true (server.mjs passes the validated
  // config.bindPrivate) AND a non-empty trusted-proxy set of
  // loopback/private edge addresses. Wildcard, public,
  // link-local, hostname and non-canonical forms are refused
  // unconditionally, ack or not.
  const bindClass = bindAddressClass(host);
  if (bindClass !== "loopback" &&
      !(bindClass === "private" && privateBindAck === true &&
        trusted.size > 0 &&
        [...trusted].every((ip) => bindAddressClass(ip))))
    throw new Error("Refusing non-loopback bind in synthetic network lab");
  // REV-15 adversarial: a string port is a unix-socket path to
  // Node listen(), silently replacing the loopback TCP bind
  // above with an IPC socket (verified); null meant ephemeral.
  // Only an integer TCP port (0 = ephemeral, tests) may bind.
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("Refusing non-integer/out-of-range port in synthetic network lab");
  // REV-11 adversarial: the deployed entrypoint (server.mjs)
  // passes its validated-config flags explicitly. Omitting flags
  // keeps the rpc() lab-test default (env-derived, lab when
  // ADDA_MODE is unset) for embedded tests only; a deployed
  // caller must never rely on that re-derivation.
  const dispatch = rpc(session, flags, metricsOpt);
  // INT-next4 SEC-02 ceremony wiring (synthetic, flag-off):
  // enrollment begin/finish + device-approval routes exist ONLY
  // when the entrypoint passes a ceremony object AND the
  // oidc_ceremony flag is enabled (default off everywhere;
  // staging synthetic-ack only; production/unknown forced off in
  // flags.mjs, explicit ":on" startup-refused in config.mjs).
  // Flag-off / no ceremony => 404 not_found, indistinguishable
  // from an unknown path, exactly as before this wiring. The
  // fixture enrollment lab (enrollment-lab.mjs) is never wired
  // here: no sample identities, no fixture provider. Field
  // shapes mirror enrollment-lab.mjs minus the lab-only sample.
  // INT-next5 adversarial: malformed wiring (ceremony missing the
  // op's method, flags without a callable enabled(), an enabled()
  // that throws) previously 500'd on ceremony paths while unknown
  // paths 404'd -- an existence oracle for a broken deploy, and
  // the opposite of the flag-off indistinguishability above.
  // Any wiring defect is now simply "route does not exist".
  const ceremonyEnabled = (op) => {
    try {
      return typeof ceremonyMethods[op.method] === "function" &&
        flagsEnabled !== null &&
        flagsEnabled("oidc_ceremony") === true;
    } catch { return false; }
  };
  const tok = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);
  const spkiShape = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{122}$/.test(v);
  const sigShape = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,96}$/.test(v);
  const callbackShape = (v) => typeof v === "string" && v.length <= 8192;
  const exactFields = (obj, fields) =>
    obj && typeof obj === "object" && !Array.isArray(obj) &&
    Object.keys(obj).length === Object.keys(fields).length &&
    Object.entries(fields).every(([k, valid]) =>
      Object.hasOwn(obj, k) && valid(obj[k]));
  // INT-next5 adversarial: throttle buckets are per op class
  // (begin / exchange / auth / claim, see the dispatch below) so
  // unauthenticated junk in one class cannot 429 the others.
  // B37-B canonical /v1/auth/* names (start = PKCE ceremony
  // begin, callback = App Link callback + device-proof
  // signature, approval/* = device approval, recovery =
  // OIDC re-proof routing to session or approval). The
  // /v1/enrollment/* names remain as aliases for existing
  // clients; both spellings share fields, buckets and gates.
  const ceremonyOpDefs = [
    [["/v1/auth/start", "/v1/enrollment/begin"],
      {method: "begin", bucket: "begin",
       fields: {spki: spkiShape},
       fn: (access, d, source) => ceremonyMethods.begin(d.spki, undefined, source)}],
    [["/v1/auth/callback", "/v1/enrollment/finish"],
      {method: "finish", bucket: "exchange",
       fields: {handle: tok, callback: callbackShape, signature: sigShape},
       fn: (access, d) => ceremonyMethods.finish(d.handle, d.callback, d.signature)}],
    [["/v1/auth/approval/request", "/v1/enrollment/request-approval"],
      {method: "requestDeviceApproval", bucket: "exchange",
       fields: {handle: tok, callback: callbackShape, signature: sigShape},
       fn: (access, d) => ceremonyMethods.requestDeviceApproval(d.handle, d.callback, d.signature)}],
    [["/v1/auth/approval/review", "/v1/enrollment/review"],
      {method: "reviewDevice", bucket: "auth",
       protected: true, fields: {id: tok, spki: spkiShape},
       fn: (access, d) => ceremonyMethods.reviewDevice(access, d.id, d.spki)}],
    [["/v1/auth/approval/decide", "/v1/enrollment/decide"],
      {method: "decideDevice", bucket: "auth",
       protected: true,
       fields: {id: tok, handle: tok, approve: (v) => typeof v === "boolean", signature: sigShape},
       fn: (access, d) => ceremonyMethods.decideDevice(access, d.id, d.handle, d.approve, d.signature)}],
    [["/v1/auth/approval/claim", "/v1/enrollment/claim"],
      {method: "claimDevice", bucket: "claim",
       fields: {id: tok, signature: sigShape},
       fn: (access, d) => ceremonyMethods.claimDevice(d.id, d.signature)}],
    [["/v1/auth/recovery"],
      {method: "recover", bucket: "exchange",
       fields: {handle: tok, callback: callbackShape, signature: sigShape},
       fn: (access, d) => ceremonyMethods.recover(d.handle, d.callback, d.signature)}],
  ];
  const ceremonyOps = new Map(ceremonyOpDefs.flatMap(
    ([paths, op]) => paths.map((path) => [path, op])));
  // Refresh-endpoint throttle (REV-02, hardened REV-03 review A1):
  // keyed primarily by a hash of the presented refresh token
  // (30/min per token), because behind the TLS reverse proxy every
  // client shares the proxy's loopback address. The old 600/min
  // per-address aggregate counted unauthenticated garbage, so
  // 10 req/s of junk refreshes exhausted it and 429'd every real
  // refresh pilot-wide. Now the aggregate is a high global ceiling
  // (6000/min, ~100/s) that only bounds CPU/DB load; garbage below
  // that cannot consume a legitimate token's capacity. Per-client
  // limiting belongs at the trusted edge (real client IP); XFF is
  // never trusted here. Token material is never stored, only SHA-256.
  const bucketAllowed = createBucketLimiter().allowed;
  // Codex refresh-limiter preserved (same 30/token + 6000 global
  // ceilings): global ceiling checked before hashing/allocating a
  // token bucket, monotonic clock, dedicated 12000-key cap that
  // never evicts an unexpired bucket. Ceremony classes keep the
  // union bucket limiter above.
  const refreshLimiter = createRefreshLimiter();
  const refreshAllowed = (addr, token) => refreshLimiter.allow(token);
  let inflight = 0, closingGate = false;
  let drainResolve = null;
  const drained = () => inflight === 0
    ? Promise.resolve()
    : new Promise(resolve => { drainResolve = resolve; });
  // B29-B AY6: track accepted sockets and how many handlers
  // each is running, so close() can drop sockets with no
  // handler (idle / partial-header slow drip) instead of
  // waiting out headersTimeout, while in-flight work drains.
  const sockets = new Map(); // socket -> active handler count
  let closing = null;
  let readyCache = { at: -Infinity, ready: false };
  let readyInflight = null;
  // AUTONOMOUS-NEXT2-A adversarial: a throwing/null readiness
  // probe 500'd and was never cached, so every unauthenticated
  // /readyz hit the database (the 5 s cache comment was false
  // exactly when the DB was down); concurrent probes also
  // thundering-herded past the cache check. Single-flight the
  // refresh, cache failure as not-ready for the same 5 s, and
  // answer 503 -- readiness failure is not an internal error.
  const refreshReady = () => {
    // B18-B AN1: a cache stamped while the clock was stepped
    // forward made Date.now()-at hugely negative (<= 5000) for
    // years after correction, pinning stale ready/not-ready
    // with no re-probe (verified ready:true served after the
    // DB dropped). A stamp in the future is a broken clock:
    // re-probe, like the AE3 bucket resets.
    const now = Date.now();
    if (Number.isFinite(now) && now >= readyCache.at &&
        now - readyCache.at <= 5000)
      return Promise.resolve(readyCache.ready);
    if (!readyInflight) {
      readyInflight = (async () => {
        let ready = false;
        try {
          const r = readiness ? await readiness() : null;
          ready = r?.ready === true;
        } catch { ready = false; }
        readyCache = { at: Date.now(), ready };
        readyInflight = null;
        return ready;
      })();
    }
    return readyInflight;
  };
  const server = createServer(async (req, res) => {
    // A9: bound concurrent work so slow-drip/flood cannot queue
    // unboundedly behind the DB pool; excess gets a fast 503.
    if (closingGate || inflight >= maxInflight) {
      // B93-A: rejected-before-admission counted by fixed
      // reason only (no route parsing on the shed path).
      if (m) m.inc("http_requests_rejected_total",
        { reason: closingGate ? "closing" : "admission" });
      return fail(res, 503, "rate_limited");
    }
    inflight++;
    if (m) m.gauge("http_inflight_requests", null, inflight);
    const startedAt = m ? performance.now() : 0;
    // B93-A route class: fixed enum, never the raw path. A
    // flag-off ceremony path stays "unknown", preserving the
    // route-does-not-exist indistinguishability in metrics too.
    let routeClass = "unknown";
    sockets.set(req.socket, (sockets.get(req.socket) ?? 0) + 1);
    // Codex lifecycle: hold the admission slot (and socket handler
    // count) until the handler settles, not until res.close -- an
    // aborted client must not free capacity while RPC/DB work is
    // still running, and close() must drain that work before the
    // owner tears down the database pool.
    let released = false;
    const release = () => {
      if (released) return; released = true;
      inflight--;
      if (m) m.gauge("http_inflight_requests", null, inflight);
      if (sockets.has(req.socket))
        sockets.set(req.socket, sockets.get(req.socket) - 1);
      if (inflight === 0 && drainResolve) {
        const resolve = drainResolve; drainResolve = null; resolve();
      }
    };
    res.on("close", () => { if (res.writableEnded) release(); });
    try {
      const address = server.address();
      const expectedHost =
        `${host.includes(":") ? `[${host}]` : host}:${address.port}`;
      // Native test clients only. Reject DNS rebinding and browser-origin calls.
      if (req.headers.host !== expectedHost || req.headers.origin !== undefined)
        return fail(res, 403, "unavailable");
      if (req.method === "GET" && req.url === "/healthz") {
        routeClass = "healthz";
        return send(res, 200, {version: 1, ok: true});
      }
      if (req.method === "GET" && req.url === "/readyz") {
        routeClass = "readyz";
        // Cached 5s (success and failure, single-flight):
        // unauthenticated readiness must not hit DB per hit.
        const ready = await refreshReady();
        return send(res, ready ? 200 : 503,
          {version: 1, ready});
      }
      const ceremonyOp = ceremonyOps.get(req.url);
      if (ceremonyOp) {
        // Flag-off (or no ceremony wired): route does not exist.
        if (!ceremonyEnabled(ceremonyOp)) return fail(res, 404, "not_found");
        routeClass = "ceremony";
        if (req.method !== "POST") return fail(res, 405, "method_not_allowed");
        const access = bearer(req);
        if (ceremonyOp.protected && !access) return fail(res, 401, "sign_in");
        if (!ceremonyOp.protected && req.headers.authorization !== undefined)
          return fail(res, 400, "invalid_request");
        const {value, error, status} = await readJson(req);
        if (error) return fail(res, status, error);
        if (!exactFields(value, {version: (v) => v === 1, data: () => true}) ||
            !exactFields(value.data, ceremonyOp.fields))
          return fail(res, 400, "invalid_request");
        // Re-check after body upload: a flag object is immutable
        // in practice, but a swapped/mutated one must not widen
        // a request already in flight.
        if (!ceremonyEnabled(ceremonyOp)) return fail(res, 404, "not_found");
        // Ceremony throttle: finish() costs a discovery GET +
        // token exchange at the IdP, so bound per-source and
        // global rates (shared bucket map, hashed keys only for
        // refresh; source is the attributed address above --
        // socket peer by default, XFF only via a configured
        // trusted proxy). INT-next5 adversarial:
        // this previously ran before auth/body validation in one
        // shared bucket, so 60 malformed junk POSTs (bad
        // content-type, rotating XFF) exhausted it and 429'd
        // every legitimate ceremony -- including the
        // authenticated review/decide and the claim -- for a
        // minute behind the shared proxy source (the exact
        // failure the refresh throttle above was hardened
        // against). Only well-formed attempts count now, in
        // per-class buckets (begin/exchange/auth/claim), so
        // junk cannot cross classes. Residual: well-formed
        // junk can still 429 its own class behind a shared
        // proxy source; per-client limiting belongs at the
        // trusted edge, as with refresh. A 429 here never
        // burns a handle/id, so the legitimate retry works.
        // P01: attributed source (socket peer unless a configured
        // trusted proxy asserted XFF; spoofed/untrusted XFF is
        // ignored). Same value keys the throttle bucket and is
        // passed to ceremony.begin for per-source pending caps.
        const source = attributeSource(
          { remoteAddress: req.socket.remoteAddress, headers: req.headers },
          trusted).source;
        if (!bucketAllowed(`ceremony-${ceremonyOp.bucket}-src:` + source, 60) ||
            !bucketAllowed(`ceremony-${ceremonyOp.bucket}-global`, 600))
          return fail(res, 429, "rate_limited");
        const result = await ceremonyOp.fn(access, value.data, source);
        return send(res, 200, {version: 1, result});
      }
      if (req.url !== "/v1/rpc" && req.url !== "/v1/session/refresh")
        return fail(res, 404, "not_found");
      routeClass = req.url === "/v1/rpc" ? "rpc" : "refresh";
      if (req.method !== "POST") return fail(res, 405, "method_not_allowed");
      const access = bearer(req);
      if (req.url === "/v1/rpc" && !access) return fail(res, 401, "sign_in");
      const {value, error, status} = await readJson(req);
      if (error) return fail(res, status, error);
      if (req.url === "/v1/session/refresh") {
        if (!value || typeof value !== "object" || Array.isArray(value) ||
            Object.keys(value).length !== 1 || typeof value.refresh !== "string")
          return fail(res, 400, "invalid_request");
        // B79-C BC79-1: shape-validate before throttling, as
        // ceremony routes already do (only well-formed
        // attempts count). A shape-invalid token can never
        // rotate (sessions.valid is the same 43-char shape),
        // so it must not consume a per-token bucket, the
        // global refresh ceiling, or a hash of up to 64 KiB:
        // 6000 junk/min previously 429'd every legitimate
        // refresh. Generic sign_in, indistinguishable from an
        // unknown/used/expired token (no shape oracle beyond
        // the public token format).
        if (!tok(value.refresh))
          return fail(res, 401, "sign_in");
        if (!refreshAllowed(req.socket.remoteAddress ?? "unknown", value.refresh))
          return fail(res, 429, "rate_limited");
        // B51-C: pinned at wiring; shapeless session fails
        // sign_in, never a raw TypeError 500.
        if (!sessionRotate) throw new NetworkFailure("sign_in");
        const pair = await sessionRotate(value.refresh);
        return send(res, 200, {version: 1, result: pair});
      }
      const result = await dispatch(access, value);
      send(res, result.status, result.body);
    } catch (error) {
      if (res.destroyed || res.headersSent) return res.destroy();
      if (error instanceof NetworkFailure && error.code === "sign_in")
        return fail(res, 401, "sign_in");
      // B37-B fail-closed auth: provider absent/misconfigured/
      // unreachable (auth-ceremony.mjs) or a discovery failure
      // mid-ceremony is 503 auth_unavailable -- never a 500,
      // never a session, and no provider detail in the body.
      if (["auth_unavailable", "discovery_unavailable",
           "missing_config", "pkce_s256_not_advertised"]
          .includes(error?.code)) {
        logError("auth_unavailable", { error });
        return fail(res, 503, "auth_unavailable");
      }
      // Redacted structured line only (name/safe error_code/
      // scrubbed message; no tokens, callback URLs or bodies).
      logError("http_internal_error", { error });
      return fail(res, 500, "internal_error");
    } finally {
      // B93-A: per-route-class latency + count. Outcome is the
      // status class only; an unfinished/destroyed response is
      // "aborted", never the default 200. Fail-open via pin.
      if (m) {
        const outcome = res.writableEnded
          ? "s" + String(res.statusCode)[0] + "xx" : "aborted";
        m.inc("http_requests_total",
          { route: routeClass, outcome });
        m.observe("http_request_ms",
          { route: routeClass, outcome },
          performance.now() - startedAt);
      }
      release();
    }
  });
  server.on("connection", (socket) => {
    if (!sockets.has(socket)) sockets.set(socket, 0);
    socket.on("close", () => sockets.delete(socket));
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  // B28-B AX3: the inflight>=256 cap bounds handler work, but
  // accepted sockets were unbounded (Node default), so a flood
  // of slow header/body drips behind the proxy each retained a
  // socket+buffers for the full timeout with no socket bound.
  // Cap sockets at 2x the handler cap; excess connections are
  // refused by Node instead of queueing in-process.
  server.maxConnections = 512;
  return {
    server,
    // B93-A: programmatic snapshot only (null when no usable
    // metrics wired). Deliberately NOT an HTTP route.
    metrics: () => (m ? m.snapshot() : null),
    listen: () => new Promise((resolve, reject) => {
      const failed = error => reject(error);
      server.once("error", failed);
      server.listen(port, host, () => {
        server.removeListener("error", failed);
        resolve(server.address());
      });
    }),
    // B29-B AY6: bare server.close() waited for every socket,
    // so one partial-header drip held shutdown (and server.mjs
    // SIGTERM database close/exit) until the 10 s
    // headersTimeout. Stop accepting, destroy sockets running
    // no handler, and let in-flight handlers drain (their
    // responses carry connection: close). Idempotent: a
    // second signal reuses the same closing promise.
    close: () => {
      if (!closing) {
        closingGate = true;
        const socketDrain = new Promise((resolve, reject) => {
          server.close((error) => error ? reject(error) : resolve());
          for (const [socket, active] of sockets)
            if (active <= 0) socket.destroy();
        });
        // Drain sockets AND disconnected async handlers (codex);
        // entrypoint supplies the hard shutdown deadline.
        closing = Promise.allSettled([socketDrain, drained()]).then(results => {
          const failure = results.find(r => r.status === "rejected");
          if (failure) throw failure.reason;
        });
      }
      return closing;
    },
  };
}
