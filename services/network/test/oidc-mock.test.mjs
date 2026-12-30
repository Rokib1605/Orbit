// REV-05 gate prep: Zitadel-shaped OIDC ceremony against a local
// mock IdP (discovery + JWKS + authorization-code/PKCE token
// endpoint, RS256 id_token signed with a throwaway key). Proves
// services/identity/provider.mjs verifies signature/iss/aud/exp/
// nonce/state/PKCE and fails closed on tampering — without any
// real tenant, domain or credential. The plain-HTTP loopback seam
// (ADDA_OIDC_ALLOW_HTTP_LOOPBACK) is lab/test-only; loadConfig
// refuses it in staging/production (see rev05.test.mjs) and the
// provider re-checks loopback + non-deployed mode itself.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { provider } from "../../identity/provider.mjs";

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const CLIENT_ID = "adda-mock-client";
const CLIENT_SECRET = "mock-secret-at-least-16-chars";

function mockIdp(t) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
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
          ? Buffer.from(req.headers.authorization.slice(6), "base64").toString()
          : "";
        const secretOk =
          basic === `${CLIENT_ID}:${CLIENT_SECRET}` ||
          (form.get("client_id") === CLIENT_ID &&
            form.get("client_secret") === CLIENT_SECRET);
        const grant = codes.get(form.get("code"));
        codes.delete(form.get("code")); // single-use, even on failure
        const challenge = grant
          ? b64u(createHash("sha256").update(form.get("code_verifier") ?? "").digest())
          : null;
        if (!secretOk || form.get("grant_type") !== "authorization_code" ||
            !grant || challenge !== grant.challenge ||
            form.get("redirect_uri") !== grant.redirectUri)
          return json(400, { error: "invalid_grant" });
        const now = Math.floor(Date.now() / 1000);
        const claims = {
          iss: issuer, sub: "zitadel-user-123", aud: CLIENT_ID,
          exp: now + 600, iat: now, nonce: grant.nonce,
          email: "friend@adda-sec02-synthetic.com", email_verified: true,
          given_name: "Friend", ...grant.claims,
        };
        const header = b64u(JSON.stringify({ alg: "RS256", kid: "mock-1", typ: "JWT" }));
        const payload = b64u(JSON.stringify(claims));
        const key = grant.badKey ? other.privateKey : privateKey;
        const signature = b64u(sign("sha256", Buffer.from(`${header}.${payload}`), key));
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
        // Register a code bound to the authorize params from begin().
        mint(authorizeUrl, overrides = {}) {
          const params = new URL(authorizeUrl).searchParams;
          const code = randomUUID();
          codes.set(code, {
            challenge: params.get("code_challenge"),
            nonce: params.get("nonce"),
            redirectUri: params.get("redirect_uri"),
            claims: overrides.claims ?? {},
            badKey: overrides.badKey ?? false,
          });
          const callback = new URL(params.get("redirect_uri"));
          callback.searchParams.set("code", code);
          callback.searchParams.set("state", overrides.state ?? params.get("state"));
          return callback;
        },
      });
    });
  });
}

const envFor = (issuer, extra = {}) => ({
  OIDC_ISSUER: issuer, OIDC_CLIENT_ID: CLIENT_ID,
  OIDC_CLIENT_SECRET: CLIENT_SECRET,
  ADDA_OIDC_ALLOW_HTTP_LOOPBACK: "1", ADDA_MODE: "lab", ...extra,
});
const REDIRECT = "https://app.adda-sec02-synthetic.com/auth/callback";

test("OIDC ceremony vs mock IdP: happy path binds (iss, sub)", async (t) => {
  const idp = await mockIdp(t);
  const p = await provider(false, envFor(idp.issuer));
  const { url, proof } = await p.begin(REDIRECT);
  const auth = new URL(url);
  assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
  assert.ok(auth.searchParams.get("state"));
  assert.ok(auth.searchParams.get("nonce"));
  const identity = await p.finish(idp.mint(url), proof);
  assert.equal(identity.issuer, idp.issuer);
  assert.equal(identity.subject, "zitadel-user-123");
  assert.equal(identity.alias, "Friend");
});

test("OIDC ceremony fails closed: state/nonce/PKCE/exp/aud/email/signature/reuse", async (t) => {
  const idp = await mockIdp(t);
  const p = await provider(false, envFor(idp.issuer));
  const attempt = async (overrides = {}, proofMutate = null) => {
    const { url, proof } = await p.begin(REDIRECT);
    const callback = idp.mint(url, overrides);
    await assert.rejects(p.finish(callback, proofMutate ? proofMutate(proof) : proof));
    return { url, proof, callback };
  };
  await attempt({ state: "forged-state" });
  await attempt({ claims: { nonce: "forged-nonce" } });
  await attempt({}, (proof) => ({ ...proof, verifier: "wrong-verifier" }));
  await attempt({ claims: { exp: Math.floor(Date.now() / 1000) - 60 } });
  await attempt({ claims: { aud: "some-other-client" } });
  await attempt({ claims: { iss: "http://127.0.0.1:1/evil" } });
  await attempt({ claims: { email_verified: false } });
  await attempt({ badKey: true }); // signature by unlisted key, same kid
  // Code reuse: first finish succeeds, replay of same callback fails.
  const { url, proof } = await p.begin(REDIRECT);
  const callback = idp.mint(url);
  await p.finish(callback, proof);
  await assert.rejects(p.finish(callback, proof));
});

test("OIDC loopback seam: off by default and refused in deployed mode", async (t) => {
  const idp = await mockIdp(t);
  const noFlag = envFor(idp.issuer); delete noFlag.ADDA_OIDC_ALLOW_HTTP_LOOPBACK;
  await assert.rejects(provider(false, noFlag));
  await assert.rejects(provider(false, envFor(idp.issuer, { ADDA_MODE: "production" })));
  await assert.rejects(provider(false, envFor(idp.issuer, { ADDA_MODE: "staging" })));
  // Wrong client secret: discovery succeeds, token grant fails closed.
  const p = await provider(false, envFor(idp.issuer, { OIDC_CLIENT_SECRET: "wrong-secret-16-chars!!" }));
  const { url, proof } = await p.begin(REDIRECT);
  await assert.rejects(p.finish(idp.mint(url), proof));
});
