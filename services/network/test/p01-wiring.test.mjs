// P01 wiring (prod-next2-a): trusted-proxy attribution, discovery
// guard and log redaction wired into http/config/provider.
// Synthetic only: loopback mock IdP, fake ceremony, flags default
// off; no real tenant, device or deployment claim.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { createNetworkServer } from "../http.mjs";
import { loadConfig, logLine } from "../config.mjs";
import { featureFlags } from "../flags.mjs";
import { scanForSecrets } from "../log-redaction.mjs";
import { provider } from "../../identity/provider.mjs";

const SPKI = "A".repeat(122);
async function ceremonyServer(t, options = {}) {
  const sources = [];
  const ceremony = {
    begin: async (spki, sample, source) => {
      sources.push(source);
      if (options.beginThrows) throw options.beginThrows;
      return { url: "https://id.adda-sec02-synthetic.com/authorize" };
    },
  };
  const http = createNetworkServer({}, {
    ceremony,
    flags: featureFlags("oidc_ceremony:on", "lab", false),
    ...options.server,
  });
  const address = await http.listen();
  t.after(() => http.close());
  const begin = (headers = {}) => fetch(
    `http://127.0.0.1:${address.port}/v1/enrollment/begin`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ version: 1, data: { spki: SPKI } }),
    });
  return { sources, begin };
}

test("unconfigured: spoofed XFF/X-Real-IP ignored, source is socket peer", async (t) => {
  const { sources, begin } = await ceremonyServer(t);
  const res = await begin({
    "x-forwarded-for": "203.0.113.7", "x-real-ip": "198.51.100.9",
  });
  assert.equal(res.status, 200);
  assert.deepEqual(sources, ["127.0.0.1"]); // pre-wiring behaviour
});

test("flag-off default: ceremony route does not exist, wiring inert", async (t) => {
  const http = createNetworkServer({}, {
    ceremony: { begin: async () => ({}) },
    flags: featureFlags("", "lab", false),
    trustedProxies: ["127.0.0.1"],
    logger: () => { throw new Error("must not log"); },
  });
  const address = await http.listen();
  t.after(() => http.close());
  const res = await fetch(
    `http://127.0.0.1:${address.port}/v1/enrollment/begin`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: 1, data: { spki: SPKI } }),
    });
  assert.equal(res.status, 404);
});

test("trusted proxy: chain walk skips trusted hops, spoof prefix ignored", async (t) => {
  const { sources, begin } = await ceremonyServer(t,
    { server: { trustedProxies: ["127.0.0.1"] } });
  // Client-asserted prefix 198.51.100.9, edge-observed 203.0.113.7,
  // then a trusted hop: rightmost untrusted wins.
  await begin({ "x-forwarded-for": "198.51.100.9, 203.0.113.7, 127.0.0.1" });
  // Malformed chain poisons the header: fall back to socket peer.
  await begin({ "x-forwarded-for": "203.0.113.7, not-an-ip" });
  // Alternate headers never honoured even from a trusted peer.
  await begin({ "x-real-ip": "203.0.113.7" });
  assert.deepEqual(sources, ["203.0.113.7", "127.0.0.1", "127.0.0.1"]);
});

test("throttle bucket keys on attributed source, not shared proxy", async (t) => {
  const { begin } = await ceremonyServer(t,
    { server: { trustedProxies: "127.0.0.1" } });
  let last;
  for (let i = 0; i < 61; i++)
    last = await begin({ "x-forwarded-for": "203.0.113.7" });
  assert.equal(last.status, 429); // 60/min per source
  const other = await begin({ "x-forwarded-for": "203.0.113.8" });
  assert.equal(other.status, 200); // different client, fresh bucket
});

test("config: ADDA_TRUSTED_PROXIES empty=trust nobody, invalid fails startup", () => {
  assert.deepEqual([...loadConfig({}).trustedProxies], []);
  assert.deepEqual(
    [...loadConfig({ ADDA_TRUSTED_PROXIES: "127.0.0.1, ::1" }).trustedProxies],
    ["127.0.0.1", "::1"]);
  for (const bad of ["10.0.0.0/8", "proxy.example.com", "999.1.1.1", "127.0.0.1:8080"])
    assert.throws(() => loadConfig({ ADDA_TRUSTED_PROXIES: bad }),
      (e) => e.code === "invalid_config", bad);
  assert.throws(() => createNetworkServer({}, { trustedProxies: ["nope"] }),
    /trusted_proxies_config_invalid/);
});

test("logLine: redaction defence-in-depth, error_code kept, code dropped", () => {
  const secret = "synthetic-secret-value-1234567890";
  const line = logLine("error", "ceremony_failed", {
    op: "finish", status: 500, error_code: "discovery_unavailable",
    code: secret, token: secret, state: secret, sub: secret,
    callback_url: `https://app.adda-sec02-synthetic.com/cb?code=${secret}`,
  });
  assert.deepEqual(scanForSecrets(line, { secret }), []);
  const parsed = JSON.parse(line);
  assert.equal(parsed.error_code, "discovery_unavailable");
  assert.equal(parsed.op, "finish");
  assert.ok(!("code" in parsed) && !("token" in parsed));
  // level/event pinned to safe shapes.
  const pinned = JSON.parse(logLine(`x${secret}`, `bad event ${secret}`, {}));
  assert.equal(pinned.level, "info");
  assert.equal(pinned.event, "invalid_event");
  assert.deepEqual(scanForSecrets(JSON.stringify(pinned), { secret }), []);
});

test("http 500 logger line is redacted (tokens/callback scanned clean)", async (t) => {
  const secret = "synthetic-auth-code-abcdef1234567890";
  const lines = [];
  const err = new Error(
    `exchange failed code=${secret} ` +
    `https://app.adda-sec02-synthetic.com/cb?code=${secret}&state=${secret}`);
  err.code = "upstream_failed";
  const { begin } = await ceremonyServer(t, {
    beginThrows: err, server: { logger: (line) => lines.push(line) },
  });
  const res = await begin();
  assert.equal(res.status, 500);
  assert.equal(lines.length, 1);
  assert.deepEqual(scanForSecrets(lines[0], { secret }), []);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.event, "http_internal_error");
  assert.equal(parsed.error.error_code, "upstream_failed");
});

// --- discovery guard wiring vs loopback mock IdP ---
const b64u = (buf) => Buffer.from(buf).toString("base64url");
const CLIENT_ID = "adda-mock-client";
const CLIENT_SECRET = "synthetic-client-secret-0123456789";
function mockIdp(t) {
  const { publicKey, privateKey } =
    generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }),
    kid: "mock-1", alg: "RS256", use: "sig" };
  const codes = new Map();
  const state = { mode: "ok", discoveryHits: 0, tokenHits: 0 };
  let issuer;
  const server = createServer((req, res) => {
    const url = new URL(req.url, issuer);
    const json = (code, body) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/.well-known/openid-configuration") {
      state.discoveryHits++;
      if (state.mode === "fail") return json(500, { error: "down" });
      if (state.mode === "hang") return; // never respond
      return json(200, {
        issuer, authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token", jwks_uri: issuer + "/jwks",
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        scopes_supported: ["openid", "email", "profile"],
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
        code_challenge_methods_supported: ["S256"],
      });
    }
    if (url.pathname === "/jwks") return json(200, { keys: [jwk] });
    if (url.pathname === "/token" && req.method === "POST") {
      state.tokenHits++;
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const form = new URLSearchParams(body);
        const grant = codes.get(form.get("code"));
        codes.delete(form.get("code")); // single-use: exchange burns it
        const challenge = grant ? b64u(createHash("sha256")
          .update(form.get("code_verifier") ?? "").digest()) : null;
        if (!grant || challenge !== grant.challenge)
          return json(400, { error: "invalid_grant" });
        const now = Math.floor(Date.now() / 1000);
        const header = b64u(JSON.stringify(
          { alg: "RS256", kid: "mock-1", typ: "JWT" }));
        const payload = b64u(JSON.stringify({
          iss: issuer, sub: "zitadel-user-123", aud: CLIENT_ID,
          exp: now + 600, iat: now, nonce: grant.nonce,
          email_verified: true, given_name: "Friend",
        }));
        const signature = b64u(sign("sha256",
          Buffer.from(`${header}.${payload}`), privateKey));
        return json(200, { access_token: "synthetic",
          token_type: "Bearer", expires_in: 600,
          id_token: `${header}.${payload}.${signature}` });
      });
      return;
    }
    return json(404, { error: "not_found" });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      issuer = `http://127.0.0.1:${server.address().port}`;
      t.after(() => { server.closeAllConnections?.(); server.close(); });
      resolve({
        issuer, state, codes,
        env: { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: CLIENT_ID,
          OIDC_CLIENT_SECRET: CLIENT_SECRET,
          ADDA_OIDC_ALLOW_HTTP_LOOPBACK: "1", ADDA_MODE: "lab" },
        mint(authorizeUrl) {
          const params = new URL(authorizeUrl).searchParams;
          const code = randomUUID();
          codes.set(code, { challenge: params.get("code_challenge"),
            nonce: params.get("nonce") });
          const callback = new URL(params.get("redirect_uri"));
          callback.searchParams.set("code", code);
          callback.searchParams.set("state", params.get("state"));
          return callback;
        },
      });
    });
  });
}
const REDIRECT = "https://app.adda-sec02-synthetic.com/auth/callback";

test("discovery failure/breaker: code not burned, fail-fast, recovery", async (t) => {
  const idp = await mockIdp(t);
  const p = await provider(false, idp.env,
    { discoveryGuard: { failureThreshold: 2, cooldownMs: 60 } });
  const { url, proof } = await p.begin(REDIRECT);
  const callback = idp.mint(url);
  idp.state.mode = "fail";
  await assert.rejects(p.finish(callback, proof),
    (e) => e.code === "discovery_unavailable");
  await assert.rejects(p.finish(callback, proof),
    (e) => e.code === "discovery_unavailable");
  assert.equal(p.discoverySnapshot().state, "open");
  const hitsWhenOpen = idp.state.discoveryHits;
  await assert.rejects(p.finish(callback, proof),
    (e) => e.code === "discovery_unavailable" && e.retryAfterMs > 0);
  assert.equal(idp.state.discoveryHits, hitsWhenOpen); // fail-fast, no GET
  assert.equal(idp.state.tokenHits, 0); // exchange never attempted
  assert.equal(idp.codes.size, 1); // code not burned at the IdP
  idp.state.mode = "ok";
  await new Promise((r) => setTimeout(r, 80)); // cooldown -> half-open
  const identity = await p.finish(callback, proof); // same code works
  assert.equal(identity.subject, "zitadel-user-123");
  assert.equal(idp.state.tokenHits, 1);
  assert.equal(p.discoverySnapshot().state, "closed");
});

test("discovery timeout: hung IdP fails closed, code not burned", async (t) => {
  const idp = await mockIdp(t);
  const p = await provider(false, idp.env,
    { discoveryGuard: { timeoutMs: 100 } });
  const { url, proof } = await p.begin(REDIRECT);
  const callback = idp.mint(url);
  idp.state.mode = "hang";
  const started = Date.now();
  await assert.rejects(p.finish(callback, proof),
    (e) => e.code === "discovery_unavailable");
  assert.ok(Date.now() - started < 2000, "timeout, not IdP hang");
  assert.equal(idp.state.tokenHits, 0);
  assert.equal(idp.codes.size, 1);
});
