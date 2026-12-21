// Authenticated HTTP transport for the network core (A03/A04).
//
// Guardrails: loopback bind only unless the operator explicitly sets
// ORBIT_NETWORK_ALLOW_REMOTE=1 (staging decision, never a default);
// synthetic/internal use until provider + device proof and the CP02
// encryption gate land. No request bodies, tokens or envelopes are
// logged. The principal is derived from the access token by the
// session layer, never from the request body.
import { createServer } from "node:http";
import { rpc } from "./rpc.mjs";

const MAX_BODY = 64 * 1024;
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(text);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return { error: "too_large" };
    chunks.push(chunk);
  }
  try {
    return { value: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch {
    return { error: "invalid_json" };
  }
}

function bearer(req) {
  const header = req.headers.authorization ?? "";
  const match = /^Bearer ([A-Za-z0-9._~-]{16,512})$/.exec(header);
  return match ? match[1] : null;
}

/// session: result of sessions(database) composed with
/// relationships/delivery (see test harness / README).
export function createNetworkServer(session, { host = "127.0.0.1", port = 0 } = {}) {
  if (!LOOPBACK.has(host) && process.env.ORBIT_NETWORK_ALLOW_REMOTE !== "1") {
    throw new Error(
      "Refusing non-loopback bind without ORBIT_NETWORK_ALLOW_REMOTE=1",
    );
  }
  const dispatch = rpc(session);
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      if (req.method === "GET" && url.pathname === "/healthz") {
        return send(res, 200, { version: 1, ok: true });
      }
      if (req.method !== "POST") {
        return send(res, 405, { version: 1, error: { code: "method_not_allowed" } });
      }
      if (url.pathname === "/v1/session/refresh") {
        const { value, error } = await readJson(req);
        if (error || typeof value?.refresh !== "string") {
          return send(res, 400, { version: 1, error: { code: "invalid_request" } });
        }
        try {
          const pair = await session.rotate(value.refresh);
          return send(res, 200, { version: 1, result: pair });
        } catch {
          return send(res, 401, { version: 1, error: { code: "sign_in" } });
        }
      }
      if (url.pathname !== "/v1/rpc") {
        return send(res, 404, { version: 1, error: { code: "not_found" } });
      }
      const access = bearer(req);
      if (!access) {
        return send(res, 401, { version: 1, error: { code: "sign_in" } });
      }
      const { value, error } = await readJson(req);
      if (error === "too_large") {
        return send(res, 413, { version: 1, error: { code: "too_large" } });
      }
      if (error) {
        return send(res, 400, { version: 1, error: { code: "invalid_request" } });
      }
      const { status, body } = await dispatch(access, value);
      return send(res, status, body);
    } catch {
      return send(res, 500, { version: 1, error: { code: "internal_error" } });
    }
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  return {
    server,
    listen: () =>
      new Promise((resolve) =>
        server.listen(port, host, () => resolve(server.address())),
      ),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
