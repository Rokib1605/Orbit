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
  check(Array.isArray(urls) && urls.length > 0 &&
    urls.every((u) => /^(turns?|stuns?):/.test(u)));
  check(typeof secret === "string" && secret.length >= 16, "unavailable");
  check(typeof accountId === "string" && /^[A-Za-z0-9-]{1,64}$/.test(accountId));
  check(Number.isInteger(ttlSeconds) && ttlSeconds >= 60 && ttlSeconds <= 3600);
  const expiry = Math.floor(now / 1000) + ttlSeconds;
  const username = `${expiry}:${accountId}`;
  const credential = createHmac("sha1", secret).update(username)
    .digest("base64");
  return { iceServers: [{ urls, username, credential }],
    expiresAt: new Date(expiry * 1000) };
}

export function verifyTurnCredential({ secret, username, credential,
  now = Date.now() } = {}) {
  if (typeof secret !== "string" || secret.length < 16 || typeof username !== "string" ||
      !/^[0-9]{1,12}:[A-Za-z0-9-]{1,64}$/.test(username) ||
      typeof credential !== "string") return false;
  const expiry = Number(username.split(":")[0]);
  if (!Number.isSafeInteger(expiry) || expiry * 1000 <= now) return false;
  const expected = createHmac("sha1", secret).update(username).digest("base64");
  return expected.length === Buffer.byteLength(credential) &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(credential));
}
