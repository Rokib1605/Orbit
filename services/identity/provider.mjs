import * as oidc from "openid-client";
import { check } from "./provider-support.mjs";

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
  // REV-05 mock-IdP seam: plain-HTTP discovery is allowed ONLY for
  // an explicit lab/test opt-in against a loopback issuer (the
  // mock ceremony test). loadConfig refuses this flag in staging/
  // production, and the check here re-verifies loopback + non-
  // deployed mode so a mis-set env cannot downgrade a real issuer.
  const issuerUrl = new URL(issuer);
  const loopbackHttp =
    env.ADDA_OIDC_ALLOW_HTTP_LOOPBACK === "1" &&
    !["staging", "production"].includes(env.ADDA_MODE ?? "lab") &&
    issuerUrl.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(issuerUrl.hostname);
  const config =
    stub?.config ??
    (await oidc.discovery(
      issuerUrl,
      id,
      env.OIDC_CLIENT_SECRET,
      undefined,
      loopbackHttp ? { execute: [oidc.allowInsecureRequests] } : undefined,
    ));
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
      // openid-client verifies signature, issuer, audience, expiry and
      // nonce. Re-assert the identity-binding claims here so a library
      // or provider change cannot silently weaken account identity:
      // identity is (iss, sub) only, never email.
      const aud = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud];
      check(
        claims?.iss === issuer &&
          aud.includes(id) &&
          typeof claims.sub === "string" &&
          claims.sub.length >= 1 && claims.sub.length <= 255 &&
          Number.isFinite(claims.exp) && claims.exp * 1000 > Date.now(),
      );
      // Email is profile data, not identity. OTP/passkey providers may
      // not supply it; when present it must be verified before use.
      check(
        claims.email === undefined ||
          (claims.email_verified === true &&
            typeof claims.email === "string" &&
            claims.email.length > 0 && claims.email.length <= 320),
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
