// INT-next4 SEC-02 ceremony wiring: oidc_ceremony flag gates the
// deployed-entrypoint enrollment routes. Synthetic only: mock IdP
// on loopback (lab seam), embedded PGlite, no real tenant/device.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { createNetworkServer } from "../http.mjs";
import { enrollment } from "../enrollment.mjs";
import { featureFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const CLIENT_ID = "adda-mock-client";
const CLIENT_SECRET = "mock-secret-value-0123456789";

function mockIdp(t) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "mock-1", alg: "RS256", use: "sig" };
  const codes = new Map();
  let issuer;
  const server = createServer((req, res) => {
    const url = new URL(req.url, issuer);
    const json = (code, body) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/.well-known/openid-configuration")
      return json(200, {
        issuer,
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        jwks_uri: issuer + "/jwks",
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        scopes_supported: ["openid", "email", "profile"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
        code_challenge_methods_supported: ["S256"],
      });
    if (url.pathname === "/jwks") return json(200, { keys: [jwk] });
    if (url.pathname === "/token" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const form = new URLSearchParams(body);
        const basic = req.headers.authorization?.startsWith("Basic ")
          ? Buffer.from(req.headers.authorization.slice(6), "base64").toString() : "";
        const secretOk = basic === `${CLIENT_ID}:${CLIENT_SECRET}` ||
          (form.get("client_id") === CLIENT_ID && form.get("client_secret") === CLIENT_SECRET);
        const grant = codes.get(form.get("code"));
        codes.delete(form.get("code"));
        const challenge = grant
          ? b64u(createHash("sha256").update(form.get("code_verifier") ?? "").digest()) : null;
        if (!secretOk || form.get("grant_type") !== "authorization_code" ||
            !grant || challenge !== grant.challenge ||
            form.get("redirect_uri") !== grant.redirectUri)
          return json(400, { error: "invalid_grant" });
        const now = Math.floor(Date.now() / 1000);
        const claims = {
          iss: issuer, sub: "zitadel-user-123", aud: CLIENT_ID,
          exp: now + 600, iat: now, nonce: grant.nonce,
          email: "friend@adda-sec02-synthetic.com", email_verified: true,
          given_name: "Friend",
        };
        const header = b64u(JSON.stringify({ alg: "RS256", kid: "mock-1", typ: "JWT" }));
        const payload = b64u(JSON.stringify(claims));
        const signature = b64u(sign("sha256", Buffer.from(`${header}.${payload}`), privateKey));
        return json(200, {
          access_token: "mock-access", token_type: "Bearer", expires_in: 600,
          id_token: `${header}.${payload}.${signature}`,
        });
      });
      return;
    }
    return json(404, { error: "not_found" });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      issuer = `http://127.0.0.1:${server.address().port}`;
      t.after(() => server.close());
      resolve({
        issuer,
        mint(authorizeUrl) {
          const params = new URL(authorizeUrl).searchParams;
          const code = randomUUID();
          codes.set(code, {
            challenge: params.get("code_challenge"),
            nonce: params.get("nonce"),
            redirectUri: params.get("redirect_uri"),
          });
          const callback = new URL(params.get("redirect_uri"));
          callback.searchParams.set("code", code);
          callback.searchParams.set("state", params.get("state"));
          return callback.href;
        },
      });
    });
  });
}

const deviceKey = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    spki: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    sign: (challenge) =>
      sign("sha256", Buffer.from(challenge), privateKey).toString("base64url"),
  };
};

async function serve(t, options) {
  const db = await testDatabase(t);
  const app = createNetworkServer(sessions(db), options);
  const address = await app.listen();
  t.after(() => app.close());
  const base = `http://127.0.0.1:${address.port}`;
  const post = async (path, data, headers = {}) => {
    const res = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ version: 1, data }),
    });
    return { status: res.status, body: await res.json() };
  };
  return { db, base, post };
}

test("oidc_ceremony flag: default off everywhere, synthetic-only opt-in", () => {
  for (const mode of ["lab", "staging", "production", "Production"])
    assert.equal(featureFlags("", mode, true).enabled("oidc_ceremony"), false, mode);
  assert.equal(featureFlags("oidc_ceremony:on", "lab", false).enabled("oidc_ceremony"), true);
  assert.equal(featureFlags("oidc_ceremony:on", "staging", false).enabled("oidc_ceremony"), false);
  assert.equal(featureFlags("oidc_ceremony:on", "staging", true).enabled("oidc_ceremony"), true);
  assert.equal(featureFlags("oidc_ceremony:on", "production", true).enabled("oidc_ceremony"), false);
  assert.equal(featureFlags("oidc_ceremony:on", "Production", true).enabled("oidc_ceremony"), false);
});

test("config: oidc_ceremony:on startup-refused outside lab/staging+ack", () => {
  const base = {
    DATABASE_URL: "postgres://adda:Xk9mQ2vR8tZp4wLn7sYd3f@db.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full",
    OIDC_ISSUER: "https://id.adda-sec02-synthetic.com",
    OIDC_CLIENT_ID: "adda-client",
    OIDC_CLIENT_SECRET: "secret-value-0123456789",
    OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/auth/callback",
    ADDA_APP_LINK_HOST: "app.adda-sec02-synthetic.com",
    ADDA_IDP: "zitadel",
  };
  assert.throws(() => loadConfig({ ...base, ADDA_MODE: "production",
    ADDA_FLAGS: "oidc_ceremony:on", ADDA_SYNTHETIC_DATA: "1" }), /oidc_ceremony/);
  assert.throws(() => loadConfig({ ...base, ADDA_MODE: "staging",
    ADDA_FLAGS: "oidc_ceremony:on" }), /oidc_ceremony/);
  assert.doesNotThrow(() => loadConfig({ ...base, ADDA_MODE: "staging",
    ADDA_FLAGS: "oidc_ceremony:on", ADDA_SYNTHETIC_DATA: "1" }));
});

test("ceremony routes do not exist flag-off or unwired", async (t) => {
  const key = deviceKey();
  const fake = { begin: async () => ({ url: "x", handle: "h", challenge: "c" }) };
  for (const options of [
    {}, // unwired, lab-default flags
    { ceremony: fake, flags: featureFlags("", "lab", false) },
    { ceremony: fake, flags: featureFlags("oidc_ceremony:on", "production", true) },
    { ceremony: fake, flags: featureFlags("oidc_ceremony:on", "staging", false) },
  ]) {
    const { post } = await serve(t, options);
    const res = await post("/v1/enrollment/begin", { spki: key.spki });
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, "not_found");
  }
});

test("ceremony on (lab): exact fields, auth shape, real begin->finish vs mock IdP", async (t) => {
  const idp = await mockIdp(t);
  const db = await testDatabase(t);
  const ceremony = await enrollment(db, {
    fixture: false,
    env: {
      ADDA_MODE: "lab",
      OIDC_ISSUER: idp.issuer,
      OIDC_CLIENT_ID: CLIENT_ID,
      OIDC_CLIENT_SECRET: CLIENT_SECRET,
      OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/auth/callback",
      ADDA_OIDC_ALLOW_HTTP_LOOPBACK: "1",
      ADDA_FLAGS: "oidc_ceremony:on",
    },
  });
  const app = createNetworkServer(sessions(db), {
    ceremony,
    flags: featureFlags("oidc_ceremony:on", "lab", false),
  });
  const address = await app.listen();
  t.after(() => app.close());
  const base = `http://127.0.0.1:${address.port}`;
  const post = async (path, payload, headers = {}) => {
    const res = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(payload),
    });
    return { status: res.status, body: await res.json() };
  };
  const key = deviceKey();

  // Exact-field + auth-shape refusals before any ceremony work.
  assert.equal((await post("/v1/enrollment/begin",
    { version: 1, data: { spki: key.spki, sample: "Rokib" } })).status, 400);
  assert.equal((await post("/v1/enrollment/begin",
    { version: 1, data: { spki: key.spki } },
    { authorization: "Bearer " + "a".repeat(43) })).status, 400);
  assert.equal((await post("/v1/enrollment/review",
    { version: 1, data: { id: "a".repeat(43), spki: key.spki } })).status, 401);
  assert.equal((await post("/v1/enrollment/begin",
    { version: 2, data: { spki: key.spki } })).status, 400);

  const begin = await post("/v1/enrollment/begin", { version: 1, data: { spki: key.spki } });
  assert.equal(begin.status, 200, JSON.stringify(begin.body));
  const { url, handle, challenge } = begin.body.result;
  assert.ok(new URL(url).searchParams.get("code_challenge"));
  const callback = idp.mint(url);
  const finish = await post("/v1/enrollment/finish", {
    version: 1,
    data: { handle, callback, signature: key.sign(challenge) },
  });
  assert.equal(finish.status, 200, JSON.stringify(finish.body));
  assert.ok(finish.body.result.access);
  assert.ok(finish.body.result.refresh);

  // Replay of the burned handle fails closed as sign_in.
  const replay = await post("/v1/enrollment/finish", {
    version: 1,
    data: { handle, callback, signature: key.sign(challenge) },
  });
  assert.equal(replay.status, 401);
  assert.equal(replay.body.error.code, "sign_in");
});
