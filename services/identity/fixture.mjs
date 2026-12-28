// Synthetic authorization server. Network calls are intercepted, never forwarded.
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import * as oidc from "openid-client";
import { check, secret, digest } from "./provider-support.mjs";
export async function fixture(id, issuer) {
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
    },
    id,
    undefined,
    oidc.None(),
  );
  config[oidc.customFetch] = async (url, options) => {
    if (String(url) === issuer + "/keys") return Response.json({ keys: [jwk] });
    check(String(url) === issuer + "/token");
    const body = new URLSearchParams(options.body),
      code = body.get("code"),
      grant = codes.get(code);
    codes.delete(code);
    check(
      grant &&
        grant.until > Date.now() &&
        grant.redirect_uri === body.get("redirect_uri") &&
        grant.code_challenge === digest(body.get("code_verifier")),
    );
    const id_token = await new SignJWT({
      email_verified: true,
      given_name: grant.account,
      email: grant.account + "@example.invalid",
      nonce: grant.nonce,
    })
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
      .setSubject(grant.account)
      .setIssuer(issuer)
      .setAudience(id)
      .setIssuedAt()
      .setExpirationTime("2m")
      .sign(privateKey);
    return Response.json({
      access_token: secret(),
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
      check(params && typeof params === "object" &&
        !Array.isArray(params) &&
        ["state", "nonce", "code_challenge"].every((k) =>
          typeof params[k] === "string" && params[k].length >= 1 &&
          params[k].length <= 512));
      const target = URL.parse(params.redirect_uri);
      check(target && !target.username && !target.password &&
        !target.search && !target.hash &&
        ((target.protocol === "https:" &&
          target.hostname === "client.invalid") ||
         (target.protocol === "http:" &&
          ["127.0.0.1", "localhost", "[::1]"].includes(target.hostname))));
      for (const [k, v] of codes) if (v.until <= Date.now()) codes.delete(k);
      const code = secret();
      codes.set(code, { redirect_uri: params.redirect_uri,
        state: params.state, nonce: params.nonce,
        code_challenge: params.code_challenge,
        account, until: Date.now() + 90000 });
      const url = new URL(params.redirect_uri);
      url.search = new URLSearchParams({
        code,
        state: params.state,
      }).toString();
      return url.href;
    },
  };
}
