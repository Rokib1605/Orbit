// MB08 WebRTC/TURN foundation. Short-lived TURN REST credentials
// (coturn-style HMAC) behind a provider interface. No media, SDP or
// ICE handling here; actual calls require end-to-end media and
// physical-device verification, which has not happened.
import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { domainToASCII, domainToUnicode } from "node:url";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};

// B90-B: one ICE URL grammar for minting (turnCredentials) and
// client-handoff validation (webrtc-signaling
// validateIceServers, which previously checked only the scheme
// prefix and blessed bare/garbage URLs minting refuses).
// Returns the canonical identity of the URL -- scheme, host
// (case-folded DNS / expanded IPv6), effective port (scheme
// default filled) and effective transport -- or null when the
// URL is not a usable stun/stuns/turn/turns URL. Canonical
// identity also refuses duplicate relays spelled differently
// (host case, default port/transport, expanded IPv6), which
// exact-string dedup missed (B50-C class).
export function iceServerUrlKey(u) {
  if (typeof u !== "string" || u.length > 256) return null;
  const m = /^(turns?|stuns?):(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$/.exec(u);
  if (!m) return null;
  const [, scheme, host, portText, transport] = m;
  // B90-B: turns/stuns are TLS over TCP -- ?transport=udp is a
  // contradiction parsers resolve differently (ignore the query
  // vs UDP to the TLS port); stun/stuns URIs carry no transport
  // parameter at all (RFC 7064/7065).
  if (scheme === "turns" && transport !== undefined &&
      transport !== "tcp") return null;
  if ((scheme === "stun" || scheme === "stuns") &&
      transport !== undefined) return null;
  let port;
  if (portText !== undefined) {
    // Leading-zero ports are non-canonical; lenient parsers
    // have read them as octal, i.e. a different port.
    if (portText.length > 1 && portText.startsWith("0")) return null;
    port = Number(portText);
    if (port < 1 || port > 65535) return null;
  } else port = scheme.endsWith("s") ? 5349 : 3478;
  let hostKey;
  if (host.startsWith("[")) {
    const ip = host.slice(1, -1);
    if (isIP(ip) !== 6) return null;
    hostKey = `[${ipv6Canonical(ip)}]`;
  } else {
    // B27-B AW5: numeric hosts must be real IPv4 (see below).
    const labels = host.split(".");
    if (/^\d+$/.test(labels.at(-1))) {
      if (isIP(host) !== 4) return null;
      hostKey = host;
    } else {
      if (host.length > 253 || !labels.every((label) =>
        /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label)))
        return null;
      hostKey = host.toLowerCase();
      // B90-B: an xn-- label that is not a valid A-label
      // (xn--a, xn--999999999) passed label shape and minted
      // credentials for a host no resolver can resolve. A real
      // A-label decodes to non-ASCII and re-encodes identically.
      if (labels.some((l) => l.toLowerCase().startsWith("xn--"))) {
        let unicode;
        try { unicode = domainToUnicode(hostKey); } catch { return null; }
        if (!/[^\x00-\x7f]/.test(unicode) ||
            domainToASCII(unicode) !== hostKey) return null;
      }
    }
  }
  const effectiveTransport = transport ??
    (scheme.endsWith("s") ? "tcp" : "udp");
  return `${scheme}:${hostKey}:${port}:${effectiveTransport}`;
}

function ipv6Canonical(ip) {
  let rest = ip.toLowerCase();
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(rest);
  let tail = [];
  if (v4) {
    const n = v4.slice(1).map(Number);
    tail = [(n[0] << 8) | n[1], (n[2] << 8) | n[3]];
    rest = rest.slice(0, v4.index).replace(/:$/, "");
    if (rest === "") rest = "::";
  }
  const halves = rest.split("::");
  const parse = (h) => h === "" ? [] :
    h.split(":").map((g) => parseInt(g, 16));
  const head = parse(halves[0]);
  const last = halves.length === 2 ? parse(halves[1]) : [];
  const groups = halves.length === 2
    ? [...head,
       ...Array(8 - head.length - last.length - tail.length).fill(0),
       ...last, ...tail]
    : [...head, ...tail];
  return groups.map((g) => g.toString(16).padStart(4, "0")).join(":");
}

// B49-C + B90-B: >=32 trimmed chars, bounded, and no control
// characters or edge whitespace -- a secret copied with a
// trailing newline/space is read differently by coturn's
// config parser than by the HMAC here, so every credential
// minted under it would be unverifiable at the relay.
const secretOk = (secret) => typeof secret === "string" &&
  secret.length <= 1024 && secret.trim().length >= 32 &&
  secret === secret.trim() && !/[\u0000-\u001f\u007f]/.test(secret);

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
  // B90-B: grammar + canonical-duplicate refusal live in
  // iceServerUrlKey above (shared with validateIceServers).
  const urlKeys = Array.isArray(urls) ? urls.map(iceServerUrlKey) : [];
  check(Array.isArray(urls) && urls.length > 0 && urls.length <= 4 &&
    urlKeys.every((k) => k !== null) &&
    new Set(urlKeys).size === urls.length);
  check(secretOk(secret), "unavailable");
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
  // B90-B: secretOk parity with minting, and the expiry is
  // canonical decimal (no leading zero -- a spelling minting
  // never produces named the same expiry a second way).
  if (!secretOk(secret) || typeof username !== "string" ||
      !/^[1-9][0-9]{0,11}:[A-Za-z0-9_-]{1,64}$/.test(username) ||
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
