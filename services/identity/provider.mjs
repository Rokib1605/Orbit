import * as oidc from "openid-client";
import { check } from "./store.mjs";

// The fixture module is only loaded when the local lab explicitly requests it.
export async function provider(fixture, env = process.env) {
  const id = fixture ? "orbit-local" : env.OIDC_CLIENT_ID;
  const issuer = fixture ? "https://orbit.invalid" : env.OIDC_ISSUER;
  check(
    id && issuer && (fixture || env.OIDC_CLIENT_SECRET),
    500,
    "missing_config",
  );
  const stub = fixture
    ? await (await import("./fixture.mjs")).fixture(id, issuer)
    : null;
  const config =
    stub?.config ??
    (await oidc.discovery(new URL(issuer), id, env.OIDC_CLIENT_SECRET));
  oidc.enableNonRepudiationChecks(config);
  return {
    async begin(redirect_uri, account) {
      const verifier = oidc.randomPKCECodeVerifier(),
        nonce = oidc.randomNonce(),
        state = oidc.randomState();
      const params = {
        redirect_uri,
        scope: "openid email profile",
        nonce,
        state,
        code_challenge_method: "S256",
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      };
      const url = oidc.buildAuthorizationUrl(config, params);
      return {
        url: stub ? stub.redirect(params, account) : url.href,
        proof: { state, nonce, verifier },
      };
    },
    async finish(url, { state, nonce, verifier }) {
      const result = await oidc.authorizationCodeGrant(config, url, {
        expectedState: state,
        expectedNonce: nonce,
        pkceCodeVerifier: verifier,
        idTokenExpected: true,
      });
      const claims = result.claims();
      check(
        claims?.email_verified === true &&
          typeof claims.email === "string" &&
          claims.email.length > 0,
      );
      return {
        issuer: claims.iss,
        subject: claims.sub,
        alias:
          typeof claims.given_name === "string"
            ? claims.given_name.slice(0, 30)
            : "Friend",
      };
    },
  };
}
