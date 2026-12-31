// Synthetic authorization server. Network calls are intercepted, never forwarded.
import { createHash } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import * as oidc from "openid-client";
import { check, secret, digest } from "./provider-support.mjs";
// Each installation of openid-client owns a distinct customFetch symbol.
// Expose the fixture's own key to tests running under the network package.
export const fixtureFetchKey = oidc.customFetch;
export async function fixture(id, issuer) {
  // B48-C: id/issuer were trusted wholesale -- a non-string id
  // or an http/trailing-slash/path issuer silently minted a
  // synthetic IdP under an unintended origin (endpoints are
  // issuer + "/token" etc., so a trailing slash also broke
  // every endpoint match). Origin-only https (or http
  // loopback), bounded id, pinned refusal.
  const issuerUrl = typeof issuer === "string" ? URL.parse(issuer) : null;
  check(typeof id === "string" && id.length >= 1 && id.length <= 128 &&
    issuerUrl && issuer === issuerUrl.origin &&
    (issuerUrl.protocol === "https:" ||
     (issuerUrl.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(issuerUrl.hostname))),
    500, "missing_config");
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = {
    ...(await exportJWK(publicKey)),
    kid: "sample",
    alg: "RS256",
    use: "sig",
  };
  const codes = new Map();
  const config = new oidc.Configuration(
    {
      issuer,
      authorization_endpoint: issuer + "/authorize",
      token_endpoint: issuer + "/token",
      jwks_uri: issuer + "/keys",
      id_token_signing_alg_values_supported: ["RS256"],
      // SEC-02 G10: advertise the S256 PKCE this stub enforces
      // (verifier digest checked at the token endpoint below),
      // so provider()'s discovery check applies uniformly.
      code_challenge_methods_supported: ["S256"],
      // B77-A: advertise exactly the flow this stub serves,
      // so provider()'s discovery-metadata check (B77-A)
      // applies to the fixture uniformly, not exempted.
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      scopes_supported: ["openid", "email", "profile"],
      token_endpoint_auth_methods_supported: ["none"],
    },
    id,
    undefined,
    oidc.None(),
  );
  config[oidc.customFetch] = async (url, options) => {
    // B48-C: url/options/body getters and a missing
    // code_verifier (digest(null)) threw raw TypeErrors out of
    // the stub instead of its pinned refusal. Snapshot once;
    // the verifier must be a bounded string before hashing.
    let target, rawBody;
    try {
      target = String(url);
      rawBody = options?.body;
    } catch { check(false); }
    if (target === issuer + "/keys") return Response.json({ keys: [jwk] });
    check(target === issuer + "/token" &&
      (typeof rawBody === "string" || rawBody instanceof URLSearchParams));
    const body = new URLSearchParams(rawBody),
      code = body.get("code"),
      grant = codes.get(code);
    codes.delete(code);
    const verifier = body.get("code_verifier");
    // B77-A: the stub accepted any grant_type (reproduced:
    // grant_type=password with a foreign client_id minted a
    // token), duplicate params (first value won) and unknown
    // params. Exact token-request shape: authorization_code
    // grant only, this client only, no duplicates/extras.
    const keys = [...body.keys()];
    check(
      grant &&
        grant.until > Date.now() &&
        body.get("grant_type") === "authorization_code" &&
        (body.get("client_id") === null ||
          body.get("client_id") === id) &&
        keys.every((k) => ["grant_type", "code",
          "redirect_uri", "code_verifier", "client_id"]
          .includes(k)) &&
        new Set(keys).size === keys.length &&
        grant.redirect_uri === body.get("redirect_uri") &&
        typeof verifier === "string" && verifier.length >= 1 &&
        verifier.length <= 512 &&
        grant.code_challenge === digest(verifier),
    );
    const accessToken = secret();
    // B77-A: bind the fixture id_token to this exchange
    // (auth_time/at_hash/c_hash) so provider()'s B77-A
    // claim checks exercise the fixture path too.
    const leftHalf = (value) => createHash("sha256")
      .update(value).digest().subarray(0, 16)
      .toString("base64url");
    const id_token = await new SignJWT({
      email_verified: true,
      given_name: grant.account,
      email: grant.account + "@example.invalid",
      nonce: grant.nonce,
      auth_time: Math.floor(Date.now() / 1000),
      at_hash: leftHalf(accessToken),
      c_hash: leftHalf(code),
    })
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
      .setSubject(grant.account)
      .setIssuer(issuer)
      .setAudience(id)
      .setIssuedAt()
      .setExpirationTime("2m")
      .sign(privateKey);
    return Response.json({
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: 120,
      id_token,
    });
  };
  return {
    config,
    redirect(params, account) {
      check(["Rokib", "Nila", "Maya", "Farhan", "Ayan"].includes(account));
      // B34-B BD5: params were trusted wholesale -- an arbitrary
      // redirect_uri received a live code (open redirect), a
      // missing state coerced to "undefined", null params threw
      // TypeError. Only the two legitimate fixture redirects
      // (enrollment placeholder, identity-lab loopback) and
      // bounded string proof fields may mint a code.
      // B48-C: params fields were re-read after validation
      // (grant store + redirect URL), so a flipping
      // redirect_uri getter passed the client.invalid check
      // and then received the live code at an evil origin --
      // BD5's open redirect via validate-then-use. Snapshot
      // every field once; validated is what is minted.
      let snap = null;
      try {
        if (params && typeof params === "object" &&
            !Array.isArray(params))
          snap = { redirect_uri: params.redirect_uri,
            state: params.state, nonce: params.nonce,
            code_challenge: params.code_challenge,
            response_type: params.response_type,
            code_challenge_method:
              params.code_challenge_method,
            client_id: params.client_id,
            scope: params.scope };
      } catch { snap = null; }
      check(snap &&
        ["state", "nonce", "code_challenge"].every((k) =>
          typeof snap[k] === "string" && snap[k].length >= 1 &&
          snap[k].length <= 512) &&
        typeof snap.redirect_uri === "string" &&
        snap.redirect_uri.length <= 2048 &&
        // B77-A: flow fields, when present, must be the
        // code/S256 flow this stub serves for this client
        // (response_type=token / plain PKCE / foreign
        // client_id previously minted a code regardless).
        (snap.response_type === undefined ||
          snap.response_type === "code") &&
        (snap.code_challenge_method === undefined ||
          snap.code_challenge_method === "S256") &&
        (snap.client_id === undefined ||
          snap.client_id === id) &&
        (snap.scope === undefined ||
          (typeof snap.scope === "string" &&
            snap.scope.split(" ").includes("openid") &&
            snap.scope.split(" ").every((s) =>
              ["openid", "email", "profile"].includes(s)))));
      const target = URL.parse(snap.redirect_uri);
      check(target && !target.username && !target.password &&
        !target.search && !target.hash &&
        ((target.protocol === "https:" &&
          target.hostname === "client.invalid") ||
         (target.protocol === "http:" &&
          ["127.0.0.1", "localhost", "[::1]"].includes(target.hostname))));
      for (const [k, v] of codes) if (v.until <= Date.now()) codes.delete(k);
      // B48-C: live codes were unbounded within their 90 s
      // life; cap the stub's grant store like every other
      // ceremony store.
      check(codes.size < 1024, 429, "slow_down");
      const code = secret();
      codes.set(code, { redirect_uri: snap.redirect_uri,
        state: snap.state, nonce: snap.nonce,
        code_challenge: snap.code_challenge,
        account, until: Date.now() + 90000 });
      const url = new URL(snap.redirect_uri);
      url.search = new URLSearchParams({
        code,
        state: snap.state,
      }).toString();
      return url.href;
    },
  };
}
