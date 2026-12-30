// Synthetic authenticated HTTP adapter. Never expose this listener publicly;
// managed identity, verified devices, HTTPS and CP02 are separate gates.
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { createRefreshLimiter } from "./refresh-limiter.mjs";
import { rpc } from "./rpc.mjs";
import { NetworkFailure } from "./delivery.mjs";

const MAX_BODY = 64 * 1024;
const LOOPBACK = new Set(["127.0.0.1", "::1"]);
const fail = (res, status, code) => send(res, status, {version: 1, error: {code}});
function send(res, status, body) {
  if (res.destroyed) return;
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
export function createNetworkServer(session, {host = "127.0.0.1", port = 0, readiness = null, maxInflight = 256} = {}) {
  if (!LOOPBACK.has(host)) throw new Error("Refusing non-loopback bind in synthetic network lab");
  if (!Number.isSafeInteger(maxInflight) || maxInflight < 1 || maxInflight > 256)
    throw new TypeError("Invalid HTTP admission limit");
  const dispatch = rpc(session);
  // Hash-only refresh admission: preserve per-token isolation and cap
  // the global request budget AND the number of resident token buckets.
  // Excess global traffic must be rejected before allocating a bucket.
  const refreshLimiter = createRefreshLimiter();
  let inflight = 0, closing = false, closePromise = null;
  let drainResolve = null;
  // Single-flight readiness: concurrent cache misses must share one
  // database probe, including a negative result on exceptions.
  let readyValue = false, readyUntil = -1, readyPending = null;
  function ready() {
    if (performance.now() < readyUntil) return Promise.resolve(readyValue);
    if (!readyPending) {
      readyPending = Promise.resolve().then(() => readiness ? readiness() : null)
        .then(r => r?.ready === true, () => false)
        .then(value => {
          readyValue = value;
          readyUntil = performance.now() + 5000;
          return value;
        }).finally(() => { readyPending = null; });
    }
    return readyPending;
  }
  function drained() {
    return inflight === 0 ? Promise.resolve() : new Promise(resolve => { drainResolve = resolve; });
  }
  const server = createServer(async (req, res) => {
    // A9: bound concurrent work so slow-drip/flood cannot queue
    // unboundedly behind the DB pool; excess gets a fast 503.
    if (closing || inflight >= maxInflight) return fail(res, 503, "rate_limited");
    inflight++;
    // The socket can close before async DB/RPC work settles. Hold the
    // slot until the actual handler finishes, not until res.close.
    try {
      const address = server.address();
      const expectedHost = `${host === "::1" ? "[::1]" : host}:${address.port}`;
      // Native test clients only. Reject DNS rebinding and browser-origin calls.
      if (req.headers.host !== expectedHost || req.headers.origin !== undefined)
        return fail(res, 403, "unavailable");
      if (req.method === "GET" && req.url === "/healthz")
        return send(res, 200, {version: 1, ok: true});
      if (req.method === "GET" && req.url === "/readyz") {
        const isReady = await ready();
        return send(res, isReady ? 200 : 503, {version: 1, ready: isReady});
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
        if (!refreshLimiter.allow(value.refresh))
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
    } finally {
      inflight--;
      if (inflight === 0 && drainResolve) {
        drainResolve();
        drainResolve = null;
      }
    }
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  function close() {
    if (!closePromise) {
      closing = true;
      const sockets = new Promise((resolve, reject) =>
        server.close(error => error ? reject(error) : resolve()));
      // Node server.close() drains sockets, not necessarily application
      // promises which outlive a disconnected client. Drain both before
      // the owner may close the database pool. The entrypoint supplies
      // a hard shutdown deadline for a wedged handler.
      closePromise = Promise.allSettled([sockets, drained()]).then(results => {
        const failure = results.find(r => r.status === "rejected");
        if (failure) throw failure.reason;
      });
    }
    return closePromise;
  }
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
    close,
  };
}
