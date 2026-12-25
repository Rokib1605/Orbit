// MB08 WebRTC/TURN foundation. Short-lived TURN REST credentials
// (coturn-style HMAC) behind a provider interface. No media, SDP or
// ICE handling here; actual calls require end-to-end media and
// physical-device verification, which has not happened.
import { createHmac, timingSafeEqual } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};

// Provider interface: { urls: string[], secret: string } supplied by
// deployment config, never committed. Returns ICE server entries with
// credentials expiring in ttlSeconds (default 10 minutes, max 1 hour).
export function turnCredentials({ urls, secret, accountId, ttlSeconds = 600,
  now = Date.now() } = {}) {
  // C-F8: bounded url list, >=32-char secret (offline dictionary
  // attack from one credential pair), TTL <=10min, and an opaque
  // username that does not leak the account id into TURN logs.
  // Minting must additionally sit behind call-party authorization
  // + rate limiting at the transport (documented contract); coturn
  // must deny private relay ranges (deployment config).
  check(Array.isArray(urls) && urls.length > 0 && urls.length <= 4 &&
    urls.every((u) => typeof u === "string" && u.length <= 256 &&
      /^(turns?|stuns?):/.test(u)));
  check(typeof secret === "string" && secret.length >= 32, "unavailable");
  check(typeof accountId === "string" && /^[A-Za-z0-9-]{1,64}$/.test(accountId));
  check(Number.isInteger(ttlSeconds) && ttlSeconds >= 60 && ttlSeconds <= 600);
  const expiry = Math.floor(now / 1000) + ttlSeconds;
  const opaque = createHmac("sha256", secret)
    .update(`user:${accountId}:${expiry}`).digest("base64url").slice(0, 22);
  const username = `${expiry}:${opaque}`;
  const credential = createHmac("sha1", secret).update(username)
    .digest("base64");
  return { iceServers: [{ urls, username, credential }],
    expiresAt: new Date(expiry * 1000) };
}

export function verifyTurnCredential({ secret, username, credential,
  now = Date.now() } = {}) {
  if (typeof secret !== "string" || secret.length < 32 || typeof username !== "string" ||
      !/^[0-9]{1,12}:[A-Za-z0-9_-]{1,64}$/.test(username) ||
      typeof credential !== "string") return false;
  const expiry = Number(username.split(":")[0]);
  // C-F8: verify expiry inside a sane window, not far-future.
  if (!Number.isSafeInteger(expiry) || expiry * 1000 <= now ||
      expiry * 1000 > now + 3600_000) return false;
  const expected = createHmac("sha1", secret).update(username).digest("base64");
  return expected.length === Buffer.byteLength(credential) &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(credential));
}
