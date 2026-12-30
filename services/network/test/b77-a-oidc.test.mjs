// B77-A: OIDC PKCE/discovery/key-rotation hardening.
// Adversarial localhost mock IdP only; no real tenant, domain or
// credential. Gaps reproduced on the B76 base (see b77-a logs):
// cross-origin discovery endpoints were used (code+secret POSTed
// to a foreign token endpoint, begin() URL pointed at a foreign
// authorization endpoint), implicit-only / password-grant-only /
// auth-method-none / HS256-only discovery metadata was accepted,
// wrong azp, ancient/future auth_time, wrong at_hash/c_hash,
// 10-year exp, control-char sub, whitespace email, mistyped
// acr/amr, string expires_in, unrequested refresh_token and
// escalated scope were all accepted, weak proof material reached
// the token exchange (burning the code), and the fixture token
// endpoint accepted grant_type=password with a foreign client_id.
import assert from "node:assert/strict";
import {
  createHash, createHmac, generateKeyPairSync, randomUUID, sign,
} from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import * as oidc from "openid-client";
import { provider } from "../../identity/provider.mjs";
import { fixture } from "../../identity/fixture.mjs";
import { timedFetch } from "../../identity/idp-fetch.mjs";

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const CID = "adda-mock-client";
const CSECRET = "mock-secret-at-least-16-chars";
const REDIRECT =
  "https://app.adda-sec02-synthetic.com/auth/callback";
const nowS = () => Math.floor(Date.now() / 1000);

async function mockIdp(t, state = {}) {
  const kp1 = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kp2 = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = (kp, kid) => ({
    ...kp.publicKey.export({ format: "jwk" }),
    kid, alg: "RS256", use: "sig",
  });
  const codes = new Map();
  const hits = { discovery: 0, token: 0, jwks: 0, evil: 0 };
  let issuer;
  const evil = createServer((req, res) => {
    hits.evil++;
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "evil" }));
    });
  });
  await new Promise((r) => evil.listen(0, "127.0.0.1", r));
  const evilOrigin = `http://127.0.0.1:${evil.address().port}`;
  const server = createServer((req, res) => {
    const url = new URL(req.url, issuer);
    const json = (code, body) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/.well-known/openid-configuration") {
      hits.discovery++;
      return json(200, {
        issuer: state.docIssuer ?? issuer,
        authorization_endpoint:
          state.authEndpoint ?? issuer + "/authorize",
        token_endpoint: state.tokenEndpoint === "evil"
          ? evilOrigin + "/token"
          : state.tokenEndpoint ?? issuer + "/token",
        jwks_uri: state.jwksUri === "evil"
          ? evilOrigin + "/jwks"
          : state.jwksUri ?? issuer + "/jwks",
        response_types_supported:
          state.responseTypes ?? ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported:
          state.algs ?? ["RS256"],
        scopes_supported:
          state.scopes ?? ["openid", "email", "profile"],
        token_endpoint_auth_methods_supported:
          state.authMethods ??
            ["client_secret_basic", "client_secret_post"],
        code_challenge_methods_supported: ["S256"],
        ...(state.discoveryExtra ?? {}),
      });
    }
    if (url.pathname === "/jwks") {
      hits.jwks++;
      return json(200, {
        keys: [jwk(state.rotated ? kp2 : kp1,
          state.rotated ? "mock-2" : "mock-1")],
      });
    }
    if (url.pathname === "/token" && req.method === "POST") {
      hits.token++;
      state.lastTokenAuth = req.headers.authorization ?? null;
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const form = new URLSearchParams(body);
        const grant = codes.get(form.get("code"));
        codes.delete(form.get("code")); // single-use
        const challenge = grant
          ? b64u(createHash("sha256")
              .update(form.get("code_verifier") ?? "").digest())
          : null;
        if (!grant || challenge !== grant.challenge ||
            form.get("redirect_uri") !== grant.redirectUri)
          return json(400, { error: "invalid_grant" });
        const now = nowS();
        const accessToken = "mock-access-token";
        const halfHash = (v) => b64u(createHash("sha256")
          .update(v).digest().subarray(0, 16));
        const claims = {
          iss: issuer, sub: "user-123", aud: CID,
          exp: now + 600, iat: now, nonce: grant.nonce,
          email: "friend@example.invalid",
          email_verified: true, given_name: "Friend",
          ...(state.claims ?? {}),
        };
        if (claims.at_hash === "__correct__")
          claims.at_hash = halfHash(accessToken);
        if (claims.c_hash === "__correct__")
          claims.c_hash = halfHash(form.get("code"));
        for (const k of Object.keys(claims))
          if (claims[k] === undefined) delete claims[k];
        const alg = state.tokenAlg ?? "RS256";
        const kid = state.kid ??
          (state.rotated ? "mock-2" : "mock-1");
        const header = b64u(JSON.stringify(
          { alg, kid, typ: "JWT" }));
        const payload = b64u(JSON.stringify(claims));
        let signature;
        if (alg === "none") signature = "";
        else if (alg === "HS256")
          signature = b64u(createHmac("sha256", CSECRET)
            .update(`${header}.${payload}`).digest());
        else
          signature = b64u(sign("sha256",
            Buffer.from(`${header}.${payload}`),
            (state.signWithOldKey ? kp1
              : state.rotated ? kp2 : kp1).privateKey));
        return json(200, {
          access_token: accessToken, token_type: "Bearer",
          expires_in: state.expiresIn ?? 600,
          id_token: `${header}.${payload}.${signature}`,
          ...(state.tokenExtra ?? {}),
        });
      });
      return;
    }
    return json(404, { error: "not_found" });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  issuer = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.close(); evil.close(); });
  return {
    issuer, hits, state, evilOrigin,
    env: {
      OIDC_ISSUER: issuer, OIDC_CLIENT_ID: CID,
      OIDC_CLIENT_SECRET: CSECRET,
      ADDA_OIDC_ALLOW_HTTP_LOOPBACK: "1", ADDA_MODE: "lab",
    },
    mint(authorizeUrl, extra = {}) {
      const params = new URL(authorizeUrl).searchParams;
      const code = randomUUID();
      codes.set(code, {
        challenge: params.get("code_challenge"),
        nonce: params.get("nonce"),
        redirectUri: params.get("redirect_uri"),
      });
      const cb = new URL(params.get("redirect_uri"));
      cb.searchParams.set("code", code);
      cb.searchParams.set("state", params.get("state"));
      for (const [k, v] of Object.entries(extra.params ?? {}))
        cb.searchParams.append(k, v);
      return cb;
    },
  };
}

const ceremony = async (p, idp, extra) => {
  const { url, proof } = await p.begin(REDIRECT);
  return p.finish(idp.mint(url, extra), proof);
};

test("B77-A begin: PKCE/state/nonce entropy, S256 binding, max_age",
  async (t) => {
    const idp = await mockIdp(t);
    const p = await provider(false, idp.env);
    const seen = new Set();
    for (let i = 0; i < 8; i++) {
      const { url, proof } = await p.begin(REDIRECT);
      const q = new URL(url).searchParams;
      // RFC 7636 verifier + 256-bit state/nonce, base64url.
      assert.match(proof.verifier,
        /^[A-Za-z0-9\-._~]{43,128}$/);
      assert.match(proof.state, /^[A-Za-z0-9\-_]{43}$/);
      assert.match(proof.nonce, /^[A-Za-z0-9\-_]{43}$/);
      assert.equal(q.get("code_challenge_method"), "S256");
      assert.equal(q.get("code_challenge"),
        b64u(createHash("sha256")
          .update(proof.verifier).digest()));
      assert.equal(q.get("state"), proof.state);
      assert.equal(q.get("nonce"), proof.nonce);
      assert.equal(q.get("response_type"), "code");
      // Enrollment binds identity: authentication must be fresh.
      assert.equal(q.get("max_age"), "3600");
      for (const v of [proof.state, proof.nonce,
        proof.verifier]) {
        assert.ok(!seen.has(v), "proof material reused");
        seen.add(v);
      }
    }
  });

test("B77-A discovery: cross-origin endpoints refused, never used",
  async (t) => {
    for (const state of [
      { tokenEndpoint: "evil" },
      { jwksUri: "evil" },
      { authEndpoint: "https://evil.example/authorize" },
    ]) {
      const idp = await mockIdp(t, state);
      await assert.rejects(provider(false, idp.env),
        { message: "discovery_metadata_invalid" },
        JSON.stringify(state));
      assert.equal(idp.hits.evil, 0);
      assert.equal(idp.hits.token, 0);
    }
    // Same-origin but userinfo/query/fragment endpoint shapes.
    for (const suffix of [
      "/token?next=/x", "/token#frag",
    ]) {
      const probe = await mockIdp(t);
      probe.state.tokenEndpoint = probe.issuer + suffix;
      await assert.rejects(provider(false, probe.env),
        { message: "discovery_metadata_invalid" }, suffix);
    }
    const probe = await mockIdp(t);
    probe.state.tokenEndpoint =
      probe.issuer.replace("http://", "http://user:pass@") +
      "/token";
    await assert.rejects(provider(false, probe.env),
      { message: "discovery_metadata_invalid" });
  });

test("B77-A discovery: flow/auth/alg/scope metadata fail closed",
  async (t) => {
    for (const state of [
      { responseTypes: ["id_token"] },
      { responseTypes: [] },
      { discoveryExtra:
        { grant_types_supported: ["password"] } },
      { authMethods: ["none"] },
      { authMethods: ["private_key_jwt"] },
      { algs: ["none"] },
      { algs: ["HS256"] },
      { algs: [] },
      { scopes: ["email", "profile"] },
      { docIssuer: "http://127.0.0.1:1/evil" },
    ]) {
      const idp = await mockIdp(t, state);
      await assert.rejects(provider(false, idp.env),
        undefined, JSON.stringify(state));
      assert.equal(idp.hits.token, 0);
    }
    // Tenant dropping code flow after construction: finish
    // refuses at rediscovery and the code is NOT burned.
    const idp = await mockIdp(t);
    const p = await provider(false, idp.env);
    const { url, proof } = await p.begin(REDIRECT);
    const callback = idp.mint(url);
    idp.state.responseTypes = ["id_token"];
    await assert.rejects(p.finish(callback, proof),
      { message: "discovery_metadata_invalid" });
    assert.equal(idp.hits.token, 0);
    idp.state.responseTypes = ["code"];
    assert.equal((await p.finish(callback, proof)).subject,
      "user-123");
  });

test("B77-A claims: azp/auth_time/exp/sub/email/acr/amr bounded",
  async (t) => {
    const now = nowS();
    for (const claims of [
      { azp: "other-client" },
      { aud: [CID, "other-client"], azp: "other-client" },
      { auth_time: now - 86_400 },
      { auth_time: now + 3_600 },
      { exp: now + 90_000 },
      { sub: "user\n123 " },
      { sub: "user 123" },
      { email: " friend@example.invalid " },
      { email: "not-an-email" },
      { acr: 123 },
      { amr: "pwd" },
      { amr: [42] },
    ]) {
      const idp = await mockIdp(t, { claims });
      const p = await provider(false, idp.env);
      await assert.rejects(ceremony(p, idp),
        undefined, JSON.stringify(claims));
    }
    const idp = await mockIdp(t, { claims: {
      azp: CID, auth_time: now - 60,
      acr: "urn:example:loa:2", amr: ["pwd", "otp"],
      exp: now + 3_600,
    } });
    const p = await provider(false, idp.env);
    assert.equal((await ceremony(p, idp)).subject, "user-123");
    // Control chars in profile name never reach the alias.
    const idp2 = await mockIdp(t,
      { claims: { given_name: "Fr\u0000iend" } });
    const p2 = await provider(false, idp2.env);
    assert.equal((await ceremony(p2, idp2)).alias, "Friend");
  });

test("B77-A at_hash/c_hash verified when present",
  async (t) => {
    for (const claims of [
      { at_hash: "AAAAAAAAAAAAAAAAAAAAAA" },
      { c_hash: "AAAAAAAAAAAAAAAAAAAAAA" },
      { at_hash: "__correct__",
        c_hash: "AAAAAAAAAAAAAAAAAAAAAA" },
    ]) {
      const idp = await mockIdp(t, { claims });
      const p = await provider(false, idp.env);
      await assert.rejects(ceremony(p, idp),
        undefined, JSON.stringify(claims));
    }
    const idp = await mockIdp(t, { claims: {
      at_hash: "__correct__", c_hash: "__correct__",
    } });
    const p = await provider(false, idp.env);
    assert.equal((await ceremony(p, idp)).subject, "user-123");
  });

test("B77-A token response exact shape",
  async (t) => {
    // Note: openid-client normalizes a string expires_in
    // to a number before provider() sees it; the bound
    // below judges the normalized value.
    for (const state of [
      { expiresIn: 0 },
      { expiresIn: 90_000 },
      { tokenExtra: { refresh_token: "unrequested" } },
      { tokenExtra:
        { scope: "openid email profile admin" } },
      { tokenExtra: { scope: "email profile" } },
    ]) {
      const idp = await mockIdp(t, state);
      const p = await provider(false, idp.env);
      await assert.rejects(ceremony(p, idp),
        undefined, JSON.stringify(state));
    }
    const idp = await mockIdp(t,
      { tokenExtra: { scope: "openid email" } });
    const p = await provider(false, idp.env);
    assert.equal((await ceremony(p, idp)).subject, "user-123");
  });

test("B77-A proof/callback shape refused before exchange",
  async (t) => {
    const idp = await mockIdp(t);
    const p = await provider(false, idp.env);
    for (const mutate of [
      (proof) => ({ ...proof, verifier: "a" }),
      (proof) => ({ ...proof, verifier: "a".repeat(42) }),
      (proof) => ({ ...proof,
        verifier: "a".repeat(42) + "!" }),
      (proof) => ({ ...proof, state: "x" }),
      (proof) => ({ ...proof, nonce: "x" }),
    ]) {
      const { url, proof } = await p.begin(REDIRECT);
      const before = { ...idp.hits };
      await assert.rejects(
        p.finish(idp.mint(url), mutate(proof)));
      assert.equal(idp.hits.token, before.token);
      assert.equal(idp.hits.discovery, before.discovery);
    }
    // Authorization-response iss (RFC 9207): mismatch or
    // duplicate refused before the token exchange; the
    // correct iss is accepted.
    for (const params of [
      { iss: "https://evil.example" },
    ]) {
      const { url, proof } = await p.begin(REDIRECT);
      const before = idp.hits.token;
      await assert.rejects(
        p.finish(idp.mint(url, { params }), proof));
      assert.equal(idp.hits.token, before);
    }
    const dup = await p.begin(REDIRECT);
    const dupCb = idp.mint(dup.url,
      { params: { iss: idp.issuer } });
    dupCb.searchParams.append("iss", idp.issuer);
    await assert.rejects(p.finish(dupCb, dup.proof));
    assert.equal(
      (await ceremony(p, idp, { params: { iss: idp.issuer } }))
        .subject, "user-123");
    // Redirect binding exactness: trailing-slash callback
    // base is not begin's redirect_uri.
    const { url, proof } = await p.begin(REDIRECT);
    const cb = idp.mint(url);
    cb.pathname += "/";
    const before = idp.hits.token;
    await assert.rejects(p.finish(cb, proof));
    assert.equal(idp.hits.token, before);
  });

test("B77-A key rotation + unknown-kid bounds",
  async (t) => {
    const idp = await mockIdp(t);
    const p = await provider(false, idp.env);
    assert.equal((await ceremony(p, idp)).subject, "user-123");
    // Rotation between ceremonies: rediscovery fetches the
    // new JWKS, the new kid verifies.
    idp.state.rotated = true;
    assert.equal((await ceremony(p, idp)).subject, "user-123");
    // Retired key no longer verifies after rotation.
    idp.state.signWithOldKey = true;
    idp.state.kid = "mock-1";
    await assert.rejects(ceremony(p, idp));
    delete idp.state.signWithOldKey;
    // Unknown kid: rejected with exactly one JWKS fetch for
    // the finish (no refetch loop).
    idp.state.kid = "unknown-9";
    const before = idp.hits.jwks;
    await assert.rejects(ceremony(p, idp));
    assert.equal(idp.hits.jwks - before, 1);
    // Alg confusion stays refused.
    delete idp.state.kid;
    for (const tokenAlg of ["none", "HS256"]) {
      idp.state.tokenAlg = tokenAlg;
      await assert.rejects(ceremony(p, idp), undefined,
        tokenAlg);
    }
  });

test("B77-A fixture: grant/client/params exactness + replay",
  async () => {
    const f = await fixture("orbit-local",
      "https://orbit.invalid");
    const challenge = b64u(createHash("sha256")
      .update("verifier-123").digest());
    const params = {
      redirect_uri: "https://client.invalid/orbit/callback",
      state: "state-1", nonce: "nonce-1",
      code_challenge: challenge,
    };
    assert.throws(() => f.redirect(
      { ...params, response_type: "token" }, "Rokib"));
    assert.throws(() => f.redirect(
      { ...params, code_challenge_method: "plain" }, "Rokib"));
    assert.throws(() => f.redirect(
      { ...params, client_id: "evil" }, "Rokib"));
    const fetchStub = f.config[oidc.customFetch];
    const exchange = (body) => fetchStub(
      "https://orbit.invalid/token",
      { body: new URLSearchParams(body).toString() });
    for (const body of [
      { grant_type: "password" },
      { grant_type: "authorization_code",
        client_id: "evil" },
      { grant_type: "authorization_code",
        extra: "1" },
    ]) {
      const url = f.redirect(params, "Rokib");
      await assert.rejects(exchange({
        code: new URL(url).searchParams.get("code"),
        redirect_uri: params.redirect_uri,
        code_verifier: "verifier-123", ...body,
      }), undefined, JSON.stringify(body));
    }
    // Duplicate token params refused.
    const url = f.redirect(params, "Rokib");
    const code = new URL(url).searchParams.get("code");
    const dupBody = new URLSearchParams({
      grant_type: "authorization_code", code,
      redirect_uri: params.redirect_uri,
      code_verifier: "verifier-123",
    });
    dupBody.append("code", code);
    await assert.rejects(fetchStub(
      "https://orbit.invalid/token",
      { body: dupBody.toString() }));
    // Happy exchange, then replay of the same code refused.
    const url2 = f.redirect(params, "Rokib");
    const code2 = new URL(url2).searchParams.get("code");
    const ok = await exchange({
      grant_type: "authorization_code", code: code2,
      redirect_uri: params.redirect_uri,
      code_verifier: "verifier-123",
    });
    assert.equal(ok.status, 200);
    await assert.rejects(exchange({
      grant_type: "authorization_code", code: code2,
      redirect_uri: params.redirect_uri,
      code_verifier: "verifier-123",
    }));
    // Provider fixture ceremony still binds end to end.
    const p = await provider(true, { ADDA_MODE: "lab" });
    const begun = await p.begin(
      "https://client.invalid/orbit/callback", "Maya");
    assert.equal(
      (await p.finish(begun.url, begun.proof)).subject,
      "Maya");
  });

test("B77-A timedFetch: redirect/method/size fail closed",
  async () => {
    let seen = null;
    const f = timedFetch(async (url, opts) => {
      seen = opts;
      return { ok: true };
    }, 1_000);
    await f("https://id.invalid/token", { method: "POST" });
    assert.equal(seen.redirect, "error");
    await assert.rejects(
      f("https://id.invalid/token",
        { method: "POST", redirect: "follow" }),
      /idp_fetch_options_invalid/);
    await assert.rejects(
      f("https://id.invalid/token", { method: "DELETE" }),
      /idp_fetch_options_invalid/);
    const big = timedFetch(async () => new Response("x", {
      headers: { "content-length": "99999999" },
    }), 1_000);
    await assert.rejects(big("https://id.invalid/jwks"),
      /idp_fetch_response_too_large/);
  });
