// Synthetic authenticated HTTP adapter. Never expose this listener publicly;
// managed identity, verified devices, HTTPS and CP02 are separate gates.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { rpc } from "./rpc.mjs";
import { NetworkFailure } from "./delivery.mjs";

const MAX_BODY = 64 * 1024;
const LOOPBACK = new Set(["127.0.0.1", "::1"]);
const fail = (res, status, code) => send(res, status, {version: 1, error: {code}});
function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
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
export function createNetworkServer(session, {host = "127.0.0.1", port = 0, readiness = null} = {}) {
  if (!LOOPBACK.has(host)) throw new Error("Refusing non-loopback bind in synthetic network lab");
  const dispatch = rpc(session);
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
  const refreshBuckets = new Map();
  const bucketAllowed = (key, limit) => {
    const now = Date.now();
    if (refreshBuckets.size > 10000)
      for (const [k, v] of refreshBuckets)
        if (now >= v.resetAt) refreshBuckets.delete(k);
    const b = refreshBuckets.get(key) ?? { count: 0, resetAt: now + 60000 };
    if (now >= b.resetAt) { b.count = 0; b.resetAt = now + 60000; }
    refreshBuckets.set(key, b);
    return ++b.count <= limit;
  };
  const refreshAllowed = (addr, token) =>
    bucketAllowed("tok:" + createHash("sha256").update(token).digest("base64url"), 30) &&
    bucketAllowed("global", 6000);
  let inflight = 0;
  let readyCache = { at: 0, ready: false };
  const server = createServer(async (req, res) => {
    // A9: bound concurrent work so slow-drip/flood cannot queue
    // unboundedly behind the DB pool; excess gets a fast 503.
    if (inflight >= 256) return fail(res, 503, "rate_limited");
    inflight++;
    res.on("close", () => { inflight--; });
    try {
      const address = server.address();
      const expectedHost = `${host === "::1" ? "[::1]" : host}:${address.port}`;
      // Native test clients only. Reject DNS rebinding and browser-origin calls.
      if (req.headers.host !== expectedHost || req.headers.origin !== undefined)
        return fail(res, 403, "unavailable");
      if (req.method === "GET" && req.url === "/healthz")
        return send(res, 200, {version: 1, ok: true});
      if (req.method === "GET" && req.url === "/readyz") {
        // Cached 5s: unauthenticated readiness must not hit DB per hit.
        if (Date.now() - readyCache.at > 5000) {
          const r = readiness ? await readiness() : {ready: false};
          readyCache = { at: Date.now(), ready: Boolean(r.ready) };
        }
        return send(res, readyCache.ready ? 200 : 503,
          {version: 1, ready: readyCache.ready});
      }
      if (req.url !== "/v1/rpc" && req.url !== "/v1/session/refresh")
        return fail(res, 404, "not_found");
      if (req.method !== "POST") return fail(res, 405, "method_not_allowed");
      const access = bearer(req);
      if (req.url === "/v1/rpc" && !access) return fail(res, 401, "sign_in");
      const {value, error, status} = await readJson(req);
      if (error) return fail(res, status, error);
      if (req.url === "/v1/session/refresh") {
        if (!value || typeof value !== "object" || Array.isArray(value) ||
            Object.keys(value).length !== 1 || typeof value.refresh !== "string")
          return fail(res, 400, "invalid_request");
        if (!refreshAllowed(req.socket.remoteAddress ?? "unknown", value.refresh))
          return fail(res, 429, "rate_limited");
        const pair = await session.rotate(value.refresh);
        return send(res, 200, {version: 1, result: pair});
      }
      const result = await dispatch(access, value);
      send(res, result.status, result.body);
    } catch (error) {
      if (res.destroyed || res.headersSent) return res.destroy();
      if (error instanceof NetworkFailure && error.code === "sign_in")
        return fail(res, 401, "sign_in");
      return fail(res, 500, "internal_error");
    }
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  return {
    server,
    listen: () => new Promise((resolve, reject) => {
      const failed = error => reject(error);
      server.once("error", failed);
      server.listen(port, host, () => {
        server.removeListener("error", failed);
        resolve(server.address());
      });
    }),
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}
