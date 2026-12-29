// MB08 WebRTC/TURN foundation. Short-lived TURN REST credentials
// (coturn-style HMAC) behind a provider interface. No media, SDP or
// ICE handling here; actual calls require end-to-end media and
// physical-device verification, which has not happened.
import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};

// Provider interface: { urls: string[], secret: string } supplied by
// deployment config, never committed. Returns ICE server entries with
// credentials expiring in ttlSeconds (default 10 minutes, max 1 hour).
export function turnCredentials(args = {}) {
  // B47-C: snapshot args + urls once; the urls validated are
  // the urls minted/returned, unreadable input fails pinned.
  if (!args || typeof args !== "object" || Array.isArray(args))
    check(false);
  let urls, secret, accountId, ttlSeconds, now;
  try {
    // B56-C: read urls exactly once -- Array.isArray(args.urls)
    // + [...args.urls] read a flipping getter twice, so the
    // minted relay list was never the one shape-checked.
    const urlsOpt = args.urls;
    urls = Array.isArray(urlsOpt) ? [...urlsOpt] : urlsOpt;
    secret = args.secret; accountId = args.accountId;
    // B53-C: exactly one read per field (getter flip).
    const ttlOpt = args.ttlSeconds, nowOpt = args.now;
    ttlSeconds = ttlOpt === undefined ? 600 : ttlOpt;
    now = nowOpt === undefined ? Date.now() : nowOpt;
  } catch { check(false); }
  // C-F8: bounded url list, >=32-char secret (offline dictionary
  // attack from one credential pair), TTL <=10min, and an opaque
  // username that does not leak the account id into TURN logs.
  // Minting must additionally sit behind call-party authorization
  // + rate limiting at the transport (documented contract); coturn
  // must deny private relay ranges (deployment config).
  // AUTONOMOUS-NEXT2-A adversarial: a bare "turn:" and
  // credential-bearing "turn:user:pass@host?x" URLs passed the
  // prefix test and would be handed to clients verbatim; and a
  // NaN/string `now` minted username "NaN:..." with an Invalid
  // Date expiry. Require a real host (DNS/IPv4 or bracketed
  // IPv6), optional port and transport only, and a sane clock.
  // B17-B AM6: the shape regex accepted ports 0/99999 and
  // malformed host labels (a..b, a-.b) -- credentials were
  // minted for ICE URLs no client can use, and a lenient
  // client parser could read a different host/port than the
  // one validated here. Validate the port range and each
  // DNS label (1-63, alnum ends, hyphen inside); bracketed
  // hosts must be a real IPv6 literal.
  const urlOk = (u) => {
    if (typeof u !== "string" || u.length > 256) return false;
    const m = /^(?:turns?|stuns?):(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?(?:\?transport=(?:udp|tcp))?$/.exec(u);
    if (!m) return false;
    if (m[2] !== undefined) {
      const port = Number(m[2]);
      if (port < 1 || port > 65535) return false;
    }
    if (m[1].startsWith("["))
      return isIP(m[1].slice(1, -1)) === 6;
    // B27-B AW5: an all-numeric host passed as DNS labels
    // (999.999.999.999, 123.456, example.123), but it is not
    // valid IPv4 and an all-numeric TLD is not valid DNS -- a
    // lenient client parser reads a different host than the one
    // validated here. Numeric hosts must be real IPv4.
    const labels = m[1].split(".");
    if (/^\d+$/.test(labels.at(-1))) return isIP(m[1]) === 4;
    return m[1].length <= 253 && labels.every((label) =>
      /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
  };
  check(Array.isArray(urls) && urls.length > 0 && urls.length <= 4 &&
    urls.every(urlOk) && new Set(urls).size === urls.length);
  // B49-C: 32 spaces passed the length check (effectively
  // empty coturn secret) and the secret was unbounded.
  // Require >=32 non-whitespace-trimmed chars, cap the key.
  check(typeof secret === "string" && secret.length <= 1024 &&
    secret.trim().length >= 32, "unavailable");
  check(typeof accountId === "string" && /^[A-Za-z0-9-]{1,64}$/.test(accountId));
  check(Number.isInteger(ttlSeconds) && ttlSeconds >= 60 && ttlSeconds <= 600);
  // B23-B AS2: a far-future safe-integer clock minted a
  // credential verifyTurnCredential itself rejects (13-digit
  // expiry outside its grammar) with an Invalid Date expiry.
  // Cap minting at 2100; a stepped clock fails closed instead
  // of handing clients an unusable, unverifiable credential.
  check(Number.isSafeInteger(now) && now >= 0 &&
    now <= Date.UTC(2100, 0, 1));
  const expiry = Math.floor(now / 1000) + ttlSeconds;
  const opaque = createHmac("sha256", secret)
    .update(`user:${accountId}:${expiry}`).digest("base64url").slice(0, 22);
  const username = `${expiry}:${opaque}`;
  const credential = createHmac("sha1", secret).update(username)
    .digest("base64");
  // B24-B AT4: the validated urls array was returned by
  // reference, so mutating the caller's array after minting
  // rewrote the ICE urls handed to clients with an unvalidated
  // TURN server. Hand out a copy.
  return { iceServers: [{ urls: [...urls], username, credential }],
    expiresAt: new Date(expiry * 1000) };
}

export function verifyTurnCredential(args = {}) {
  // B47-C: snapshot once; unreadable input verifies false.
  let secret, username, credential, now;
  try {
    if (!args || typeof args !== "object" || Array.isArray(args))
      return false;
    secret = args.secret; username = args.username;
    credential = args.credential;
    const nowOpt = args.now;
    now = nowOpt === undefined ? Date.now() : nowOpt;
  } catch { return false; }
  // AUTONOMOUS-NEXT2-A adversarial: now=NaN made both expiry
  // comparisons false, so an EXPIRED credential verified true
  // under a broken clock. Fail closed on a non-finite clock.
  if (typeof secret !== "string" || secret.length > 1024 ||
      secret.trim().length < 32 || typeof username !== "string" ||
      !/^[0-9]{1,12}:[A-Za-z0-9_-]{1,64}$/.test(username) ||
      typeof credential !== "string" ||
      !Number.isFinite(now)) return false;
  const expiry = Number(username.split(":")[0]);
  // C-F8: verify expiry inside a sane window, not far-future.
  if (!Number.isSafeInteger(expiry) || expiry * 1000 <= now ||
      expiry * 1000 > now + 3600_000) return false;
  const expected = createHmac("sha1", secret).update(username).digest("base64");
  return expected.length === Buffer.byteLength(credential) &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(credential));
}
