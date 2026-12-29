// MB06 staging configuration validation. Fail closed: a staging or
// production process must refuse to start on missing/weak config
// instead of silently falling back to lab defaults. Secrets are
// validated for presence/shape only and never logged or returned.
import { domainToASCII, domainToUnicode } from "node:url";
import { schemaVersion } from "./database.mjs";
import { parseFlags, PROTOTYPE_FEATURES } from "./flags.mjs";
import { parseTrustedProxies } from "./source-attribution.mjs";
import { redactForLog } from "./log-redaction.mjs";

// REV-12 adversarial: hostname checks must see through the
// aliases resolvers/libpq accept but a literal set misses:
// case (postgres: is a non-special scheme, hostname is NOT
// lowercased), trailing dot ("localhost.", "x.invalid."),
// "*.localhost" (loopback by RFC 6761), inet_aton numeric
// forms ("0x7f000001", "2130706433", "0177.0.0.1", "127.1"),
// the whole 127/8 and 0/8 ranges, and IPv4-mapped ::ffff:7f00:1.
function normalizedHost(hostname) {
  let host = String(hostname ?? "");
  // REV-13 adversarial: pg-connection-string percent-decodes
  // postgres: hostnames ("%6cocalhost" connects to localhost,
  // "127%2e0%2e0%2e1" to 127.0.0.1) while URL keeps them encoded
  // (non-special scheme); classify the decoded host pg will use.
  try { host = decodeURIComponent(host); } catch { /* raw: pg refuses */ }
  host = host.replace(/[\t\r\n]/g, "").trim()
    .replace(/^\[(.*)\]$/, "$1");
  // REV-14 adversarial: postgres: is non-special, so URL keeps
  // unicode hosts raw while the resolver IDNA-normalizes them
  // ("ｌocalhost" and "127。0。0。1" both resolve to loopback,
  // verified with dns.lookup). Classify the ASCII form. IP
  // literals and socket paths yield "" and keep the raw host.
  const ascii = domainToASCII(host);
  if (ascii) host = ascii;
  return host.toLowerCase().replace(/\.$/, "");
}
function numericIpv4FirstOctet(host) {
  if (!/^[0-9a-fx.]+$/i.test(host)) return null;
  const parts = host.split(".");
  if (parts.length > 4 || parts.some((p) => p === "")) return null;
  const nums = [];
  for (const p of parts) {
    let n;
    if (/^0x[0-9a-f]+$/i.test(p)) n = parseInt(p, 16);
    else if (/^0[0-7]+$/.test(p)) n = parseInt(p, 8);
    else if (/^\d+$/.test(p)) n = Number(p);
    else return null;
    if (!Number.isSafeInteger(n) || n < 0) return null;
    nums.push(n);
  }
  const lastMax = [2 ** 32, 2 ** 24, 2 ** 16, 256][parts.length - 1];
  if (nums.at(-1) >= lastMax || nums.slice(0, -1).some((n) => n > 255))
    return null;
  let addr = nums.at(-1);
  nums.slice(0, -1).forEach((n, i) => { addr += n * 2 ** (8 * (3 - i)); });
  return Math.floor(addr / 2 ** 24);
}
function isLocalHostname(hostname) {
  const host = normalizedHost(hostname);
  // REV-13: "::" (unspecified, connects to loopback like
  // 0.0.0.0), IPv4-mapped/compatible forms whose first octet is
  // 0/127 ("::ffff:0:1" = 0.0.0.1, "::7f00:1" = 127.0.0.1; URL
  // canonicalizes both), and /etc/hosts loopback aliases
  // (localhost.localdomain, ip6-*, broadcasthost) were accepted
  // as remote/real hosts in production.
  // REV-14 adversarial: a percent-encoded unix-socket directory
  // ("%2Fvar%2Frun%2Fpostgresql") decoded to a host starting
  // with "/" — pg treats it as a domain socket (isDomainSocket)
  // on this machine, yet it passed production as a "remote"
  // host with the TLS ack. A socket path is local by definition.
  if (host.startsWith("/") ||
      host === "localhost" || host.endsWith(".localhost") ||
      host === "localhost.localdomain" ||
      host.endsWith(".localhost.localdomain") ||
      host === "ip6-localhost" || host === "ip6-loopback" ||
      host === "broadcasthost" ||
      host === "::" || host === "::1" ||
      host.startsWith("::ffff:127.") || host.startsWith("::127."))
    return true;
  const v6 = /^::(?:ffff:)?([0-9a-f]{1,4}):[0-9a-f]{1,4}$/.exec(host);
  if (v6) {
    const first = parseInt(v6[1], 16) >> 8;
    if (first === 127 || first === 0) return true;
  }
  const first = numericIpv4FirstOctet(host);
  return first === 127 || first === 0;
}
// B68-B: hyphenated/generic template labels
// ("your-own-domain", "my-domain", "mydomain",
// "placeholder-domain", "domain", "hostname") passed
// as real provider hosts; only whole labels
// yourdomain/placeholder/example were refused. A
// "my-<app>" subdomain of a real domain stays allowed:
// only my-<domain/site/host/server/company> is the
// template shape.
function isTemplateHostLabel(label) {
  return ["example", "yourdomain", "your-domain",
      "yoursite", "your-site", "placeholder", "domain",
      "hostname", "mydomain", "mysite", "yourcompany",
      "mycompany", "myhost", "myserver", "yourhost",
      "yourserver"].includes(label) ||
    /^your-[a-z0-9-]+$/.test(label) ||
    /^my-(domain|site|host|server|company)$/.test(label) ||
    /^(placeholder|example|sample)-[a-z0-9-]+$/
      .test(label);
}
function isPlaceholderHostname(hostname) {
  const host = normalizedHost(hostname);
  // SEC-02 G1/G1c: the staging template's example.com hosts (and
  // example.net/.org, RFC 2606) plus the reserved .example/.test
  // TLDs are placeholders exactly like .invalid. Before this, an
  // unedited template validated in staging+ADDA_IDP and in
  // production once only DATABASE_URL was added. Callers scope
  // this to production, deployed+ADDA_IDP, and the deployed
  // App Links host, so disposable staging without a named IdP
  // keeps its synthetic .invalid/example.com fixtures.
  // B66-A: reserved/special-use TLDs (.local mDNS,
  // .internal, .onion, .home/.lan/.corp/.intranet
  // private naming, .alt, .arpa infrastructure) are
  // not real provider/App-Link hosts either: a phone
  // cannot resolve them as a public IdP or verified
  // App Link, so they only failed later (B65-B
  // canonical-host class). Callers scope this to
  // issuer/redirect/App-Link only; a private database
  // host (db.internal) is untouched.
  // B67-A: example under a ccTLD second-level domain
  // (example.co.uk, example.com.au) is reserved like
  // example.com; non-DNS naming TLDs (.bit/.eth) and
  // .private are not public provider/App-Link hosts.
  const labels = host.split(".");
  const exampleCcSld = labels.length >= 3 &&
    labels.at(-3) === "example" &&
    ["co", "org", "com", "net", "ac"].includes(labels.at(-2)) &&
    /^[a-z]{2}$/.test(labels.at(-1));
  if (exampleCcSld) return true;
  // B67-B: template labels anywhere in the host
  // ("auth.yourdomain.com", "id.placeholder.com",
  // "id.example.co.uk", "example.<real-domain>") and a
  // bare public suffix ("co.uk", "github.io",
  // "appspot.com" — no registrable domain to own, so no
  // IdP/App-Link registration can exist there as
  // written) passed as real provider hosts.
  if (labels.some(isTemplateHostLabel)) return true;
  if (["co.uk", "org.uk", "ac.uk", "com.au", "net.au",
      "org.au", "co.nz", "com.bd", "net.bd", "org.bd",
      "co.in", "com.br", "com.cn", "com.tw", "co.jp",
      "co.kr", "github.io", "gitlab.io", "appspot.com",
      "herokuapp.com", "netlify.app", "vercel.app",
      "firebaseapp.com", "web.app", "pages.dev",
      "workers.dev", "s3.amazonaws.com",
      "azurewebsites.net", "cloudfront.net",
      // B68-B: more bare public suffixes (ccSLDs and
      // platform suffixes with no registrable domain
      // to own as written).
      "gov.au", "edu.au", "gov.bd", "edu.bd", "ac.bd",
      "info.bd", "co.za", "org.za", "com.sg", "com.hk",
      "com.mx", "com.ar", "co.il", "com.tr", "com.pl",
      "co.th", "com.vn", "com.ph", "com.my", "com.pk",
      "com.np", "com.lk", "com.eg", "com.sa", "com.ua",
      "co.id", "com.co", "com.pe", "com.ve", "run.app",
      "fly.dev", "onrender.com", "railway.app",
      "deno.dev", "surge.sh", "bitbucket.io",
      "readthedocs.io", "blob.core.windows.net",
      "cloudfunctions.net"].includes(host))
    return true;
  return host === "invalid" || host.endsWith(".invalid") ||
    host === "example" || host.endsWith(".example") ||
    host === "test" || host.endsWith(".test") ||
    ["local", "internal", "onion", "home", "lan",
      "corp", "intranet", "alt", "arpa", "localdomain",
      "bit", "eth", "private",
      // B68-B: non-DNS naming TLDs (OpenNIC/Handshake/
      // Unstoppable-style) are not public provider or
      // App-Link hosts either.
      "crypto", "exit", "bbs", "chan", "libre", "neo",
      "oz", "pirate", "root", "null", "oss", "geek",
      "glue", "gopher", "indy", "micro", "parody",
      "fur", "coin", "emc", "bazar", "zil", "wallet",
      "nft", "dao", "cyb", "frl", "uu", "dyn"].some(
      (tld) => host === tld || host.endsWith("." + tld)) ||
    ["example.com", "example.net", "example.org"].some(
      (d) => host === d || host.endsWith("." + d));
}
// B67-B: DATABASE_URL host placeholder scope is
// narrower than the provider-host rule above: a
// private database host (db.internal, db.local) is
// legitimate, but an RFC2606/template host
// (db.example.com, db.invalid, db.example.co.uk) can
// never be the production database. Callers scope to
// production / named-IdP staging, so disposable
// staging synthetic fixtures keep working.
function isPlaceholderDbHostname(hostname) {
  const host = normalizedHost(hostname);
  const labels = host.split(".");
  // B68-A/B: a bare public suffix (github.io, co.uk,
  // run.app -- no registrable domain to own), non-DNS
  // naming TLDs (.onion/.bit/.eth/.crypto/...) and
  // hyphenated/generic template labels (B68-B shared
  // predicate) passed as the production database
  // host. Private naming (db.internal/db.local)
  // stays legitimate.
  return ["invalid", "example", "test", "onion", "bit",
      "eth", "crypto", "exit", "bbs", "chan", "libre",
      "neo", "oz", "pirate", "root", "null", "oss",
      "geek", "glue", "gopher", "indy", "micro",
      "parody", "fur", "coin", "emc", "bazar", "zil",
      "wallet", "nft", "dao", "cyb", "frl", "uu", "dyn"]
      .includes(labels.at(-1)) ||
    labels.some(isTemplateHostLabel) ||
    ["co.uk", "org.uk", "ac.uk", "com.au", "net.au",
      "org.au", "co.nz", "com.bd", "net.bd", "org.bd",
      "co.in", "com.br", "com.cn", "com.tw", "co.jp",
      "co.kr", "github.io", "gitlab.io", "appspot.com",
      "herokuapp.com", "netlify.app", "vercel.app",
      "firebaseapp.com", "web.app", "pages.dev",
      "workers.dev", "s3.amazonaws.com",
      "azurewebsites.net", "cloudfront.net",
      "gov.au", "edu.au", "gov.bd", "edu.bd", "ac.bd",
      "info.bd", "co.za", "org.za", "com.sg", "com.hk",
      "com.mx", "com.ar", "co.il", "com.tr", "com.pl",
      "co.th", "com.vn", "com.ph", "com.my", "com.pk",
      "com.np", "com.lk", "com.eg", "com.sa", "com.ua",
      "co.id", "com.co", "com.pe", "com.ve", "run.app",
      "fly.dev", "onrender.com", "railway.app",
      "deno.dev", "surge.sh", "bitbucket.io",
      "readthedocs.io", "blob.core.windows.net",
      "cloudfunctions.net"].includes(host);
}
// SEC-02 G1b: template credential placeholders
// (replace-with-*/replace-via-*). Case/whitespace-insensitive;
// the value itself is never echoed into an error.
// B65-B: the same placeholder class beyond replace-* —
// a repeated character ("x"×32), a short-period repeat
// ("passwordpassword"), or a known placeholder word
// (changeme/test/fixture/…) passed as a production /
// named-IdP client id or secret. Callers scope this to
// deployed + (named IdP or production), so disposable
// staging synthetic credentials keep working.
const PLACEHOLDER_WORDS = new Set([
  "changeme", "change-me", "placeholder", "example",
  "secret", "password", "letmein", "default", "test",
  "fixture", "dummy", "sample", "todo", "xxx",
  "your-client-id", "your-client-secret",
]);
function isPlaceholderCredential(value) {
  if (typeof value !== "string") return false;
  const v = value.trim().toLowerCase();
  if (v.startsWith("replace-") || v.startsWith("change-") ||
      v.startsWith("changeme") ||
      PLACEHOLDER_WORDS.has(v))
    return true;
  // B66-A: a placeholder word with only a digit/
  // separator suffix ("placeholder123456",
  // "password12345678", client id "test-123456") is
  // the same template shape; a value merely containing
  // a word ("secretary-bird-42-…") is not.
  for (const word of PLACEHOLDER_WORDS)
    if (v.startsWith(word) &&
        /^[0-9._-]*$/.test(v.slice(word.length)))
      return true;
  if (v.length >= 2 && new Set(v).size === 1) return true;
  // B66-A: the period cap of 8 left longer repeats
  // ("password123password123") open; any period up to
  // half the length is a repeat, not a credential.
  for (let p = 1; v.length >= 12 && v.length >= 2 * p; p++) {
    let periodic = true;
    for (let i = p; i < v.length; i++)
      if (v[i] !== v[i % p]) { periodic = false; break; }
    if (periodic) return true;
  }
  // B66-B: placeholder phrases beyond the prefix forms
  // ("please-change-me-…", "replace_with_…",
  // "your_secret_here", "insert-…", "todo-fill-…") and
  // weak-word-plus-digits secrets ("password123…",
  // "admin123…", "letmein-letmein-…") passed. Judged
  // on separator-normalized tokens; a generated secret
  // merely containing the word "secret" among others
  // is not refused.
  const norm = v.replace(/_+/g, "-");
  if (/(^|-)(change-me|changeme|replace-me|replace-with|replace-this|insert|todo|fill-in|fill-this|placeholder)(-|$)/.test(norm) ||
      /(^|-)your-([a-z]+-)*(here|id|secret)(-|$)/.test(norm))
    return true;
  // B68-B: a placeholder word as the first token of a
  // compound credential ("test-client-id",
  // "example-secret-...", "your-client",
  // "client-id-here", squashed "testclientid123") is
  // the same copied template shape as my-*/demo-*.
  if (/^your-/.test(norm) ||
      /^(test|example|sample|dummy|fixture)-(client|secret|id|password|credential|token|key|account|user|app|value)(-|$)/.test(norm) ||
      /(^|-)(client|secret|credential|password|token|key|id|value)-here(-|$)/.test(norm) ||
      /^(test|example|sample|dummy|fixture)(client|secret)/
        .test(v.replace(/[-_. ]/g, "")))
    return true;
  // B67-B: RFC example UUID, nil-ish UUID and
  // repeated-digit UUID copied from docs, plus
  // my-*/demo-* template ids, passed as credentials.
  if (v === "123e4567-e89b-12d3-a456-426614174000" ||
      /^0{8}-0{4}-[0-9a-f]{4}-[0-9a-f]{4}-0{11}[0-9a-f]$/.test(v) ||
      /^([0-9a-f])\1{7}-\1{4}-4\1{3}-[89ab]\1{3}-\1{12}$/.test(v) ||
      /^(my|demo)-[a-z0-9][a-z0-9-]*$/.test(norm))
    return true;
  if (/^(password|passwd|letmein|admin|secret|default|welcome|qwerty)[0-9!@#$%^&*._-]*$/.test(v))
    return true;
  // B67-A: separator-squashed weak word + digits
  // ("let-me-in-123456", "pass-word-123456").
  if (/^(password|passwd|letmein|admin|secret|default|welcome|qwerty)[0-9!@#$%^&*]*$/
      .test(v.replace(/[-_. ]/g, "")))
    return true;
  // B68-B: leetspeak spellings of the weak words
  // ("p@ssw0rd...", "s3cret...", "adm1n...") and
  // common-password-list words with only a digit/
  // separator suffix ("iloveyou!2026#42",
  // "football-...-digits") are the same typed-
  // placeholder class. A common word inside a longer
  // passphrase ("football-club-secret-99") still
  // passes: the suffix may carry no letters.
  const weakOrCommon = new Set((
    "password|passwd|letmein|admin|secret|default|" +
    "welcome|qwerty|changeme|iloveyou|football|" +
    "monkey|dragon|sunshine|princess|superman|" +
    "trustno1|zxcvbnm|charlie|computer|" +
    "starwars|pokemon|batman|shadow|master|killer|" +
    "hockey|pepper|ginger|marlboro|diamond|golden|" +
    "silver|summer|winter|spring|autumn|michael|" +
    "jennifer|michelle|jessica|internet").split("|"));
  if (new RegExp(
      `^(${[...weakOrCommon].join("|")})` +
      "[0-9!@#$%^&*._-]*$").test(v))
    return true;
  // Leet form judged at a split point, so a digit
  // suffix ("p@ssw0rd123456") is not itself leet-mapped
  // into letters that would hide the weak head.
  const unleet = (head) => head.replace(/@/g, "a")
    .replace(/0/g, "o").replace(/1/g, "i")
    .replace(/3/g, "e").replace(/4/g, "a")
    .replace(/5/g, "s").replace(/7/g, "t");
  for (let i = 4; i <= v.length; i++)
    if (/^[0-9!@#$%^&*._-]*$/.test(v.slice(i)) &&
        weakOrCommon.has(unleet(v.slice(0, i))))
      return true;
  const tokens = norm.split("-").filter(
    (t) => t && !/^\d+$/.test(t));
  if (tokens.length >= 2 &&
      tokens.every((t) => t === tokens[0]) &&
      PLACEHOLDER_WORDS.has(tokens[0]))
    return true;
  // B66-B: sequence/keyboard-walk credentials
  // ("123456789012…", "abcdefghijklmnop…",
  // "qwertyuiopasdf…") are the typed-placeholder
  // class. A long run of +1 steps (digit wrap 9->0
  // included) or a keyboard row covering most of the
  // value refuses; ordinary generated values do not
  // sequence.
  const alnum = v.replace(/[^a-z0-9]/g, "");
  if (alnum.length >= 8) {
    let steps = 0;
    // B67-B: descending sequences ("zyxwvuts…") are
    // the same typed-placeholder class as ascending.
    let downSteps = 0;
    for (let i = 1; i < alnum.length; i++) {
      const d = alnum.charCodeAt(i) -
        alnum.charCodeAt(i - 1);
      if (d === 1 ||
          (alnum[i - 1] === "9" && alnum[i] === "0"))
        steps++;
      if (d === -1 ||
          (alnum[i - 1] === "0" && alnum[i] === "9"))
        downSteps++;
    }
    if (steps >= (alnum.length - 1) * 0.75) return true;
    if (downSteps >= (alnum.length - 1) * 0.75)
      return true;
    // B67-A+B: keyboard-column walks join row walks.
    for (const row of ["qwertyuiop", "asdfghjkl",
        "zxcvbnm", "1234567890",
        "1qaz2wsx3edc4rfv5tgb6yhn7ujm",
        "1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9ol0p",
        "qazwsxedcrfvtgbyhnujm"]) {
      for (const dir of [row, [...row].reverse().join("")]) {
        let best = 0;
        for (let i = 0; i < dir.length; i++)
          for (let j = i + 4; j <= dir.length; j++)
            if (alnum.includes(dir.slice(i, j)))
              best = Math.max(best, j - i);
        if (best >= 8 && best >= alnum.length * 0.5)
          return true;
      }
    }
  }
  return false;
}
// B65-B: a real provider host is canonical as written.
// URL parsing silently lowercases the host, drops a
// default :443 port and a trailing dot, and punycodes
// unicode, while iss is re-asserted byte-exact in
// provider.finish and the IdP exact-matches the
// registered redirect_uri — so "https://ID.host",
// "https://id.host:443", "https://id.host./" and a
// unicode host only failed later, at discovery/finish
// (the G5/G6 canonical-path class, host side). A
// single-label name, an IP literal, an underscore
// label or a numeric TLD is not a real issuer/App-Link
// host either (G4 class). A non-default port stays
// allowed. Callers scope this to production and
// named-IdP staging, mirroring the placeholder-host
// rules; disposable staging fixtures are untouched.
function isCanonicalRealHost(raw, parsed,
    { allowDefaultPort = false } = {}) {
  if (!parsed) return false;
  const authority =
    /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i
      .exec(String(raw ?? ""))?.[1] ?? "";
  const expected = parsed.port
    ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  // SEC-02 G5 pinned explicit :443 on the redirect as
  // accepted (URL-normalized, registrable verbatim);
  // the issuer stays strict because iss is byte-exact.
  if (authority !== expected &&
      !(allowDefaultPort &&
        authority === `${parsed.hostname}:443`))
    return false;
  const labels = parsed.hostname.split(".");
  if (labels.length < 2) return false;
  // B66-A: DNS label (<= 63) and host (<= 253) length
  // limits, and a real TLD is alpha-only, at least two
  // chars, or an xn-- label: "c0m"/"c-m"/"c" final
  // labels and over-length labels/hosts passed as
  // canonical real hosts and only failed later.
  if (parsed.hostname.length > 253) return false;
  if (!labels.every((label) => label.length <= 63 &&
      /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label)))
    return false;
  const tld = labels.at(-1);
  if (!(/^[a-z]{2,}$/.test(tld) ||
      /^xn--[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(tld)))
    return false;
  // B67-A: an xn-- label that is not valid punycode
  // ("xn--a") never resolves as written; a genuine one
  // round-trips through domainToUnicode.
  return labels.every((label) => !label.startsWith("xn--") ||
    domainToUnicode(label) !== label);
}

// SEC-02 G4: an IP-literal App Links / redirect host can never
// serve assetlinks.json for a verified App Link. Covers dotted
// IPv4, IPv6 (URL hostname keeps brackets stripped by
// normalizedHost), and inet_aton numeric forms (2130706433,
// 0xcb00710a, 203.1) via numericIpv4FirstOctet.
function isIpLiteralHostname(hostname) {
  const host = normalizedHost(hostname);
  return host.includes(":") || numericIpv4FirstOctet(host) !== null;
}
// SEC-02 G5b/G6: URL parsing silently normalizes dot segments
// and percent-encodings, so canonicality must be judged on the
// raw env string. A canonical path is "/" or unreserved
// segments joined by single slashes, no trailing slash, no
// "." / ".." segment, no "%", "\\", whitespace or control.
function rawUrlPath(raw) {
  const m = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*(\/[^?#]*)?/i
    .exec(String(raw ?? ""));
  return m ? (m[1] ?? "") : null;
}
function isCanonicalUrlPath(raw, { rootOnly = false } = {}) {
  const path = rawUrlPath(raw);
  if (path === null) return false;
  if (path === "") return true;
  if (rootOnly) return false;
  return /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(path) &&
    !path.split("/").some((s) => s === "." || s === "..");
}
const MODES = ["lab", "staging", "production"];

const ENV_KEYS = ["ADDA_MODE", "DATABASE_URL", "PORT", "OIDC_ISSUER",
  "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_REDIRECT_URI",
  "ADDA_IDP", "ADDA_APP_LINK_HOST", "ADDA_FLAGS", "ADDA_SYNTHETIC_DATA",
  "ADDA_ALLOW_LOCAL_DB", "ADDA_DB_TLS_ACK", "ADDA_REGISTRATION",
  "ADDA_REGISTRATION_ALLOWLIST", "ADDA_OIDC_ALLOW_HTTP_LOOPBACK",
  "ADDA_LOG_LEVEL", "ADDA_TRUSTED_PROXIES", "ADDA_MLS_RETENTION_DAYS",
  "ADDA_MLS_RETENTION_DRY_RUN"];

export function loadConfig(env = process.env) {
  const errors = [];
  // REV-13 adversarial: a non-object env (null, "production",
  // 123, []) spread to {} and silently selected lab mode with
  // prototype features on; inherited properties were dropped by
  // the spread the same way. Env must be an object, and the keys
  // below are snapshotted by name (inherited values count, a
  // getter cannot flip a value between checks). PG* keys are
  // read for the ambient-override check at DATABASE_URL below.
  if (!env || typeof env !== "object" || Array.isArray(env)) {
    const err = new Error("Invalid configuration: env must be an object");
    err.code = "invalid_config";
    err.errors = ["env must be an object"];
    throw err;
  }
  const source = env;
  env = {};
  // B51-C: a throwing env getter (Proxy/programmatic env) crashed
  // startup raw -- the thrown error may embed the very secret the
  // getter guarded. Unreadable env is the pinned invalid_config,
  // never the raw throw and never a lab-mode fallback.
  try {
  for (const k of [...ENV_KEYS, "PGPORT", "PGUSER", "PGPASSWORD",
      "PGSSLMODE", "PGBINARY", "PGCLIENT_ENCODING",
      "PGREPLICATION", "PGPASSFILE", "PGAPPNAME",
      "PGSSLNEGOTIATION", "PGHOSTADDR", "PGSSLROOTCERT",
      // B19-B AO3: remaining libpq service/TLS/auth overrides.
      "PGSERVICE", "PGSERVICEFILE", "PGSSLCERT", "PGSSLKEY",
      "PGSSLCRL", "PGSSLCRLDIR", "PGREQUIRESSL",
      "PGCHANNELBINDING", "PGGSSLIB", "PGKRBSRVNAME", "PGSSLSNI",
      "PGSSLCERTMODE", "PGREQUIREPEER", "PGSSLCOMPRESSION",
      "PGSSLMINPROTOCOLVERSION", "PGSSLMAXPROTOCOLVERSION",
      "PGREALM",
      "USER", "USERNAME"])
    env[k] = source[k];
  } catch {
    const err = new Error("Invalid configuration: env must be readable");
    err.code = "invalid_config";
    err.errors = ["env must be readable"];
    throw err;
  }
  // REV-12 adversarial: only undefined is unset. A programmatic
  // null/non-string (ADDA_IDP: null skipped the IdP tightening
  // and production App-Link requirement; numeric client id /
  // secret / allowlist crashed .trim/.split instead of failing
  // as invalid_config; ADDA_FLAGS: ["a05:on"] coerced) is a
  // startup error, treated as unset for the remaining checks.
  for (const k of ENV_KEYS)
    if (env[k] !== undefined && typeof env[k] !== "string") {
      errors.push(k + " must be a string when set");
      env[k] = undefined;
    }
  // REV-11: only undefined is unset (lab); null is unknown.
  const mode = env.ADDA_MODE === undefined ? "lab" : env.ADDA_MODE;
  if (!MODES.includes(mode)) errors.push("ADDA_MODE must be lab|staging|production");
  const deployed = mode !== "lab";

  const databaseUrl = env.DATABASE_URL ?? "";
  // A13 (REV-03 review): lab must never point at a remote database
  // (prototype flags default on in lab); deployed remote databases
  // require TLS verify-full or an explicit operator acknowledgement
  // for a private-network hop. Disposable local staging is exempt.
  if (databaseUrl) {
    const db = URL.parse(databaseUrl);
    // REV-12 adversarial: duplicate query params are a parser
    // differential — searchParams.get() reads the FIRST
    // sslmode while pg-connection-string keeps the LAST, so
    // "?sslmode=verify-full&sslmode=disable" passed config and
    // connected with ssl:false. Reject duplicates outright,
    // plus ssl*/libpq params that can redirect or weaken TLS
    // (sslcert/sslkey/sslrootcert read local files) and any
    // fragment.
    const paramKeys = db ? [...db.searchParams.keys()] : [];
    // REV-13 adversarial: query params also override the URL
    // authority in pg-connection-string ("?user=admin",
    // "?password=…", "?port=1" connect as/to something other
    // than the reviewed URL; verified against the bundled
    // parser + ConnectionParameters) and change session
    // semantics (replication, binary, client_encoding,
    // statement/lock/idle/query timeouts). Case variants
    // ("HOST=", "SSLROOTCERT=") are ignored by pg but libpq
    // keywords are case-insensitive.
    // REV-14 adversarial: REV-13's ban list still let every
    // unlisted param ride along ("?sslca=", "?gsslib=",
    // "?connectionTimeoutMillis=" — which ConnectionParameters
    // does honour over database.mjs's 5000 — a lone
    // "?SSLMODE=disable" that libpq honours, and any future
    // pg/libpq keyword). The comment above always said only
    // four params may ride along; enforce that as an exact
    // allowlist (lowercase names only, duplicates refused).
    const lowerKeys = paramKeys.map((k) => k.toLowerCase());
    // REV-15 adversarial: port 0 ("...:0", "...:000") passed
    // as a reviewed port; pg connects to port 0 (never the
    // reviewed server) and the backup drill's numeric 0 fell
    // through pg val() to ambient PGPORT. Refuse it outright.
    // REV-18 adversarial: a comma host ("127.0.0.1,db.example")
    // is libpq multi-host syntax — psql/pg_dump given this same
    // DATABASE_URL would try the loopback first — while URL and
    // node-pg treat it as one literal hostname, so production
    // reviewed it as a remote TLS host and the local-database
    // check never saw the loopback. Percent-encoded commas
    // decode to the same list in pg-connection-string. Refuse.
    let badHost = false;
    try {
      const decoded = decodeURIComponent(db?.hostname ?? "");
      badHost = decoded.includes(",");
      // REV-19 adversarial: percent-encoded control/space/colon
      // in the hostname ("127.0.0.1%00.evil.example",
      // "localhost%00.…", "127.0.0.1%3a5432.…") decoded to a
      // host pg/libpq see with an embedded NUL/space/colon —
      // C-string truncation in libpq tools given the same URL
      // resolves the loopback prefix — while config reviewed a
      // remote TLS hostname (verified accepted in production).
      // A reviewed hostname is a DNS name, a bracketed IP
      // literal, or a unix-socket path; anything else refuses.
      if (/[\u0000-\u0020\u007f\\]/.test(decoded) ||
          (decoded.includes(":") && !decoded.startsWith("[")) ||
          /[;@#?=&+'"<>\^`{|}~$%()*!]/.test(decoded) ||
          // REV-20 adversarial: the delimiter set still missed
          // a mid-host slash ("db.example%2Fevil.example"
          // accepted in production; only a LEADING slash is
          // the staging socket path) and malformed brackets
          // ("%5Bdb.example%5D" reviewed as a remote host no
          // resolver accepts as written). A bracketed host
          // must be a bracketed IP literal.
          (decoded.includes("/") && !decoded.startsWith("/")) ||
          ((decoded.includes("[") || decoded.includes("]")) &&
            !/^\[[0-9a-fA-F:.]+\]$/.test(decoded)))
        badHost = true;
      // REV-20 adversarial: the same encoded-control alias
      // class in the OTHER reviewed components — a database
      // "adda%00evil" or user "admin%00x" passed production
      // (verified), while libpq C-string truncation connects
      // to/as the prefix and node-pg sends the full string:
      // the reviewed database/user is not the connected one.
      // Control/space/backslash, and a slash inside the
      // database name or user, refuse like the host.
      const decodedUser = decodeURIComponent(db?.username ?? "");
      const decodedDb =
        decodeURIComponent((db?.pathname ?? "").replace(/^\//, ""));
      if (/[\u0000-\u0020\u007f\\/]/.test(decodedUser) ||
          /[\u0000-\u0020\u007f\\/]/.test(decodedDb))
        badHost = true;
    } catch { /* malformed encoding: checks below refuse */ }
    // REV-20 adversarial: the param NAME allowlist never
    // checked VALUES — "?sslnegotiation=bogus" (pg throws at
    // connect), "?sslmode=bogus" under the TLS ack, and an
    // application_name with an embedded NUL all passed
    // production config (verified), so the reviewed TLS/
    // session shape was not the connected one. Allowlisted
    // names carry allowlisted values only.
    const paramValueBad = db && (
      (db.searchParams.has("sslmode") &&
        !["", "disable", "allow", "prefer", "require",
          "verify-ca", "verify-full"]
          .includes(db.searchParams.get("sslmode"))) ||
      (db.searchParams.has("sslnegotiation") &&
        !["postgres", "direct"]
          .includes(db.searchParams.get("sslnegotiation"))) ||
      ["application_name", "fallback_application_name"].some(
        (k) => db.searchParams.has(k) &&
          (/[\u0000-\u001f\u007f]/.test(db.searchParams.get(k)) ||
            db.searchParams.get(k).length > 64)));
    if (!db?.hostname || badHost || paramValueBad ||
        !["postgres:", "postgresql:"].includes(db.protocol) ||
        db.pathname.length < 2 || db.hash ||
        (db.port && Number(db.port) === 0) ||
        new Set(lowerKeys).size !== lowerKeys.length ||
        paramKeys.some((k) => !["sslmode", "application_name",
          "fallback_application_name", "sslnegotiation"].includes(k)))
      errors.push("DATABASE_URL must specify a PostgreSQL host and database");
    else if (!deployed && !isLocalHostname(db.hostname))
      errors.push("lab mode refuses a remote DATABASE_URL (use staging with synthetic-data ack)");
    else if (deployed && isLocalHostname(db.hostname) &&
        (mode !== "staging" || env.ADDA_ALLOW_LOCAL_DB !== "1"))
      errors.push("Local databases require explicit disposable staging mode");
    else if (deployed && !isLocalHostname(db.hostname) &&
        db.searchParams.get("sslmode") !== "verify-full" &&
        env.ADDA_DB_TLS_ACK !== "1")
      errors.push("remote DATABASE_URL requires sslmode=verify-full (or ADDA_DB_TLS_ACK=1 for a private-network hop)");
    // REV-13 adversarial: pg ConnectionParameters falls back to
    // ambient PG* env for components the URL omits (verified:
    // no URL port/user/password + PGPORT/PGUSER/PGPASSWORD
    // connects to/as the ambient values; no sslmode +
    // PGSSLMODE=no-verify silently weakens TLS). Host/database
    // are always required above, so PGHOST/PGDATABASE can never
    // substitute. Refuse the ambiguity: put the component in
    // DATABASE_URL or unset the PG* variable.
    // REV-14 adversarial: the ambient set was incomplete.
    // PGBINARY/PGCLIENT_ENCODING/PGREPLICATION are read by
    // ConnectionParameters val() exactly like the banned
    // ?binary/?client_encoding/?replication params (verified);
    // a URL with no user falls back to the OS USER/USERNAME
    // captured in pg defaults, not just PGUSER; and an empty
    // "?sslmode=" leaves ssl unset in pg-connection-string, so
    // PGSSLMODE applied despite the param being present.
    // PGOPTIONS/PGCONNECT_TIMEOUT stay overridden by the
    // explicit options/connectionTimeoutMillis in database.mjs.
    if (db?.hostname) {
      const ambient = [];
      if (!db.port && env.PGPORT) ambient.push("PGPORT");
      if (!db.username && env.PGUSER) ambient.push("PGUSER");
      if (!db.username && !env.PGUSER && (env.USER || env.USERNAME))
        ambient.push(env.USER ? "USER" : "USERNAME");
      if (!db.password && env.PGPASSWORD) ambient.push("PGPASSWORD");
      // REV-15 adversarial: a passwordless URL also consults
      // the pgpass file (pg client _getPassword -> pgpass,
      // PGPASSFILE or ~/.pgpass, wildcard entries verified);
      // an ambient PGPASSFILE is the same invisible credential
      // source as ambient PGPASSWORD above.
      if (!db.password && env.PGPASSFILE) ambient.push("PGPASSFILE");
      if (!db.searchParams.get("sslmode") && env.PGSSLMODE)
        ambient.push("PGSSLMODE");
      // REV-20 adversarial: the ambient set still missed the
      // remaining val() fall-throughs database.mjs does not
      // pin — PGAPPNAME/PGSSLNEGOTIATION reached a pg Client
      // built exactly as database.mjs builds it (verified
      // application_name="spoof", sslnegotiation="direct"
      // under a reviewed verify-full URL; the drill refused
      // both in REV-19, config never did). PGHOSTADDR/
      // PGSSLROOTCERT are the libpq equivalents for tools
      // given the same URL+env: an invisible host-address
      // override and an invisible TLS trust root, the
      // PGPASSFILE class. Refuse all four when set.
      for (const k of ["PGBINARY", "PGCLIENT_ENCODING",
          "PGREPLICATION", "PGAPPNAME", "PGSSLNEGOTIATION",
          "PGHOSTADDR", "PGSSLROOTCERT"])
        if (env[k]) ambient.push(k);
      // B19-B AO3: the libpq set still missed the service-file
      // and TLS/auth overrides. PGSERVICE/PGSERVICEFILE can
      // redirect host/user/password wholesale for libpq tools
      // given the same URL+env (backup-drill already refuses
      // PGSERVICE for exactly this), and PGSSLCERT/PGSSLKEY/
      // PGSSLCRL(DIR)/PGREQUIRESSL/PGCHANNELBINDING/PGGSSLIB/
      // PGKRBSRVNAME/PGSSLSNI/PGSSLCERTMODE/PGREQUIREPEER/
      // PGSSLCOMPRESSION/PGSSL{MIN,MAX}PROTOCOLVERSION/PGREALM
      // silently change the TLS/auth shape reviewed above.
      // Refuse all when set, like PGHOSTADDR/PGSSLROOTCERT.
      for (const k of ["PGSERVICE", "PGSERVICEFILE", "PGSSLCERT",
          "PGSSLKEY", "PGSSLCRL", "PGSSLCRLDIR", "PGREQUIRESSL",
          "PGCHANNELBINDING", "PGGSSLIB", "PGKRBSRVNAME",
          "PGSSLSNI", "PGSSLCERTMODE", "PGREQUIREPEER",
          "PGSSLCOMPRESSION", "PGSSLMINPROTOCOLVERSION",
          "PGSSLMAXPROTOCOLVERSION", "PGREALM"])
        if (env[k]) ambient.push(k);
      if (ambient.length)
        errors.push("DATABASE_URL omits components that ambient " +
          ambient.join("/") + " would override (set them in " +
          "DATABASE_URL or unset the PG* variables)");
    }
    // B67-B: the placeholder-host/credential rules
    // covered issuer/redirect/App Links but never the
    // database itself, so an unedited template
    // DATABASE_URL (db.example.com, postgres:postgres,
    // replace-with-…) validated in production. Scope
    // mirrors the credential rule (production or
    // named-IdP staging); disposable staging synthetic
    // fixtures and private hosts (db.internal) are
    // untouched. Values are never echoed.
    if (db?.hostname && deployed &&
        (mode === "production" ||
          ["zitadel", "logto"].includes(env.ADDA_IDP ?? ""))) {
      if (isPlaceholderDbHostname(db.hostname))
        errors.push("DATABASE_URL host must be a real database host in production or with ADDA_IDP set (no placeholder/reserved host)");
      let dbUser = "", dbPass = "";
      try {
        dbUser = decodeURIComponent(db.username ?? "");
        dbPass = decodeURIComponent(db.password ?? "");
      } catch { /* malformed encoding refused above */ }
      const pass = dbPass.trim().toLowerCase();
      // B68-A/B: the narrower B67-B DB rule left the
      // rest of the placeholder class open (squashed-
      // weak, keyboard/descending walks, example UUID,
      // my-/demo-/leet shapes the OIDC rule refuses);
      // judge the DB password by the full
      // isPlaceholderCredential at any length (A;
      // superset of B's >= 12 arm), plus the base
      // replace/change and weak-word shapes. A template
      // DB user is the same unedited-template shape,
      // and one credential reused as DB password and
      // OIDC secret compromises both. Values are never
      // echoed.
      if (dbPass && ((dbUser && dbPass === dbUser) ||
          isPlaceholderCredential(dbPass) ||
          /^(replace|change|changeme)/.test(pass) ||
          /(^|[-_])(change-me|replace-with|placeholder|your-password)([-_]|$)/.test(pass) ||
          /^(password|passwd|letmein|admin|welcome|qwerty)[0-9!@#$%^&*._-]*$/.test(pass)))
        errors.push("DATABASE_URL password must not be a placeholder in production or with ADDA_IDP set");
      if (dbUser &&
          (/^(your[-_]|my[-_]|demo[-_]|replace[-_]|changeme)/i
            .test(dbUser.trim()) ||
          ["placeholder", "example", "fixture", "dummy",
            "sample", "todo", "xxx", "test"]
            .includes(dbUser.trim().toLowerCase())))
        errors.push("DATABASE_URL user must not be a placeholder in production or with ADDA_IDP set");
      const oidcSecret = env.OIDC_CLIENT_SECRET ?? "";
      if (dbPass.length >= 12 && oidcSecret &&
          (oidcSecret === dbPass ||
            oidcSecret.includes(dbPass) ||
            dbPass.includes(oidcSecret)))
        errors.push("OIDC_CLIENT_SECRET must differ from the DATABASE_URL password in production or with ADDA_IDP set");
    }
  } else if (deployed) {
    errors.push("DATABASE_URL must specify a PostgreSQL host and database");
  }

  // REV-12: decimal digits only; Number() forms ("0x10",
  // "4.184e3", " 4184 ", "+4184") are refused, not reinterpreted.
  const port = env.PORT === undefined ? 4184
    : /^\d+$/.test(env.PORT) ? Number(env.PORT) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    errors.push("PORT must be 1..65535");

  // Identity provider: required outside lab, never invented here.
  const oidc = {
    issuer: env.OIDC_ISSUER ?? "",
    clientId: env.OIDC_CLIENT_ID ?? "",
    hasSecret: Boolean(env.OIDC_CLIENT_SECRET),
  };
  if (deployed) {
    const issuer = URL.parse(oidc.issuer);
    if (issuer?.protocol !== "https:" || issuer.username || issuer.password ||
        issuer.search || issuer.hash)
      errors.push("OIDC_ISSUER must be an https URL outside lab mode");
    if (!oidc.clientId.trim()) errors.push("OIDC_CLIENT_ID is required outside lab mode");
    if (mode === "production" && issuer &&
        (isPlaceholderHostname(issuer.hostname) ||
          isLocalHostname(issuer.hostname) ||
          !isCanonicalRealHost(oidc.issuer, issuer)))
      errors.push("OIDC_ISSUER must be a real issuer in production (no placeholder/reserved host or loopback)");
    if (!oidc.hasSecret) errors.push("OIDC_CLIENT_SECRET is required outside lab mode");
    else if ((env.OIDC_CLIENT_SECRET ?? "").trim().length < 16)
      errors.push("OIDC_CLIENT_SECRET must be at least 16 characters outside lab mode");
    // B65-B: leading/trailing whitespace is an operator
    // paste error (G7 client-id class); the raw value is
    // what the provider sends, so it would fail at the
    // IdP. Internal whitespace is left alone.
    if (env.OIDC_CLIENT_SECRET &&
        env.OIDC_CLIENT_SECRET !== env.OIDC_CLIENT_SECRET.trim())
      errors.push("OIDC_CLIENT_SECRET must not have leading/trailing whitespace outside lab mode");
    const redirect = URL.parse(env.OIDC_REDIRECT_URI ?? "");
    if (redirect?.protocol !== "https:" || redirect.username ||
        redirect.password || redirect.search || redirect.hash)
      errors.push("OIDC_REDIRECT_URI must be a fixed https URL outside lab mode");
    // REV-13 adversarial: the redirect host got none of the
    // issuer's placeholder/loopback scrutiny, so production
    // accepted https://foo.localhost/callback (and the IdP arm
    // below accepted a matching loopback/placeholder App-Link
    // host) — the hijackable-target shape App Links exist to
    // prevent. Mirror the issuer rule: production always,
    // deployed+ADDA_IDP in the arm below.
    if (mode === "production" && redirect &&
        (isPlaceholderHostname(redirect.hostname) ||
          isLocalHostname(redirect.hostname) ||
          !isCanonicalRealHost(env.OIDC_REDIRECT_URI ?? "",
            redirect, { allowDefaultPort: true })))
      errors.push("OIDC_REDIRECT_URI must be a real host in production (no placeholder/reserved host or loopback)");
    // SEC-02 G7: whitespace anywhere in the client id is an
    // operator paste error; the raw value is what the provider
    // sends, so a trimmed-looking id would fail at the IdP.
    if (/\s/.test(oidc.clientId))
      errors.push("OIDC_CLIENT_ID must not contain whitespace outside lab mode");
    // SEC-02 G6: issuer trailing slash / non-canonical path.
    // iss is re-asserted byte-exact in provider.finish and
    // discovery returns the canonical issuer, so
    // "https://id.host/" or "/oidc/" only fails later at
    // discovery/finish. A canonical path without trailing
    // slash (Logto-style "/oidc") stays accepted.
    if (issuer && !isCanonicalUrlPath(oidc.issuer))
      errors.push("OIDC_ISSUER must be canonical (no trailing slash, dot segment or encoded path) outside lab mode");
    // SEC-02 G5b: non-canonical redirect path. Enrollment
    // normalizes silently while Zitadel exact-matches the
    // registered redirect_uri, so "/auth/../callback" or an
    // encoded segment is an availability footgun.
    if (redirect && !isCanonicalUrlPath(env.OIDC_REDIRECT_URI ?? ""))
      errors.push("OIDC_REDIRECT_URI must be canonical (no trailing slash, dot segment or encoded path) outside lab mode");
  }

  // REV-03 IdP selection (gate decision: Zitadel primary, Logto
  // fallback; docs/ADDA_GATE_DECISIONS.md + docs/staging/
  // zitadel.env.template). Naming a real IdP tightens validation:
  // placeholder issuers are refused and production requires the
  // Android App Links host so the OIDC redirect cannot silently
  // fall back to a hijackable custom scheme. No tenant, domain or
  // credential is invented here; owner supplies them.
  const idp = env.ADDA_IDP ?? "";
  const appLinkHost = env.ADDA_APP_LINK_HOST ?? "";
  if (idp && !["zitadel", "logto"].includes(idp))
    errors.push("ADDA_IDP must be zitadel|logto when set");
  // B66-B: naming a real IdP while ADDA_MODE is lab (or
  // forgotten, which defaults to lab) silently ran
  // lab/prototype defaults with the real provider
  // named. A named IdP is a deployed intent; refuse
  // the mismatch instead of downgrading.
  if (idp && mode === "lab")
    errors.push("ADDA_IDP requires staging|production mode (named IdP refused in lab mode)");
  // B65-B: the final label must be a real TLD shape
  // (alpha-start or xn--), not numeric/digit-start.
  // B66-A: alpha-only TLD (c0m/c-m passed), label
  // <= 63 and host <= 253, parity with the issuer/
  // redirect canonical-host rule.
  if (appLinkHost &&
      (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.([a-z]{2,}|xn--[a-z0-9][a-z0-9-]*[a-z0-9])$/.test(appLinkHost) ||
        appLinkHost.length > 253 ||
        appLinkHost.split(".").some((l) => l.length > 63 ||
          (l.startsWith("xn--") &&
            domainToUnicode(l) === l))))
    errors.push("ADDA_APP_LINK_HOST must be a bare hostname (no scheme, port or path)");
  // REV-13: a loopback/placeholder App-Link host (foo.localhost,
  // 127.0.0.1, app.example.invalid all pass the bare-hostname
  // shape) defeats the anti-hijack purpose above.
  if (deployed && appLinkHost &&
      (isPlaceholderHostname(appLinkHost) || isLocalHostname(appLinkHost)))
    errors.push("ADDA_APP_LINK_HOST must be a real host (no placeholder/reserved host or loopback)");
  // SEC-02 G4: IP-literal App Links host (assetlinks.json
  // verification is hostname-based; an IP can never verify).
  if (deployed && appLinkHost && isIpLiteralHostname(appLinkHost))
    errors.push("ADDA_APP_LINK_HOST must be a hostname, not an IP literal");
  // SEC-02 G1b: replace-* credential placeholders are refused
  // whenever a real IdP is named, and in production even if
  // ADDA_IDP was forgotten (G2). Disposable staging without a
  // named IdP may keep synthetic credentials.
  if (deployed && (idp || mode === "production")) {
    if (isPlaceholderCredential(oidc.clientId))
      errors.push("OIDC_CLIENT_ID must not be a placeholder when ADDA_IDP is set or in production");
    if (isPlaceholderCredential(env.OIDC_CLIENT_SECRET ?? ""))
      errors.push("OIDC_CLIENT_SECRET must not be a placeholder when ADDA_IDP is set or in production");
    // B66-B: a secret equal to the public client id is
    // not a secret, however long it is. B67-B: a secret
    // built from the client id (either containment
    // direction, client id long enough to be specific)
    // is the same derived placeholder.
    if (oidc.clientId && env.OIDC_CLIENT_SECRET &&
        (env.OIDC_CLIENT_SECRET === oidc.clientId ||
          (oidc.clientId.length >= 8 &&
            (env.OIDC_CLIENT_SECRET.includes(oidc.clientId) ||
              oidc.clientId.includes(env.OIDC_CLIENT_SECRET)))))
      errors.push("OIDC_CLIENT_SECRET must differ from OIDC_CLIENT_ID when ADDA_IDP is set or in production");
    // B67-A: a secret derived from the public client id
    // (same squashed form, or client id + digits) is
    // not a secret either.
    const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
    const clientSquash = squash(oidc.clientId);
    const secretSquash = squash(env.OIDC_CLIENT_SECRET ?? "");
    // B68-A: a separator-resquashed client id embedded
    // anywhere in the secret, its reverse, or the public
    // issuer/App-Link host as the secret is the same
    // derived-from-public placeholder (raw containment
    // above only saw the verbatim client id).
    const publicSquashes = [clientSquash,
      [...clientSquash].reverse().join(""),
      squash(URL.parse(oidc.issuer)?.hostname ?? ""),
      squash(appLinkHost)];
    if ((secretSquash && publicSquashes.some((pub) =>
        pub.length >= 8 && secretSquash.includes(pub))) ||
        (clientSquash.length >= 6 && secretSquash &&
          (secretSquash === clientSquash ||
            (secretSquash.startsWith(clientSquash) &&
              /^\d+$/.test(secretSquash.slice(clientSquash.length))))))
      errors.push("OIDC_CLIENT_SECRET must differ from OIDC_CLIENT_ID when ADDA_IDP is set or in production");
    // B68-B: a secret built from the public issuer or
    // App-Link host ("id.adda-app.com-123456",
    // "adda-app-com-secret-99") is derived from public
    // config, not secret.
    const hostSquashes = [
      URL.parse(oidc.issuer)?.hostname ?? "", appLinkHost]
      .flatMap((h) => [h,
        h.split(".").slice(1).join(".")])
      .map(squash).filter((h) => h.length >= 8);
    if (secretSquash && hostSquashes.some(
        (h) => secretSquash.includes(h)))
      errors.push("OIDC_CLIENT_SECRET must not be derived from the issuer/App-Link host when ADDA_IDP is set or in production");
  }
  // SEC-02 G2: production without ADDA_IDP used to silently drop
  // the App Links requirement (idp=null, no host accepted), so
  // forgetting one env var weakened the redirect. Production
  // must name the IdP or pin the App Links host explicitly;
  // with a named IdP the host itself is required (below), and
  // a set host pins the redirect host whether or not ADDA_IDP
  // is set.
  if (mode === "production" && !idp && !appLinkHost)
    errors.push("ADDA_IDP or ADDA_APP_LINK_HOST is required in production (no unnamed IdP with an unpinned redirect)");
  if (deployed && appLinkHost) {
    const redirect = URL.parse(env.OIDC_REDIRECT_URI ?? "");
    if (redirect && redirect.hostname !== appLinkHost)
      errors.push("OIDC_REDIRECT_URI host must equal ADDA_APP_LINK_HOST");
    // SEC-02 G5: a verified App Link is https on the default
    // port; an explicit non-443 port (URL drops ":443") is
    // not the verified link and Zitadel would need it
    // registered verbatim.
    if (redirect?.port)
      errors.push("OIDC_REDIRECT_URI must use the default https port when ADDA_APP_LINK_HOST is set");
    // SEC-02 G4 (redirect side).
    if (redirect && isIpLiteralHostname(redirect.hostname))
      errors.push("OIDC_REDIRECT_URI host must be a hostname, not an IP literal, when ADDA_APP_LINK_HOST is set");
  }
  if (deployed && idp) {
    const issuer = URL.parse(oidc.issuer);
    if (issuer && (isPlaceholderHostname(issuer.hostname) ||
        isLocalHostname(issuer.hostname) ||
        !isCanonicalRealHost(oidc.issuer, issuer)))
      errors.push("OIDC_ISSUER must be the real IdP issuer when ADDA_IDP is set (no placeholder/reserved host or loopback)");
    const redirect = URL.parse(env.OIDC_REDIRECT_URI ?? "");
    if (mode !== "production" && redirect &&
        (isPlaceholderHostname(redirect.hostname) ||
          isLocalHostname(redirect.hostname) ||
          !isCanonicalRealHost(env.OIDC_REDIRECT_URI ?? "",
            redirect, { allowDefaultPort: true })))
      errors.push("OIDC_REDIRECT_URI must be a real host when ADDA_IDP is set (no placeholder/reserved host or loopback)");
    if (mode === "production" && !appLinkHost)
      errors.push("ADDA_APP_LINK_HOST is required in production when ADDA_IDP is set");
    // SEC-02 G3: staging with a named IdP used to accept any
    // redirect host when ADDA_APP_LINK_HOST was forgotten,
    // unlike production. A named real IdP pins the redirect
    // in every deployed mode; disposable staging without a
    // named IdP keeps synthetic fixtures.
    if (mode === "staging" && !appLinkHost)
      errors.push("ADDA_APP_LINK_HOST is required in staging when ADDA_IDP is set");
    if (redirect && isIpLiteralHostname(redirect.hostname))
      errors.push("OIDC_REDIRECT_URI host must be a hostname, not an IP literal, when ADDA_IDP is set");
    if (redirect?.port)
      errors.push("OIDC_REDIRECT_URI must use the default https port when ADDA_IDP is set");
  }

  const flags = env.ADDA_FLAGS ?? "";
  // A5/X1: one strict parser shared with flags.mjs. Malformed or
  // unknown tokens are a startup error, never silently ignored, so
  // config and runtime cannot disagree about what is enabled.
  let parsedFlags = new Map();
  try { parsedFlags = parseFlags(flags); }
  catch (e) { errors.push(e.message); }
  if (deployed && parsedFlags.get("a05") === true)
    errors.push("a05 (MLS) must stay off until CP02 gates pass");
  const prototypeOn = PROTOTYPE_FEATURES.some(f => parsedFlags.get(f) === true);
  if (mode === "production" && prototypeOn)
    errors.push("prototype features must stay off in production until promoted");
  // REV-02 plaintext promotion blocker + X1 core gate: prototype
  // opt-in and core content ops in staging are synthetic-data only
  // and must be acknowledged explicitly, so a staging host can
  // never silently accumulate real plaintext. Production core is
  // hard-off in flags.mjs until MLS+IdP promotion.
  if (mode === "staging" && (prototypeOn || parsedFlags.get("core") === true) &&
      env.ADDA_SYNTHETIC_DATA !== "1")
    errors.push("prototype/core features in staging require ADDA_SYNTHETIC_DATA=1 (synthetic data only; polls/meetups/core envelopes are plaintext until CP02)");
  // REV-08/09B: privacy previews / MLS retention / eviction
  // notice are synthetic-only
  // opt-ins. flags.mjs already forces them off in production and
  // in staging without the synthetic ack; refuse to start on an
  // explicit opt-in there too (a05 pattern), so operator intent
  // and runtime can never silently disagree.
  // REV-20 adversarial: p3_* foundations + oidc_ceremony are
  // synthetic-only like privacy (union of INT-next4 + REV-20B).
  for (const f of ["privacy", "mls_retention", "eviction_notice", "oidc_ceremony",
      "p04_outbox", "p04_vault", "p04_attachment_bytes", "f26_reminders",
      "f09_durable_availability", "f20_mood", "f14_reactions",
      "f44_date_keeper", "f30_since_left", "f32_claim_cover",
      "f10_universe", "f36_home_circle", "f51_sky_clock", "f47_focus_orbit", "f55_pulse", "f46_daily_echo", "f01_live_thoughts", "f12_blind_typing", "f19_interactive", "f02_invisible_call", "f08_teleport", "f16_digital_touch", "f17_parallel_watching", "f18_mutual_wishes", "f05_memory_engine", "f23_memory_search", "f25_live_translation", "f22_message_teleport", "f28_adda_switch", "f35_who_said_it", "f33_inside_joke", "f34_pass_the_mic", "f27_same_minute", "f29_sound_tables", "f56_bluff_meter", "f40_time_shield", "f37_multiverse", "f41_fusion", "f48_group_shot", "f42_nearby_mesh", "f38_mystery_mode", "f43_surprise_room", "f39_favour_loop", "f45_split_settle", "f50_promise_pact", "f53_fair_draw", "f54_borrow_board", "f49_moment_pool", "x01_gate", "x02_gate", "x03_gate", "x04_gate", "x05_gate", "g01_gate", "g02_gate", "g03_gate", "p3_double_lock", "p3_parallel_chat", "p3_ghost",
      "p3_vault", "p3_memory", "p3_fair_meet",
    "f13_message_layers",
      "f13_message_layers",
      // B39-C: b37_* adapter slices (b37-integrator.mjs seam) are
      // synthetic-only like p04_*; flags.mjs already forced them
      // off in production/staging-no-ack, but config startup
      // refusal omitted them, so an explicit ":on" there was
      // silently ignored instead of refusing operator intent.
      "b37_mls_adapter", "b37_media_grants", "b37_push_vault",
      "b37_webrtc_hardening", "b37_push_dispatch"]) {
    if (parsedFlags.get(f) !== true) continue;
    if (mode === "production")
      errors.push(f + " must stay off in production until its policy gates pass");
    else if (mode === "staging" && env.ADDA_SYNTHETIC_DATA !== "1")
      errors.push(f + " in staging requires ADDA_SYNTHETIC_DATA=1 (synthetic data only)");
  }
  if (mode === "production" && parsedFlags.get("core") === true)
    errors.push("core content ops are hard-off in production until MLS+IdP gates pass (X1)");
  // REV-08A: privacy previews and MLS retention pruning are
  // synthetic-only opt-ins (flags.mjs forces them off in
  // production, in an unrecognised mode coerced to production,
  // and in staging without the synthetic-data ack). Refuse
  // startup instead of silently ignoring an explicit ":on" the
  // runtime would override — same pattern as a05 above (a05 is
  // already refused in every deployed mode, unknown included,
  // because deployed = mode !== "lab") and prototype/core.
  // Lab, and staging with ADDA_SYNTHETIC_DATA=1, may opt in.
  const syntheticOnlyOn = ["privacy", "mls_retention", "eviction_notice", "oidc_ceremony",
    "p04_outbox", "p04_vault", "p04_attachment_bytes", "f26_reminders",
      "f09_durable_availability", "f20_mood", "f14_reactions",
    "f44_date_keeper", "f30_since_left", "f32_claim_cover",
    "f10_universe", "f36_home_circle", "f51_sky_clock", "f47_focus_orbit", "f55_pulse", "f46_daily_echo", "f01_live_thoughts", "f12_blind_typing", "f19_interactive", "f02_invisible_call", "f08_teleport", "f16_digital_touch", "f17_parallel_watching", "f18_mutual_wishes", "f05_memory_engine", "f23_memory_search", "f25_live_translation", "f22_message_teleport", "f28_adda_switch", "f35_who_said_it", "f33_inside_joke", "f34_pass_the_mic", "f27_same_minute", "f29_sound_tables", "f56_bluff_meter", "f40_time_shield", "f37_multiverse", "f41_fusion", "f48_group_shot", "f42_nearby_mesh", "f38_mystery_mode", "f43_surprise_room", "f39_favour_loop", "f45_split_settle", "f50_promise_pact", "f53_fair_draw", "f54_borrow_board", "f49_moment_pool", "x01_gate", "x02_gate", "x03_gate", "x04_gate", "x05_gate", "g01_gate", "g02_gate", "g03_gate", "p3_double_lock", "p3_parallel_chat", "p3_ghost",
    "p3_vault", "p3_memory", "p3_fair_meet",
    "b37_mls_adapter", "b37_media_grants", "b37_push_vault",
    "b37_webrtc_hardening", "b37_push_dispatch"]
    .filter(f => parsedFlags.get(f) === true);
  if (syntheticOnlyOn.length && mode !== "lab" &&
      !(mode === "staging" && env.ADDA_SYNTHETIC_DATA === "1"))
    errors.push(`${syntheticOnlyOn.map(f => f + ":on").join(", ")} ` +
      "must stay off in production/unknown mode and in staging " +
      "without ADDA_SYNTHETIC_DATA=1 until promoted");
  // REV-08A MLS retention policy: retentionDays is owner-set,
  // required when mls_retention is on, integer 30..3650, and
  // NEVER defaulted here or in the cleanup caller. Dry-run is
  // the default; only an explicit "0" arms real pruning.
  let mlsRetentionDays = null;
  const rawRetentionDays = env.ADDA_MLS_RETENTION_DAYS;
  if (rawRetentionDays !== undefined && rawRetentionDays !== "") {
    if (!/^\d+$/.test(rawRetentionDays) ||
        Number(rawRetentionDays) < 30 || Number(rawRetentionDays) > 3650)
      errors.push("ADDA_MLS_RETENTION_DAYS must be an integer 30..3650");
    else mlsRetentionDays = Number(rawRetentionDays);
  } else if (parsedFlags.get("mls_retention") === true)
    errors.push("mls_retention:on requires ADDA_MLS_RETENTION_DAYS " +
      "(integer 30..3650, owner-set, never defaulted)");
  const rawRetentionDryRun = env.ADDA_MLS_RETENTION_DRY_RUN;
  if (rawRetentionDryRun !== undefined && rawRetentionDryRun !== "" &&
      !["0", "1"].includes(rawRetentionDryRun))
    errors.push("ADDA_MLS_RETENTION_DRY_RUN must be 0 or 1 when set");
  const mlsRetentionDryRun = rawRetentionDryRun !== "0";

  // A4 registration policy: closed by default outside lab. "open"
  // or an allowlist must be chosen explicitly by the owner.
  const registration = env.ADDA_REGISTRATION ?? (deployed ? "closed" : "open");
  if (!["closed", "open", "allowlist"].includes(registration))
    errors.push("ADDA_REGISTRATION must be closed|open|allowlist");
  if (registration === "allowlist" &&
      !(env.ADDA_REGISTRATION_ALLOWLIST ?? "").split(",")
        .some(v => v.trim()))
    errors.push("ADDA_REGISTRATION=allowlist requires ADDA_REGISTRATION_ALLOWLIST");

  // REV-05: the OIDC loopback-HTTP seam exists only so the mock-IdP
  // ceremony test can run discovery/JWKS/token against 127.0.0.1.
  // It is a startup error in any deployed mode, so it can never
  // weaken a staging/production issuer to plain HTTP.
  if (deployed && env.ADDA_OIDC_ALLOW_HTTP_LOOPBACK === "1")
    errors.push("ADDA_OIDC_ALLOW_HTTP_LOOPBACK is lab/test-only and refused outside lab mode");

  const logLevel = env.ADDA_LOG_LEVEL ?? "info";
  if (!["debug", "info", "warn", "error"].includes(logLevel))
    errors.push("ADDA_LOG_LEVEL must be debug|info|warn|error");

  // P01 trusted-proxy wiring: ADDA_TRUSTED_PROXIES is a comma list
  // of exact proxy IPs whose X-Forwarded-For http.mjs may honour
  // for ceremony source attribution. Unset/empty = trust nobody
  // (pre-wiring behaviour: socket peer is the source). Any invalid
  // entry is a startup error, never a silent widen/narrow of
  // trust. No CIDR. Caveat: trusting loopback lets any local
  // process assert XFF; acceptable only while the app stays
  // loopback-only behind the edge and local processes are trusted.
  let trustedProxies = new Set();
  try {
    trustedProxies = parseTrustedProxies(env.ADDA_TRUSTED_PROXIES ?? "");
  } catch {
    errors.push("ADDA_TRUSTED_PROXIES must be a comma list of exact IP addresses");
  }

  if (errors.length) {
    const err = new Error("Invalid configuration: " + errors.join("; "));
    err.code = "invalid_config";
    err.errors = errors;
    throw err;
  }
  const config = { mode, deployed, port, oidc, flags, logLevel,
    idp: idp || null, appLinkHost: appLinkHost || null, registration,
    mlsRetentionDays, mlsRetentionDryRun };
  // Avoid returning credentials from JSON.stringify or console.log.
  Object.defineProperty(config, "trustedProxies", { value: trustedProxies });
  return Object.defineProperty(config, "databaseUrl", { value: databaseUrl });
}

// REV-05 hardening: ADDA_WORKER_TICK_MS=abc previously parsed to
// NaN, Math.max(1000, NaN) is NaN, and setInterval(fn, NaN) fires
// every ~1 ms — a self-inflicted database hammer. Parse strictly:
// finite integer clamped to 1 s..1 h, anything else is the default.
export function workerTickMs(env = process.env) {
  // REV-13: non-object env crashed instead of defaulting.
  if (!env || typeof env !== "object") return 5000;
  // B51-C: a throwing getter crashed the entrypoint raw after
  // listen(); unreadable is the same default as unset.
  let raw;
  try { raw = env.ADDA_WORKER_TICK_MS; } catch { return 5000; }
  // REV-12: decimal-digit strings only. Number() coercion made
  // null/true/[] clamp to the 1 s floor and ["2000"]/"0x1000"
  // parse as ticks; anything else is the default.
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return 5000;
  const n = Number(raw);
  return Math.min(3_600_000, Math.max(1000, Math.floor(n)));
}

// Privacy-preserving structured log line: fixed fields only, never
// message text, tokens, envelopes or request bodies. P01 defence
// in depth: fields pass redactForLog() before the allowlist, so a
// sensitive key (code/token/state/sub/...) is redacted first and
// then dropped by the safe-shape check; error codes log as
// error_code, never code (ceremony code is the auth code).
// level/event are pinned to safe shapes (previously passed raw).
export function logLine(level, event, fields = {}) {
  const safeLevel = ["debug", "info", "warn", "error"].includes(level)
    ? level : "info";
  const safeEvent = typeof event === "string" &&
    /^[a-z0-9_]{1,64}$/.test(event) ? event : "invalid_event";
  const redacted = redactForLog(
    fields && typeof fields === "object" && !Array.isArray(fields)
      ? fields : {});
  const safe = {};
  for (const [k, v] of Object.entries(redacted))
    if (["op", "error_code", "status", "ms", "count", "epoch"].includes(k) &&
        (typeof v === "number" || typeof v === "boolean" ||
         (typeof v === "string" && /^[a-z0-9_:-]{1,64}$/.test(v))))
      safe[k] = v;
  return JSON.stringify(
    { ts: new Date().toISOString(), level: safeLevel, event: safeEvent, ...safe });
}

// Readiness: database reachable + migrations applied. Liveness is
// process-only (/healthz). Returns booleans, never connection details.
export async function readiness(database) {
  try {
    // B51-C: pin transaction/query once (intrinsic bind: a
    // provider function's own bind/call may return another
    // function than the one validated), and snapshot the count
    // row exactly once -- BB3 validated row.n, then destructured
    // it again, so a flipping getter returned an arbitrary blob
    // as `migrations` in the readiness body (B32-B BB3: only a
    // sane count row is reported; anything else fails closed).
    // B63-C: array database/client/row reported ready.
    const transaction = database &&
        typeof database === "object" && !Array.isArray(database)
      ? database.transaction : null;
    if (typeof transaction !== "function")
      return { ready: false, migrations: 0 };
    return await Function.prototype.bind.call(transaction, database)(
      async (db) => {
      const query = db && typeof db === "object" &&
        !Array.isArray(db) ? db.query : null;
      if (typeof query !== "function")
        return { ready: false, migrations: 0 };
      const result = await Function.prototype.bind.call(query, db)(
        "SELECT count(*)::int AS n, min(version) AS first, max(version) AS v FROM orbit_migrations");
      const rows = result?.rows;
      const row = Array.isArray(rows) && rows.length === 1
        ? rows[0] : null;
      if (!row || typeof row !== "object" || Array.isArray(row))
        return { ready: false, migrations: 0 };
      const n = row.n, first = row.first, v = row.v;
      const countOk = (x) => Number.isSafeInteger(x) && x >= 0;
      if (!countOk(n) ||
          !(first === null || countOk(first)) ||
          !(v === null || countOk(v)))
        return { ready: false, migrations: 0 };
      return { ready: first === 1 && n === schemaVersion && v === schemaVersion,
        migrations: n };
    });
  } catch {
    return { ready: false, migrations: 0 };
  }
}

// Never migrate an arbitrary DATABASE_URL inherited from an operator's shell.
export function disposableStagingUrl(env) {
  // REV-13: capture the ack once (getter cannot flip it between
  // loadConfig's snapshot and this check); loadConfig refuses
  // non-object env as invalid_config.
  // B51-C: a throwing ack getter crashed raw, and a flip
  // (throw, then "1" for loadConfig's snapshot) could still
  // return the URL. Unreadable ack is no ack: pinned refusal.
  let ack;
  try {
    ack = env && typeof env === "object"
      ? env.ADDA_ALLOW_LOCAL_DB : undefined;
  } catch {
    throw new Error("Expected local disposable adda_staging database on port 54329");
  }
  const config = loadConfig(env);
  const db = URL.parse(config.databaseUrl);
  // REV-14: a unix-socket host is local (above) but is not the
  // disposable TCP staging database this guard exists to pin.
  let socketHost = false;
  try {
    socketHost = decodeURIComponent(db?.hostname ?? "").startsWith("/");
  } catch { /* malformed encoding: checks below refuse */ }
  if (config.mode !== "staging" || ack !== "1" || socketHost ||
      !db || !isLocalHostname(db.hostname) || db.pathname !== "/adda_staging" ||
      db.search || db.hash || db.port !== "54329")
    throw new Error("Expected local disposable adda_staging database on port 54329");
  return config.databaseUrl;
}
