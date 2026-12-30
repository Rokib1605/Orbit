// P01 trusted-proxy source attribution (synthetic hardening;
// wired flag-off/default-safe: config.mjs ADDA_TRUSTED_PROXIES
// empty = trust nobody, http.mjs ceremony source).
//
// Problem (P01-ENROLLMENT-TRANSPORT.md): behind the TLS edge the
// socket address is the proxy's loopback, so per-source ceremony
// caps (10 pending, 60/min/class in http.mjs/enrollment.mjs)
// collapse into one shared bucket one attacker can exhaust.
//
// Design: accept X-Forwarded-For ONLY when the immediate socket
// peer is a configured trusted proxy. From any other peer every
// forwarded header is ignored (never trusted, never logged as
// source), so a client that can reach the app directly -- or a
// client whose XFF the edge failed to strip -- cannot spoof its
// bucket. This is the ONLY forwarded header honoured: Forwarded
// (RFC 7239), X-Real-IP and friends are ignored entirely, so two
// headers can never disagree about the source. The edge contract
// is therefore: terminate TLS, append the real client IP to
// X-Forwarded-For (or replace the header with it), connect to the
// app from an address in the trusted set.
//
// Chain rule (standard right-to-left walk): entries are
// "client, proxy1, proxy2" as appended. Starting from the
// rightmost entry, skip entries that are themselves trusted
// proxies; the first untrusted entry is the client as seen by the
// outermost trusted proxy. Anything left of it is client-asserted
// and ignored, so a spoofed prefix cannot move the bucket even
// when the edge appends instead of stripping.
//
// Fail-closed choices: a malformed entry anywhere in the chain,
// an over-long chain, or a missing/empty header falls back to the
// socket peer (the shared proxy bucket) -- never to a partially
// parsed, attacker-influenced value. Bad trusted-proxy CONFIG
// throws at startup instead of silently trusting nobody/everybody.
//
// Caveat to record at wiring time: if the trusted set is loopback
// (same-host edge), any local process can assert XFF. That is
// acceptable only while local processes are trusted and the app
// stays loopback-only; it is not a boundary against local code.
import { isIP } from "node:net";

const MAX_CHAIN = 8; // client + up to 7 proxy hops; more = malformed

// Canonical form for comparison and as the source key handed to
// enrollment/http buckets (plain IP, <=45 chars, inside the
// 128-char source cap in enrollment.mjs). Returns null if invalid.
// IPv4-mapped IPv6 (::ffff:127.0.0.1, as Node reports dual-stack
// peers) collapses to the IPv4 form so config, peer and chain
// entries compare equal regardless of which form each used.
// Zone ids (fe80::1%eth0) are refused: a forwarded entry carrying
// one is not a routable client identity, and config must not
// silently mean "this interface only".
export function normalizeIp(value) {
  if (typeof value !== "string") return null;
  const ip = value.trim().toLowerCase();
  if (!ip || ip.includes("%") || ip.length > 45) return null;
  const kind = isIP(ip);
  if (kind === 4) return ip;
  if (kind !== 6) return null;
  // AUTONOMOUS-B adversarial: the previous form returned the
  // textual IPv6 unchanged, so one client aliased into many
  // source buckets (2001:db8::1 vs 2001:0db8:0:...:0001 vs
  // ::ffff:7f00:1 for 127.0.0.1) and evaded the per-source
  // ceremony caps; a trusted peer in long form (0:...:1) also
  // failed to match config "::1". Canonicalise to RFC 5952
  // compressed form; IPv4-mapped (dotted or hex) collapses to v4.
  let body = ip;
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(body);
  if (dotted) {
    if (isIP(dotted[1]) !== 4) return null;
    const [a, b, c, d] = dotted[1].split(".").map(Number);
    body = body.slice(0, -dotted[1].length) +
      ((a << 8) | b).toString(16) + ":" + ((c << 8) | d).toString(16);
  }
  const halves = body.split("::");
  if (halves.length > 2) return null;
  const parse = (s) => s === "" ? [] : s.split(":").map((g) => {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    return parseInt(g, 16);
  });
  const left = parse(halves[0]);
  const right = halves.length === 2 ? parse(halves[1]) : [];
  if (left.includes(null) || right.includes(null)) return null;
  const groups = halves.length === 2
    ? [...left, ...Array(8 - left.length - right.length).fill(0), ...right]
    : left;
  if (groups.length !== 8) return null;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff)
    return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8,
      groups[7] & 255].join(".");
  // B31-B BA1: the deprecated IPv4-compatible form (::127.0.0.1,
  // ::7f00:1) did not collapse, so one client aliased into two
  // source buckets. Collapse it like the mapped form; :: and
  // ::1 are not compatible hosts and stay IPv6.
  if (groups.slice(0, 6).every((g) => g === 0) &&
      !(groups[6] === 0 && groups[7] <= 1))
    return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8,
      groups[7] & 255].join(".");
  let best = -1, bestLen = 0;
  for (let i = 0; i < 8;) {
    if (groups[i] !== 0) { i++; continue; }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLen) { best = i; bestLen = j - i; }
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (bestLen < 2) return hex.join(":");
  return hex.slice(0, best).join(":") + "::" +
    hex.slice(best + bestLen).join(":");
}

// B96-A bind classification on a normalizeIp() canonical form,
// shared by config.mjs (ADDA_BIND_HOST validation) and http.mjs
// (defence-in-depth at listen time) so the two can never drift.
// Only loopback and RFC1918/ULA private literals are ever
// bindable: wildcard (0.0.0.0/::), public, link-local (incl.
// the cloud-metadata range), CGNAT, multicast, documentation
// and reserved addresses classify null in every mode, so a
// container bridge bind can never become a public bind by
// configuration alone. Callers require an IP literal first:
// a hostname's resolution is not a bind guarantee.
export function bindAddressClass(ip) {
  if (!ip || typeof ip !== "string") return null;
  if (ip.includes(":")) {
    if (ip === "::1") return "loopback";
    return /^f[cd][0-9a-f]{2}:/.test(ip) ? "private" : null;
  }
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const [a, b] = parts.map(Number);
  if (a === 127) return "loopback";
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168))
    return "private";
  return null;
}

// Parse operator config (proposed env: ADDA_TRUSTED_PROXIES,
// comma-separated IPs, e.g. "127.0.0.1,::1"). Empty/absent means
// trust nobody -- the current overlay behaviour. Any invalid
// entry throws: a typo must fail startup, not silently widen or
// narrow trust. CIDR ranges are deliberately unsupported; list
// exact proxy addresses (the edge is one known host).
export function parseTrustedProxies(config) {
  // B35-C BE5: the entry list was unbounded -- a 20k-entry
  // array/string/Set was normalised whole and retained as the
  // trust set. The edge is one known host (above); 64 exact
  // addresses is generous headroom, and the raw string is
  // bounded before split work on operator input.
  if (config instanceof Set && config.size > 64)
    throw new TypeError("trusted_proxies_config_invalid");
  if (Array.isArray(config) && config.length > 64)
    throw new TypeError("trusted_proxies_config_invalid");
  if (typeof config === "string" && config.length > 8192)
    throw new TypeError("trusted_proxies_config_invalid");
  const entries = Array.isArray(config) || config instanceof Set
    ? [...config]
    : typeof config === "string"
      ? config.split(",").map((s) => s.trim()).filter(Boolean)
      : config == null
        ? []
        : null;
  if (!entries || entries.length > 64)
    throw new TypeError("trusted_proxies_config_invalid");
  const trusted = new Set();
  for (const entry of entries) {
    const ip = normalizeIp(entry);
    if (!ip) throw new TypeError("trusted_proxies_config_invalid");
    trusted.add(ip);
  }
  return trusted;
}

// Longest legitimate chain: MAX_CHAIN entries of <=45 chars
// plus commas/spaces. Anything longer is malformed, and the
// bound runs before any join/split work on attacker input.
const MAX_XFF_LENGTH = 512;
function headerValue(headers, name) {
  if (!headers || typeof headers !== "object") return undefined;
  // Node lower-cases incoming header names and comma-joins repeats
  // for x-forwarded-for; accept a raw array the same way, and a
  // case-variant key from non-Node callers, but nothing else.
  // Returns undefined (absent), a string, or null (present but
  // malformed/over-long: B33-B BC5, the array join coerced every
  // element -- a throwing toString escaped attributeSource --
  // and an over-long string was split in full before the chain
  // cap ran).
  let value = headers[name];
  if (value === undefined)
    for (const key of Object.keys(headers))
      if (key.toLowerCase() === name) { value = headers[key]; break; }
  if (Array.isArray(value)) {
    if (value.length > MAX_CHAIN ||
        value.some((v) => typeof v !== "string") ||
        value.reduce((n, v) => n + v.length, 0) > MAX_XFF_LENGTH)
      return null;
    value = value.join(",");
  }
  if (typeof value !== "string") return undefined;
  return value.length > MAX_XFF_LENGTH ? null : value;
}

// attributeSource({remoteAddress, headers}, trustedProxies)
//   -> {source, via: "socket"|"forwarded", forwardedIgnored}
// `source` is the bucket key for ceremony caps/throttles.
// `forwardedIgnored` is true when a forwarded header was present
// but not honoured (untrusted peer or malformed chain) -- a
// metrics signal only; never log the header value itself.
export function attributeSource(request, trustedProxies) {
  const trusted = trustedProxies instanceof Set
    ? trustedProxies
    : parseTrustedProxies(trustedProxies);
  const peer = normalizeIp(request?.remoteAddress) ?? "unknown";
  const xff = headerValue(request?.headers, "x-forwarded-for");
  const present = xff === null ||
    (xff !== undefined && xff.trim() !== "");
  if (!present || xff === null || peer === "unknown" || !trusted.has(peer))
    return { source: peer, via: "socket", forwardedIgnored: present };

  const entries = xff.split(",").map((s) => s.trim());
  if (entries.length > MAX_CHAIN || entries.some((e) => !e))
    return { source: peer, via: "socket", forwardedIgnored: true };
  const chain = entries.map(normalizeIp);
  // One malformed entry ("unknown", "1.2.3.4:80", "[::1]",
  // leading-zero IPv4, junk) poisons the whole header: which
  // entries the trusted edge actually appended is then unknowable.
  if (chain.some((ip) => !ip))
    return { source: peer, via: "socket", forwardedIgnored: true };

  for (let i = chain.length - 1; i >= 0; i--)
    if (!trusted.has(chain[i]))
      return { source: chain[i], via: "forwarded", forwardedIgnored: false };
  // Every entry is a trusted proxy: the leftmost is the origin the
  // first trusted proxy asserted (e.g. edge replaced the header
  // with a single proxy-side address). Still edge-asserted, so use
  // it rather than collapsing to the shared bucket.
  return { source: chain[0], via: "forwarded", forwardedIgnored: false };
}

// Copy of headers with every forwarded-identity header removed,
// for any downstream consumer/logging that must not see (or be
// tempted to trust) client-supplied values. The socket peer and
// attributeSource() above are the only source of truth.
const FORWARDED_HEADERS = new Set([
  "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto",
  "x-forwarded-port", "forwarded", "x-real-ip", "x-client-ip",
  "cf-connecting-ip", "true-client-ip",
]);
export function stripForwardedHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== "object") return out;
  for (const [key, value] of Object.entries(headers)) {
    // B24-B AT2: underscore/whitespace variants ("x_forwarded_for",
    // "x-forwarded-for ") survived stripping, while downstream
    // proxies/frameworks normalise "_" to "-" and trim names --
    // the client-asserted identity reached the consumer anyway.
    if (FORWARDED_HEADERS.has(
      key.trim().toLowerCase().replaceAll("_", "-"))) continue;
    // B23-B AS6: a "__proto__" header name assigned through
    // out[key]=value replaced the returned object's prototype
    // with attacker-shaped data (out.polluted read back, the
    // entry itself vanished from keys). Define it as ordinary
    // data, like log-redaction does for object keys.
    if (key === "__proto__")
      Object.defineProperty(out, key,
        { value, enumerable: true, writable: true, configurable: true });
    else out[key] = value;
  }
  return out;
}
