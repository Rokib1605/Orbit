// SEC-02 remaining gaps G3-G7/G9-G11 (int-next3), synthetic
// only. G1/G1b/G1c/G2/G8 landed in int-next2 and are covered
// by the sec02 validator; this file pins the rest on the
// exact overlay tree. No network beyond a 127.0.0.1 mock IdP,
// no real tenant/domain/credential, flags off. Hosts under
// adda-sec02-synthetic.com are config-shape fixtures only and
// are never resolved (loadConfig does no DNS).
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { loadConfig } from "../config.mjs";
import { provider } from "../../identity/provider.mjs";

const SECRET = "synthetic-secret-0123456789abcdef"; // fake
const PROD = {
  ADDA_MODE: "production", ADDA_IDP: "zitadel",
  DATABASE_URL: "postgres://adda:synthetic@" +
    "db.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://id.adda-sec02-synthetic.com",
  OIDC_CLIENT_ID: "synthetic-client-id",
  OIDC_CLIENT_SECRET: SECRET,
  OIDC_REDIRECT_URI:
    "https://app.adda-sec02-synthetic.com/auth/callback",
  ADDA_APP_LINK_HOST: "app.adda-sec02-synthetic.com",
};
const STAGING = { ...PROD, ADDA_MODE: "staging",
  ADDA_ALLOW_LOCAL_DB: "1",
  DATABASE_URL: "postgres://adda:synthetic@127.0.0.1:54329/adda_staging" };
const refused = (env, pattern) =>
  assert.throws(() => loadConfig(env),
    (e) => e.code === "invalid_config" &&
      pattern.test(e.errors.join("; ")),
    JSON.stringify(Object.keys(env)));

test("G3: staging with named IdP requires App Links host", () => {
  refused({ ...STAGING, ADDA_APP_LINK_HOST: "",
    OIDC_REDIRECT_URI:
      "https://elsewhere.adda-sec02-synthetic.com/cb" },
    /ADDA_APP_LINK_HOST is required in staging when ADDA_IDP/);
  refused({ ...STAGING, ADDA_IDP: "logto",
    ADDA_APP_LINK_HOST: "" },
    /ADDA_APP_LINK_HOST is required in staging when ADDA_IDP/);
  // Disposable staging without a named IdP is unchanged.
  assert.equal(loadConfig({ ...STAGING, ADDA_IDP: "",
    ADDA_APP_LINK_HOST: "",
    OIDC_ISSUER: "https://id.example.invalid",
    OIDC_REDIRECT_URI: "https://client.example.invalid/callback" })
    .mode, "staging");
  assert.equal(loadConfig(STAGING).mode, "staging");
});

test("G4: IP-literal App Links / redirect hosts refused", () => {
  for (const host of ["203.0.113.10", "3405803786",
      "0xcb00710a", "203.1"]) {
    refused({ ...PROD, ADDA_APP_LINK_HOST: host,
      OIDC_REDIRECT_URI: `https://${host}/auth/callback` },
      /not an IP literal/);
  }
  // IPv6 literal fails the bare-hostname shape as before.
  refused({ ...PROD, ADDA_APP_LINK_HOST: "[2001:db8::1]",
    OIDC_REDIRECT_URI: "https://[2001:db8::1]/auth/callback" },
    /ADDA_APP_LINK_HOST/);
  // Redirect IP literal with a named IdP, App Links host set
  // to a hostname (mismatch + IP errors both fire).
  refused({ ...STAGING,
    OIDC_REDIRECT_URI: "https://203.0.113.10/auth/callback" },
    /not an IP literal/);
});

test("G5: redirect non-default port refused with App Links/IdP",
  () => {
    refused({ ...PROD, OIDC_REDIRECT_URI:
      "https://app.adda-sec02-synthetic.com:8443/auth/callback" },
      /default https port/);
    refused({ ...STAGING, OIDC_REDIRECT_URI:
      "https://app.adda-sec02-synthetic.com:8443/auth/callback" },
      /default https port/);
    // Explicit :443 is the default port (URL-normalized away).
    assert.equal(loadConfig({ ...PROD, OIDC_REDIRECT_URI:
      "https://app.adda-sec02-synthetic.com:443/auth/callback" })
      .mode, "production");
  });

test("G5b: non-canonical redirect path refused", () => {
  for (const path of ["/auth/../callback", "/auth/./callback",
      "/auth//callback", "/auth/callback/", "/auth%2fcallback",
      "/auth\\callback", "/auth/call back"]) {
    refused({ ...PROD, OIDC_REDIRECT_URI:
      "https://app.adda-sec02-synthetic.com" + path },
      /OIDC_REDIRECT_URI must be canonical/);
  }
  assert.equal(loadConfig(PROD).mode, "production");
});

test("G6: issuer trailing slash / non-canonical path refused",
  () => {
    for (const issuer of [
        "https://id.adda-sec02-synthetic.com/",
        "https://id.adda-sec02-synthetic.com/oidc/",
        "https://id.adda-sec02-synthetic.com//oidc",
        "https://id.adda-sec02-synthetic.com/oauth/../oidc"]) {
      refused({ ...PROD, OIDC_ISSUER: issuer },
        /OIDC_ISSUER must be canonical/);
    }
    // Canonical path without trailing slash (Logto-style) ok.
    assert.equal(loadConfig({ ...PROD, ADDA_IDP: "logto",
      OIDC_ISSUER: "https://id.adda-sec02-synthetic.com/oidc" })
      .idp, "logto");
  });

test("G7: client id whitespace refused deployed", () => {
  for (const id of ["a b", " synthetic-client-id",
      "synthetic-client-id ", "a\tb"]) {
    refused({ ...PROD, OIDC_CLIENT_ID: id },
      /OIDC_CLIENT_ID must not contain whitespace/);
    refused({ ...STAGING, OIDC_CLIENT_ID: id },
      /OIDC_CLIENT_ID must not contain whitespace/);
  }
  assert.equal(loadConfig(PROD).mode, "production");
});

// --- G9/G10/G11 mock IdP (loopback only, fake secret) -------
const b64u = (buf) => Buffer.from(buf).toString("base64url");
const MOCK_ID = "adda-mock-client";
const MOCK_SECRET = "synthetic-mock-secret-0123456789"; // fake
const REDIRECT =
  "https://app.adda-sec02-synthetic.com/auth/callback";

async function mockIdp(t) {
  const k1 = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...k1.publicKey.export({ format: "jwk" }),
    kid: "mock-1", alg: "RS256", use: "sig" };
  const state = { claims: {}, discovery: {} };
  const codes = new Map();
  let issuer;
  const server = createServer((req, res) => {
    const url = new URL(req.url, issuer);
    const json = (code, body) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/.well-known/openid-configuration")
      return json(200, { issuer,
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        jwks_uri: issuer + "/jwks",
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        scopes_supported: ["openid", "email", "profile"],
        token_endpoint_auth_methods_supported:
          ["client_secret_basic", "client_secret_post"],
        code_challenge_methods_supported: ["S256"],
        ...state.discovery });
    if (url.pathname === "/jwks")
      return json(200, { keys: [jwk] });
    if (url.pathname === "/token" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const form = new URLSearchParams(body);
        const grant = codes.get(form.get("code"));
        codes.delete(form.get("code")); // single-use
        if (!grant) return json(400, { error: "invalid_grant" });
        const now = Math.floor(Date.now() / 1000);
        const header = b64u(JSON.stringify(
          { alg: "RS256", kid: "mock-1", typ: "JWT" }));
        const payload = b64u(JSON.stringify({ iss: issuer,
          sub: "zitadel-user-123", aud: MOCK_ID,
          exp: now + 600, iat: now, nonce: grant.nonce,
          email: "friend@adda-sec02-synthetic.com",
          email_verified: true, given_name: "Friend",
          ...state.claims }));
        const signature = b64u(sign("sha256",
          Buffer.from(`${header}.${payload}`), k1.privateKey));
        return json(200, { access_token: "synthetic-access",
          token_type: "Bearer", expires_in: 600,
          id_token: `${header}.${payload}.${signature}` });
      });
      return;
    }
    return json(404, { error: "not_found" });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  issuer = `http://127.0.0.1:${server.address().port}`;
  t.after(() => server.close());
  return { issuer, state,
    env: { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: MOCK_ID,
      OIDC_CLIENT_SECRET: MOCK_SECRET,
      ADDA_OIDC_ALLOW_HTTP_LOOPBACK: "1", ADDA_MODE: "lab" },
    mint(authorizeUrl) {
      const params = new URL(authorizeUrl).searchParams;
      const code = randomUUID();
      codes.set(code, { nonce: params.get("nonce") });
      const callback = new URL(params.get("redirect_uri"));
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", params.get("state"));
      return callback;
    } };
}
const ceremony = async (p, idp) => {
  const { url, proof } = await p.begin(REDIRECT);
  return p.finish(idp.mint(url), proof);
};

test("G9: iat window enforced in finish", async (t) => {
  const idp = await mockIdp(t);
  const p = await provider(false, idp.env);
  assert.equal((await ceremony(p, idp)).subject,
    "zitadel-user-123");
  const now = Math.floor(Date.now() / 1000);
  for (const claims of [
      { iat: now + 3600 },              // 1 h future
      { iat: now - 86400 * 30 },        // 30 d old, exp future
      { iat: now - 601 },               // just past 10 min
      { iat: String(now) },             // string iat
      { iat: undefined }]) {            // missing iat
    idp.state.claims = claims;
    await assert.rejects(ceremony(p, idp),
      JSON.stringify(claims));
  }
  // Inside the window (30 s skew / 5 min old) still binds.
  idp.state.claims = { iat: now + 30 };
  assert.equal((await ceremony(p, idp)).subject,
    "zitadel-user-123");
  idp.state.claims = { iat: now - 300 };
  assert.equal((await ceremony(p, idp)).subject,
    "zitadel-user-123");
});

test("G10: S256 PKCE advertisement checked at discovery",
  async (t) => {
    const idp = await mockIdp(t);
    for (const discovery of [
        { code_challenge_methods_supported: ["plain"] },
        { code_challenge_methods_supported: [] },
        { code_challenge_methods_supported: undefined }]) {
      idp.state.discovery = discovery;
      await assert.rejects(provider(false, idp.env),
        { message: "pkce_s256_not_advertised" },
        JSON.stringify(discovery));
    }
    // Tenant dropping S256 after construction fails the next
    // finish at rediscovery, before the code is exchanged.
    idp.state.discovery = {};
    const p = await provider(false, idp.env);
    assert.equal((await ceremony(p, idp)).subject,
      "zitadel-user-123");
    const { url, proof } = await p.begin(REDIRECT);
    const callback = idp.mint(url);
    idp.state.discovery =
      { code_challenge_methods_supported: ["plain"] };
    await assert.rejects(p.finish(callback, proof),
      { message: "pkce_s256_not_advertised" });
    idp.state.discovery = {};
    assert.equal((await p.finish(callback, proof)).subject,
      "zitadel-user-123", "code not burned by G10 refusal");
  });

test("G11: begin refuses non-https / hijackable redirects",
  async (t) => {
    const idp = await mockIdp(t);
    const p = await provider(false, idp.env);
    for (const bad of [
        "http://evil.adda-sec02-synthetic.com/cb",
        "adda://auth/callback",
        "https://user:pass@app.adda-sec02-synthetic.com/cb",
        "https://app.adda-sec02-synthetic.com/cb?next=/x",
        "https://app.adda-sec02-synthetic.com/cb#frag",
        "https://app.adda-sec02-synthetic.com/auth/../cb",
        "not a url", "", 42]) {
      await assert.rejects(p.begin(bad),
        { message: "invalid_redirect_uri" },
        String(bad));
    }
    assert.ok((await p.begin(REDIRECT)).url
      .startsWith(idp.issuer + "/authorize"));
    // Fixture lab exceptions stay working: https placeholder
    // enrollment redirect + http localhost identity server.
    const fx = await provider(true, { ADDA_MODE: "lab" });
    assert.ok((await fx.begin(
      "https://client.invalid/orbit/callback", "Maya")).url);
    assert.ok((await fx.begin(
      "http://localhost:4184/callback", "Maya")).url);
    await assert.rejects(fx.begin("adda://auth/callback", "Maya"),
      { message: "invalid_redirect_uri" });
  });
