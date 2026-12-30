// B37-C WebRTC signaling hardening + TURN config contract.
//
// calls.mjs relays SDP/ICE as opaque base64url payloads (parties
// only, device-bound, bounded queue). Opaque relay means a malformed
// or hostile payload reaches the peer's WebRTC stack unexamined.
// This slice adds the validation layer the integrator runs BEFORE
// enqueueing a signal (and the client contract for what it may
// send), plus the TURN configuration contract around turn.mjs:
//
// - SDP: structural parse (RFC 4566 line grammar), DTLS-SRTP only
//   (a=fingerprint sha-256 required, a=crypto SDES refused), ICE
//   ufrag/pwd shape, a=setup role, m= sections limited to
//   audio/video/application with sane ports/protos, embedded ICE
//   candidates validated, no credential/URL-bearing lines, size and
//   line caps. Returns a summary (media kinds, fingerprint, ufrag,
//   setup) — never echoes the raw SDP into logs/results.
// - ICE candidates: full candidate grammar (foundation, component,
//   protocol, priority, address, port, typ, raddr/rport, tcptype,
//   generation, ufrag), address must be a real IP (no hostnames —
//   mDNS .local candidates are refused at this boundary until a
//   privacy policy decides otherwise), multicast/reserved refused,
//   optional policy to refuse private/loopback host candidates so
//   LAN addresses are not relayed to the peer.
// - Signal payload contract: base64url(JSON) exactly as calls.mjs
//   transports, decoded and validated per kind (offer/answer/ice),
//   with the offer/answer role binding left to calls.mjs.
// - TURN config contract: relay-required deployments must configure
//   at least one turn:/turns: URL (stun-only fails closed), secret
//   and TTL rules inherited from turn.mjs, credentials minted only
//   through turnCredentials(); static long-lived username/password
//   ICE entries are refused by validateIceServers().
//
// No media is handled and no NAT traversal is claimed: this is
// validation + config contract only, gated by b37_webrtc_hardening
// at the integrator (validators themselves are pure functions).
import { isIP } from "node:net";
import { NetworkFailure } from "./delivery.mjs";
import { turnCredentials, iceServerUrlKey } from "./turn.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
// B47-C: snapshot validator options once; only exact true
// allows private hosts (a truthy "false" previously did), and
// unreadable options fail pinned instead of crashing raw.
const privateHostAllowed = (options) => {
  if (options === undefined) return false;
  if (!options || typeof options !== "object" || Array.isArray(options))
    check(false);
  try { return options.allowPrivateHost === true; }
  catch { check(false); }
};

export const SDP_MAX_BYTES = 16384;
const FINGERPRINT = /^a=fingerprint:sha-256 ((?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2})$/;

// B38-C adversarial: the previous classifier matched only the
// canonical spellings ("::1", "fe8...", "fc/fd..."), so
// IPv4-mapped (::ffff:127.0.0.1, ::ffff:7f00:1), expanded
// (0:0:0:0:0:0:0:1) and benchmarking (198.18.0.0/15)
// addresses all classified "public" and bypassed the
// private-host / relay policy. Parse to numeric groups first.
function ipv4Class([a, b, c]) {
  if (a === 0 || a >= 240) return "reserved";
  if (a >= 224) return "multicast";
  if (a === 127) return "loopback";
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127))
    return "private";
  if ((a === 192 && b === 0 && c === 0) ||
      (a === 198 && (b === 18 || b === 19)))
    return "reserved"; // special-purpose / benchmarking
  // Documentation ranges (192.0.2.0/24, 198.51.100.0/24,
  // 203.0.113.0/24, 2001:db8::/32) stay "public": they are
  // this codebase's example-public fixture convention and
  // never route to a LAN peer.
  return "public";
}
function ipv6Groups(ip) {
  let rest = ip.toLowerCase();
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(rest);
  let tail = [];
  if (v4) {
    const n = v4.slice(1).map(Number);
    if (n.some((x) => x > 255)) return null;
    tail = [(n[0] << 8) | n[1], (n[2] << 8) | n[3]];
    rest = rest.slice(0, v4.index).replace(/:$/, "");
    if (rest === "") rest = "::";
  }
  const halves = rest.split("::");
  if (halves.length > 2) return null;
  const parse = (h) => h === "" ? [] :
    h.split(":").map((g) => /^[0-9a-f]{1,4}$/.test(g)
      ? parseInt(g, 16) : NaN);
  const head = parse(halves[0]);
  const last = halves.length === 2 ? parse(halves[1]) : [];
  if ([...head, ...last].some(Number.isNaN)) return null;
  const groups = halves.length === 2
    ? [...head,
       ...Array(8 - head.length - last.length - tail.length)
         .fill(0),
       ...last, ...tail]
    : [...head, ...tail];
  return groups.length === 8 ? groups : null;
}
function ipClass(ip) {
  const v = isIP(ip);
  if (!v) return null;
  if (v === 4) return ipv4Class(ip.split(".").map(Number));
  const g = ipv6Groups(ip);
  if (!g) return null;
  const isMapped = g.slice(0, 5).every((x) => x === 0) &&
    g[5] === 0xffff;
  const isCompat = g.slice(0, 6).every((x) => x === 0);
  if (isMapped || (isCompat && (g[6] !== 0 || g[7] > 1)))
    return ipv4Class([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255]);
  if (g.every((x) => x === 0)) return "reserved"; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1)
    return "loopback"; // ::1 in any spelling
  if ((g[0] & 0xff00) === 0xff00) return "multicast";
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xfe00) === 0xfc00 ||
      (g[0] & 0xffc0) === 0xfec0)
    return "private"; // link-local, unique-local, site-local
  if ((g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) ||
      (g[0] === 0x0064 && g[1] === 0xff9b))
    return "reserved"; // discard, NAT64 embed
  return "public";
}

// candidate: "candidate:<foundation> <component> <proto> <priority>
// <addr> <port> typ <type> [raddr <addr> rport <port>]
// [tcptype <t>] [generation <n>] [ufrag <u>] [network-id <n>] ..."
export function validateIceCandidate(candidate, options) {
  const allowPrivateHost = privateHostAllowed(options);
  check(typeof candidate === "string" && candidate.length >= 1 &&
    candidate.length <= 512 && !/[\r\n]/.test(candidate));
  const body = candidate.startsWith("a=") ? candidate.slice(2) : candidate;
  check(body.startsWith("candidate:"));
  const parts = body.slice("candidate:".length).trim().split(/\s+/);
  check(parts.length >= 8 && parts.length <= 24);
  const [foundation, component, proto, priority, address, port,
    typKw, type, ...rest] = parts;
  check(/^[A-Za-z0-9+/]{1,32}$/.test(foundation));
  check(component === "1" || component === "2");
  check(["udp", "tcp"].includes(proto.toLowerCase()));
  check(/^\d{1,10}$/.test(priority) &&
    Number(priority) <= 4294967295);
  const cls = ipClass(address);
  check(cls !== null && cls !== "multicast" && cls !== "reserved");
  check(/^\d{1,5}$/.test(port) && Number(port) >= 1 &&
    Number(port) <= 65535);
  check(typKw === "typ" &&
    ["host", "srflx", "prflx", "relay"].includes(type));
  if (type === "host" && !allowPrivateHost)
    check(cls === "public");
  // Reflexive/relay addresses are public by definition; a
  // private srflx/prflx is a LAN leak or a forged candidate.
  if (type !== "host") check(cls === "public");
  // Extension pairs: known keys only, each with a bounded value.
  check(rest.length % 2 === 0);
  const ext = {};
  for (let i = 0; i < rest.length; i += 2) {
    const [k, v] = [rest[i], rest[i + 1]];
    check(["raddr", "rport", "tcptype", "generation", "ufrag",
      "network-id", "network-cost"].includes(k) && !(k in ext) &&
      /^[A-Za-z0-9+/._-]{1,64}$/.test(v));
    ext[k] = v;
  }
  // B39-A adversarial: the related address was only checked
  // for multicast/reserved, so a relay/srflx candidate with
  // raddr 192.168.x.x (or a host candidate carrying a private
  // raddr extension) relayed the LAN address to the peer
  // verbatim past the private-host policy. raddr obeys the
  // same policy as the candidate address itself.
  if (ext.raddr !== undefined) {
    const rcls = ipClass(ext.raddr);
    check(rcls !== null && rcls !== "multicast" &&
      rcls !== "reserved");
    if (!allowPrivateHost) check(rcls === "public");
  }
  if (type === "srflx" || type === "prflx" || type === "relay") {
    check(ext.raddr !== undefined);
    check(ext.rport !== undefined && /^\d{1,5}$/.test(ext.rport) &&
      Number(ext.rport) >= 1 && Number(ext.rport) <= 65535);
  }
  if (proto.toLowerCase() === "tcp")
    check(["active", "passive", "so"].includes(ext.tcptype));
  if (ext.ufrag !== undefined)
    check(/^[A-Za-z0-9+/]{4,256}$/.test(ext.ufrag));
  return { foundation, component: Number(component),
    protocol: proto.toLowerCase(), type, addressClass: cls,
    port: Number(port), ufrag: ext.ufrag ?? null };
}

export function validateSdp(args = {}, options) {
  const allowPrivateHost = privateHostAllowed(options);
  let type, sdp;
  // B59-C: an array carrying type/sdp destructured like a
  // plain args object and validated (validateSignalPayload
  // decoded-object parity); arrays are shapeless.
  try {
    if (!args || typeof args !== "object" || Array.isArray(args))
      check(false);
    type = args.type; sdp = args.sdp;
  }
  catch { check(false); }
  check(["offer", "answer"].includes(type));
  check(typeof sdp === "string" && sdp.length >= 1 &&
    Buffer.byteLength(sdp) <= SDP_MAX_BYTES && !sdp.includes("\0"));
  const lines = sdp.split(/\r\n|\n/).filter((l) => l.length > 0);
  check(lines.length >= 5 && lines.length <= 256);
  // Every line is <type>=<value> with a single-letter RFC 4566 type;
  // free-form lines (header injection into a peer parser) refuse.
  check(lines.every((l) => /^[a-z]=[^\r\n]{0,1024}$/.test(l)));
  check(lines[0] === "v=0");
  // B89-A: i=/u=/e=/p=/b=/k=/r=/z= lines relayed free-form
  // identity (name/email/phone) verbatim; this protocol needs
  // only v/o/s/t/c/m/a. Session lines must precede the first
  // m-section (a t= inside a section parsed differently per
  // stack), and c= must name a real IP (a hostname c= passed
  // unexamined under allowPrivateHost).
  check(lines.every((l) => "vostcma".includes(l[0])));
  check(lines.filter((l) => l.startsWith("v=")).length === 1);
  const firstMedia = lines.findIndex((l) => l.startsWith("m="));
  check(firstMedia > 0);
  check(lines.every((l, i) =>
    !("ost".includes(l[0]) && i > firstMedia)));
  for (const l of lines.filter((x) => x.startsWith("c="))) {
    const c = /^c=IN IP([46]) (\S{1,64})$/.exec(l);
    check(c !== null && isIP(c[2]) === Number(c[1]));
  }
  // B89-A: unknown a= attributes were an unbounded free-form
  // channel to the peer, and ssrc cname/msid values could be
  // hostname/email-shaped identifiers. Allowlist the WebRTC
  // attribute set; identifier-bearing values are dotless
  // bounded tokens only.
  const ATTRS = new Set(["group", "msid-semantic", "mid",
    "ice-ufrag", "ice-pwd", "ice-options", "fingerprint",
    "setup", "rtcp-mux", "rtcp-rsize", "rtcp", "candidate",
    "end-of-candidates", "extmap", "rtpmap", "fmtp", "rtcp-fb",
    "ssrc", "ssrc-group", "msid", "sendrecv", "sendonly",
    "recvonly", "inactive", "sctp-port", "max-message-size",
    "bundle-only", "ptime", "maxptime", "rid", "simulcast"]);
  const TOKEN = "[A-Za-z0-9+/=_-]{1,128}";
  for (const l of lines.filter((x) => x.startsWith("a="))) {
    const name = /^a=([a-z0-9-]+)(?::|$)/.exec(l)?.[1];
    check(name !== undefined && ATTRS.has(name));
    if (name === "ssrc")
      check(new RegExp(`^a=ssrc:\\d{1,10} ` +
        `(?:cname|msid|mslabel|label):${TOKEN}(?: ${TOKEN})?$`).test(l));
    if (name === "ssrc-group")
      check(/^a=ssrc-group:(?:FID|FEC|FEC-FR|SIM)(?: \d{1,10}){1,8}$/
        .test(l));
    if (name === "msid")
      check(new RegExp(`^a=msid:${TOKEN}(?: ${TOKEN})?$`).test(l));
    if (name === "msid-semantic")
      check(new RegExp(`^a=msid-semantic: WMS(?: ${TOKEN}){0,8}$`)
        .test(l));
    if (name === "ice-options") {
      const opts = l.slice("a=ice-options:".length).split(" ");
      check(opts.length >= 1 && opts.length <= 4 &&
        opts.every((o) => ["trickle", "renomination"].includes(o)) &&
        new Set(opts).size === opts.length);
    }
    if (name === "extmap") {
      const e = /^a=extmap:(\d{1,3})(?:\/(?:sendonly|recvonly|sendrecv|inactive))? (urn:[A-Za-z0-9:._-]{1,128})(?: [A-Za-z0-9 =._-]{1,64})?$/
        .exec(l);
      check(e !== null && Number(e[1]) >= 1 && Number(e[1]) <= 255);
    }
    if (name === "rtpmap") {
      const r = /^a=rtpmap:(\d{1,3}) [A-Za-z0-9-]{1,32}\/(\d{1,6})(?:\/(\d{1,2}))?$/
        .exec(l);
      check(r !== null && Number(r[2]) >= 1 &&
        (r[3] === undefined ||
          (Number(r[3]) >= 1 && Number(r[3]) <= 8)));
    }
    if (name === "fmtp")
      check(/^a=fmtp:\d{1,3} [A-Za-z0-9][A-Za-z0-9 ;=,._+\/-]{0,255}$/
        .test(l));
    if (name === "rtcp-fb")
      check(/^a=rtcp-fb:(?:\d{1,3}|\*) [a-z0-9-]{1,32}(?: [A-Za-z0-9-]{1,32})?$/
        .test(l));
    if (name === "rtcp") {
      const r = /^a=rtcp:(\d{1,5})(?: IN IP[46] \S{1,64})?$/.exec(l);
      check(r !== null && Number(r[1]) >= 1 && Number(r[1]) <= 65535);
    }
    if (name === "ptime" || name === "maxptime")
      check(/^a=(?:max)?ptime:\d{1,4}$/.test(l));
    if (name === "rid")
      check(/^a=rid:[A-Za-z0-9_-]{1,16} (?:send|recv)(?: [A-Za-z0-9=;,_-]{1,128})?$/
        .test(l));
    if (name === "simulcast")
      check(/^a=simulcast:(?:send|recv) [A-Za-z0-9_,;~-]{1,128}$/
        .test(l));
    if (["sendrecv", "sendonly", "recvonly", "inactive",
        "rtcp-mux", "rtcp-rsize", "bundle-only",
        "end-of-candidates"].includes(name))
      check(l === `a=${name}`);
  }
  // B50-C: exactly one o=/s=/t= session line; duplicates made
  // the pinned origin/session ambiguous across parsers.
  check(lines.filter((l) => l.startsWith("o=")).length === 1 &&
    /^o=- \d{1,20} \d{1,20} IN IP[46] \S{1,64}$/
      .test(lines.find((l) => l.startsWith("o="))));
  check(lines.filter((l) => l === "s=-").length === 1 &&
    lines.filter((l) => l.startsWith("s=")).length === 1);
  check(lines.filter((l) => l.startsWith("t=")).length === 1 &&
    /^t=\d{1,20} \d{1,20}$/
      .test(lines.find((l) => l.startsWith("t="))));
  // DTLS-SRTP only: SDES keying and plaintext RTP profiles refuse.
  check(!lines.some((l) => l.startsWith("a=crypto:")));
  check(!lines.some((l) => /^m=\S+ \d+ RTP\/AVP( |$)/.test(l)));
  const fingerprints = lines.filter((l) => l.startsWith("a=fingerprint:"));
  check(fingerprints.length >= 1 &&
    fingerprints.every((l) => FINGERPRINT.test(l)));
  const ufrags = lines.filter((l) => l.startsWith("a=ice-ufrag:"));
  const pwds = lines.filter((l) => l.startsWith("a=ice-pwd:"));
  check(ufrags.length >= 1 && ufrags.every((l) =>
    /^a=ice-ufrag:[A-Za-z0-9+/]{4,256}$/.test(l)));
  check(pwds.length >= 1 && pwds.every((l) =>
    /^a=ice-pwd:[A-Za-z0-9+/]{22,256}$/.test(l)));
  const setups = lines.filter((l) => l.startsWith("a=setup:"));
  check(setups.length >= 1 && setups.every((l) =>
    ["a=setup:actpass", "a=setup:active", "a=setup:passive"]
      .includes(l)));
  // B38-C adversarial: distinct fingerprints/ufrags/pwds/setups
  // across m-sections made the returned summary (first value)
  // ambiguous -- the integrator could pin one DTLS identity
  // while another m-section used a different one. WebRTC
  // bundle shares one value; refuse ambiguity.
  for (const group of [fingerprints, ufrags, pwds, setups])
    check(new Set(group.map((l) => l.toLowerCase())).size === 1);
  // B38-C adversarial: c=/o= addresses were unexamined, so a
  // LAN address leaked there past the candidate policy.
  // Loopback/unspecified placeholders (Chrome o=127.0.0.1,
  // c=0.0.0.0) and public addresses pass; private/reserved/
  // multicast connection/origin addresses refuse unless the
  // caller explicitly allows private host candidates.
  // B39-A adversarial: the check covered only c=/o= lines,
  // so a=rtcp:9 IN IP4 192.168.x.x leaked the LAN address
  // the same way. Any IN IP4/IP6 address anywhere in the SDP
  // obeys the policy (placeholders still pass).
  if (!allowPrivateHost)
    for (const l of lines) {
      const m = /(?:^|[= ])IN IP[46] (\S+)/.exec(l) ??
        (l.startsWith("c=") ? [null, ""] : null);
      if (!m) continue;
      const cls = ipClass(m[1]);
      check(cls === "public" || cls === "loopback" ||
        m[1] === "0.0.0.0" || m[1] === "::");
    }
  if (type === "offer")
    check(setups.every((l) => l === "a=setup:actpass"));
  else // answer picks the DTLS role; actpass is offer-only
    check(setups.every((l) => l !== "a=setup:actpass"));
  // No URL/credential-bearing attributes reach the peer.
  check(!lines.some((l) =>
    /(?:https?|turns?|stuns?):|password|credential/i.test(l) &&
    !l.startsWith("a=ice-pwd:")));
  // B89-A: parse sections so attributes bind to their own
  // m-section. Previously proto was not bound to media kind
  // (application over RTP, audio over SCTP), formats were
  // unexamined (none/bogus/duplicate payload types), rtpmap/
  // fmtp could name PTs outside the section or redefine one,
  // conflicting directions and duplicate extmap ids were
  // ambiguous, sctp attributes sat on audio sections (or were
  // missing/duplicated on application), bundle-only rode a
  // live port, and embedded candidates could carry a ufrag
  // disagreeing with the SDP or an RTCP component despite
  // rtcp-mux. Media-scoped attributes at session level (and
  // group/msid-semantic inside a section) refuse likewise.
  const MEDIA_ATTRS = new Set(["mid", "rtcp-mux", "rtcp-rsize",
    "rtcp", "candidate", "end-of-candidates", "extmap",
    "rtpmap", "fmtp", "rtcp-fb", "ssrc", "ssrc-group", "msid",
    "sendrecv", "sendonly", "recvonly", "inactive",
    "sctp-port", "max-message-size", "bundle-only", "ptime",
    "maxptime", "rid", "simulcast"]);
  const sections = [];
  let section = null;
  for (const l of lines) {
    if (l.startsWith("m=")) {
      const m = /^m=(audio|video|application) (\d{1,5}) (\S{1,32})(?: (.*))?$/
        .exec(l);
      check(m !== null);
      // B50-C: port 0 is a disabled m-section; this protocol has
      // no renegotiation, so it is ambiguous, never a live section.
      check(Number(m[2]) >= 1 && Number(m[2]) <= 65535);
      const formats = m[4] === undefined ? [] : m[4].split(" ");
      if (m[1] === "application") {
        check(["UDP/DTLS/SCTP", "TCP/DTLS/SCTP"].includes(m[3]));
        check(formats.length === 1 &&
          formats[0] === "webrtc-datachannel");
      } else {
        check(["UDP/TLS/RTP/SAVPF", "TCP/TLS/RTP/SAVPF"]
          .includes(m[3]));
        check(formats.length >= 1 && formats.length <= 32 &&
          formats.every((f) => /^\d{1,3}$/.test(f) &&
            Number(f) <= 127) &&
          new Set(formats).size === formats.length);
      }
      section = { kind: m[1], formats, lines: [] };
      sections.push(section);
      continue;
    }
    if (section === null) {
      check(!l.startsWith("a=") ||
        !MEDIA_ATTRS.has(/^a=([a-z0-9-]+)/.exec(l)[1]));
      continue;
    }
    check(!l.startsWith("a=group:") &&
      !l.startsWith("a=msid-semantic:"));
    section.lines.push(l);
  }
  const media = sections.map((s) => s.kind);
  check(media.length >= 1 && media.length <= 8);
  check(lines.slice(0, firstMedia)
    .filter((l) => l.startsWith("c=")).length <= 1);
  const sdpUfrag = ufrags[0].slice("a=ice-ufrag:".length);
  let candidateCount = 0;
  for (const s of sections) {
    const has = (prefix) => s.lines.filter((l) => l.startsWith(prefix));
    check(has("c=").length <= 1);
    check(s.lines.filter((l) => ["a=sendrecv", "a=sendonly",
      "a=recvonly", "a=inactive"].includes(l)).length <= 1);
    check(has("a=rtcp-mux").length <= 1 &&
      has("a=rtcp-rsize").length <= 1);
    // bundle-only only has meaning on a port-0 section, which
    // B50-C already refuses; on a live port it is ambiguous.
    check(has("a=bundle-only").length === 0);
    const extIds = has("a=extmap:")
      .map((l) => /^a=extmap:(\d{1,3})/.exec(l)[1]);
    check(new Set(extIds).size === extIds.length);
    const rtpmapPts = has("a=rtpmap:")
      .map((l) => /^a=rtpmap:(\d{1,3}) /.exec(l)[1]);
    check(new Set(rtpmapPts).size === rtpmapPts.length &&
      rtpmapPts.every((pt) => s.formats.includes(pt)));
    for (const l of [...has("a=fmtp:")])
      check(s.formats.includes(/^a=fmtp:(\d{1,3}) /.exec(l)[1]));
    for (const l of has("a=rtcp-fb:")) {
      const pt = /^a=rtcp-fb:(\d{1,3}|\*) /.exec(l)[1];
      check(pt === "*" || s.formats.includes(pt));
    }
    const sctpPorts = has("a=sctp-port:");
    const maxMsg = has("a=max-message-size:");
    if (s.kind === "application") {
      check(sctpPorts.length === 1 &&
        /^a=sctp-port:\d{1,5}$/.test(sctpPorts[0]) &&
        Number(sctpPorts[0].slice(12)) >= 1 &&
        Number(sctpPorts[0].slice(12)) <= 65535);
      check(maxMsg.length <= 1 &&
        (maxMsg.length === 0 ||
          (/^a=max-message-size:\d{1,7}$/.test(maxMsg[0]) &&
            Number(maxMsg[0].slice(19)) <= 262144)));
    } else check(sctpPorts.length === 0 && maxMsg.length === 0);
    const eocAt = s.lines.indexOf("a=end-of-candidates");
    check(has("a=end-of-candidates").length <= 1);
    for (const [i, l] of s.lines.entries()) {
      if (!l.startsWith("a=candidate:")) continue;
      candidateCount++;
      check(eocAt === -1 || i < eocAt);
      const cand = validateIceCandidate(l, { allowPrivateHost });
      check(cand.ufrag === null || cand.ufrag === sdpUfrag);
      if (has("a=rtcp-mux").length === 1)
        check(cand.component === 1);
    }
  }
  check(candidateCount <= 64);
  const candidates = lines.filter((l) => l.startsWith("a=candidate:"));
  // B50-C: exactly one unique bounded mid per m-section, and a
  // BUNDLE group may only name mids that exist; duplicates /
  // phantom mids made section identity ambiguous to the peer.
  // B89-A: at most one group line, naming every mid exactly
  // once (a subset left the other sections' transport
  // ambiguous under the single pinned ufrag/fingerprint).
  const mids = lines.filter((l) => l.startsWith("a=mid:"))
    .map((l) => l.slice("a=mid:".length));
  check(mids.length === media.length &&
    mids.every((mid) => /^[A-Za-z0-9_-]{1,64}$/.test(mid)) &&
    new Set(mids).size === mids.length);
  const groups = lines.filter((x) => x.startsWith("a=group:"));
  check(groups.length <= 1);
  for (const l of groups) {
    const g = /^a=group:BUNDLE((?: [A-Za-z0-9_-]{1,64}){1,8})$/.exec(l);
    check(g !== null);
    const named = g[1].trim().split(" ");
    check(named.length === mids.length &&
      named.every((mid) => mids.includes(mid)));
  }
  return { type, media,
    fingerprint: FINGERPRINT.exec(fingerprints[0])[1].toUpperCase(),
    iceUfrag: ufrags[0].slice("a=ice-ufrag:".length),
    setup: setups[0].slice("a=setup:".length),
    candidateCount: candidates.length };
}

// calls.mjs transport contract: payload is base64url(JSON).
// offer/answer: {type, sdp}; ice: {candidate, sdpMid, sdpMLineIndex}
// or end-of-candidates {candidate: null} / {candidate: ""}.
export function validateSignalPayload(kind, payload, options = {}) {
  check(["offer", "answer", "ice"].includes(kind));
  check(typeof payload === "string" && payload.length >= 1 &&
    payload.length <= 16384 && /^[A-Za-z0-9_-]+$/.test(payload));
  let decoded;
  try {
    decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch { check(false); }
  check(decoded && typeof decoded === "object" && !Array.isArray(decoded));
  if (kind === "ice") {
    check(Object.keys(decoded).every((k) =>
      ["candidate", "sdpMid", "sdpMLineIndex", "usernameFragment"]
        .includes(k)));
    // B50-C: metadata validated on BOTH arms (end-of-candidates
    // previously bypassed it) and usernameFragment bounded to
    // the ICE ufrag shape; it was any JSON value of any size.
    // B89-A: empty sdpMid named no section (mids are 1..64).
    check(decoded.sdpMid === undefined || decoded.sdpMid === null ||
      (typeof decoded.sdpMid === "string" &&
        decoded.sdpMid.length >= 1 && decoded.sdpMid.length <= 64));
    check(decoded.sdpMLineIndex === undefined ||
      decoded.sdpMLineIndex === null ||
      (Number.isInteger(decoded.sdpMLineIndex) &&
        decoded.sdpMLineIndex >= 0 && decoded.sdpMLineIndex <= 16));
    check(decoded.usernameFragment === undefined ||
      decoded.usernameFragment === null ||
      (typeof decoded.usernameFragment === "string" &&
        /^[A-Za-z0-9+/]{4,256}$/.test(decoded.usernameFragment)));
    if (decoded.candidate === null || decoded.candidate === "")
      return { kind, endOfCandidates: true,
        usernameFragment: decoded.usernameFragment ?? null };
    // B89-A: the JSON transport carries the raw candidate; an
    // "a=candidate:" SDP-line spelling is a different grammar
    // for the peer's addIceCandidate, and a usernameFragment
    // disagreeing with the candidate's own ufrag is ambiguous.
    check(typeof decoded.candidate === "string" &&
      decoded.candidate.startsWith("candidate:"));
    const summary = validateIceCandidate(decoded.candidate, options);
    check(decoded.usernameFragment === undefined ||
      decoded.usernameFragment === null || summary.ufrag === null ||
      decoded.usernameFragment === summary.ufrag);
    return { kind, endOfCandidates: false, candidate: summary,
      usernameFragment: decoded.usernameFragment ?? null };
  }
  check(decoded.type === kind &&
    Object.keys(decoded).every((k) => ["type", "sdp"].includes(k)));
  return { kind, sdp: validateSdp(decoded, options) };
}

// TURN config contract. relayRequired (default true for 1:1 calls
// behind carrier NAT): at least one turn:/turns: URL is mandatory;
// stun-only config fails closed instead of silently degrading to
// host/srflx-only connectivity. Credentials come only from
// turn.mjs short-lived HMAC minting.
export function turnConfigContract(args = {}) {
  // B47-C: snapshot args + urls once; the urls relay-checked
  // are the urls minted (a flipping element getter previously
  // minted stun-only under relayRequired). Only exact false
  // disables the relay requirement.
  if (!args || typeof args !== "object" || Array.isArray(args))
    check(false, "unavailable");
  let enabled, urls, secret, accountId, ttlSeconds, relayRequired, now;
  try {
    enabled = args.enabled;
    // B56-C: urls read exactly once (turn.mjs parity).
    const urlsOpt = args.urls;
    urls = Array.isArray(urlsOpt) ? [...urlsOpt] : urlsOpt;
    secret = args.secret; accountId = args.accountId;
    ttlSeconds = args.ttlSeconds;
    if (ttlSeconds === undefined) ttlSeconds = 600;
    relayRequired = args.relayRequired !== false;
    now = args.now; if (now === undefined) now = Date.now();
  } catch { check(false, "unavailable"); }
  check(enabled === true, "unavailable");
  check(Array.isArray(urls) && urls.length >= 1 && urls.length <= 4 &&
    urls.every((u) => typeof u === "string"));
  if (relayRequired)
    check(urls.some((u) => u.startsWith("turn:") ||
      u.startsWith("turns:")), "unavailable");
  // turnCredentials validates URL grammar/host/port, secret length,
  // account id, TTL 60..600 and clock; failures propagate fail-closed.
  const minted = turnCredentials({ urls, secret, accountId,
    ttlSeconds, now });
  return { iceServers: minted.iceServers, expiresAt: minted.expiresAt,
    relayRequired,
    credentialTtlSeconds: ttlSeconds,
    // Deployment must also deny private relay ranges in coturn and
    // rate-limit minting behind call-party authorization (turn.mjs).
    deploymentRequirements: Object.freeze([
      "coturn deny private/loopback relay ranges",
      "mint only for authorized call parties, rate-limited",
      "secret from secret management, never committed",
    ]) };
}

// Validate an ICE server list about to be handed to a client:
// short-lived TURN entries only (username is <expiry>:<opaque> per
// turn.mjs), no static credentials, bounded entries/urls.
export function validateIceServers(iceServers, options = {}) {
  // B47-C: snapshot list, options and each entry once; the
  // username/credential validated are never re-read.
  let now, entries;
  try {
    // B59-C: array/null options carrying now validated like
    // plain options (privateHostAllowed parity missed here).
    if (options !== undefined &&
        (!options || typeof options !== "object" ||
         Array.isArray(options))) check(false);
    now = options?.now; if (now === undefined) now = Date.now();
    entries = Array.isArray(iceServers) ? [...iceServers] : iceServers;
  } catch { check(false); }
  check(Array.isArray(entries) && entries.length >= 1 &&
    entries.length <= 8 && Number.isSafeInteger(now));
  // B90-B: canonical url identity across the whole list --
  // duplicates within or across entries (any spelling) refuse.
  const seenUrlKeys = new Set();
  for (const entry of entries) {
    check(entry && typeof entry === "object" && !Array.isArray(entry));
    let urls, username, credential;
    try {
      // B90-B: no smuggled entry fields (e.g. credentialType
      // changing client credential semantics) ride to clients.
      check(Object.keys(entry).every((k) =>
        ["urls", "username", "credential"].includes(k)));
      // B56-C: entry urls read exactly once (turn parity).
      const urlsOpt = entry.urls;
      urls = Array.isArray(urlsOpt) ? [...urlsOpt] : [urlsOpt];
      username = entry.username; credential = entry.credential;
    } catch (e) {
      if (e instanceof NetworkFailure) throw e;
      check(false);
    }
    // B90-B: the mint grammar, not just the scheme prefix --
    // bare "turn:", garbage hosts, out-of-range ports and
    // query-smuggled urls minting refuses were blessed here.
    const urlKeys = urls.map(iceServerUrlKey);
    check(urls.length >= 1 && urls.length <= 4 &&
      urlKeys.every((k) => k !== null && !seenUrlKeys.has(k)) &&
      new Set(urlKeys).size === urls.length);
    for (const k of urlKeys) seenUrlKeys.add(k);
    const isTurn = urls.some((u) => u.startsWith("turn:") ||
      u.startsWith("turns:"));
    if (isTurn) {
      // B50-C: credential bounded + token charset (turn.mjs
      // mints 28-char base64); CRLF/oversized values previously
      // reached the client verbatim.
      check(typeof username === "string" &&
        typeof credential === "string" &&
        /^[A-Za-z0-9+/=_-]{16,256}$/.test(credential));
      // B90-B: canonical expiry, no leading zero (turn parity).
      const m = /^([1-9][0-9]{0,11}):[A-Za-z0-9_-]{1,64}$/
        .exec(username);
      check(m !== null, "unavailable"); // static username = long-lived cred
      const expiryMs = Number(m[1]) * 1000;
      check(expiryMs > now && expiryMs <= now + 3600_000, "unavailable");
    } else {
      check(username === undefined && credential === undefined);
    }
  }
  return { ok: true, entries: entries.length };
}
