// MB06 staging configuration validation. Fail closed: a staging or
// production process must refuse to start on missing/weak config
// instead of silently falling back to lab defaults. Secrets are
// validated for presence/shape only and never logged or returned.
import { createHash, createHmac } from "node:crypto";
import { domainToASCII, domainToUnicode } from "node:url";
import { schemaVersion } from "./database.mjs";
import { parseFlags, PROTOTYPE_FEATURES } from "./flags.mjs";
import { bindAddressClass, normalizeIp, parseTrustedProxies } from
  "./source-attribution.mjs";
import { redactForLog } from "./log-redaction.mjs";
import { resolveFileSecret, spliceDatabasePassword }
  from "./secret-file.mjs";

// B72-C: Object.prototype pollution must not supply
// wiring values the caller never set (exact-shape
// checks stop at Object.prototype, plain reads
// inherited the polluted fields). Values inherited
// from a caller's own prototype still count (REV-13);
// only the polluted root prototype is ignored. The
// value is read exactly once.
const ownValue = (obj, key) => {
  for (let o = obj; o && o !== Object.prototype;
      o = Object.getPrototypeOf(o))
    if (Object.prototype.hasOwnProperty.call(o, key))
      return obj[key];
  return undefined;
};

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
      "yourserver", "yourwebsite", "mywebsite",
      // B70-A: bare template labels ("id.yourapp.com",
      // "id.company.com", "id.sample.com", "id.demo.com")
      // passed as real provider hosts; only hyphenated/
      // prefixed forms were refused.
      // B70-B: change-me/todo/foobar/yourapp and
      // domain-name/app-name template labels.
      // B70-C: template name labels.
      "yourweb", "myweb", "yourapp", "myapp", "appname", "company",
      "organization", "website", "sample", "demo", "fake", "dummy",
      "mock", "stub", "sandbox", "changeme", "todo", "lorem",
      "temporary", "insert", "xxx", "foo", "test", "change-me",
      "foobar", "domain-name", "app-name", "domainname", "websitename",
"companyname", "sitename", "yourname",
// B71-A+C union template name labels (deduped).
"yourbusiness", "company-name", "businessname",
"brandname", "productname", "projectname",
"ourapp", "theapp", "comingsoon",
"underconstruction", "yourbrand",
// B72-C: hyphenated name labels + squashed
// template labels (coming-soon, loremipsum,
// sampleapp) passed as real hosts.
"coming-soon", "under-construction",
"business-name", "brand-name", "yourcompanyname",
"mybusiness", "loremipsum", "sampleapp", "demoapp",
// B73-A: more template name labels.
// B73-C: squashed template labels + tbd/none/
// undefined/null labels passed as real hosts.
      "name-goes-here", "yourbrandname", "brand-name-here",
      "company-website", "my-organisation", "organisation-name",
      "organization-name", "yourorganisation", "myorganisation", "tbd",
      "none", "undefined", "null", "yourdomainname", "yourwebsitename",
      "insertname", "companywebsite", "businesswebsite",
      "samplewebsite", "demowebsite", "testwebsite", "placeholdertext",
      // B74-A: more template labels.
      "domain-name-here", "put-name-here", "lorem-ipsum",
      "fill-in-name", "to-be-determined", "work-in-progress",
      "prototype", "unnamed", "untitled", "no-name", "noname"].includes(label) ||
    /^your-[a-z0-9-]+$/.test(label) ||
    /^(my|our|the)-(domain|site|host|server|company|website|app|business|organisation|organization)$/
      .test(label) ||
  /^\d+(sample|demo|test|fake|dummy|mock|stub|sandbox|temp|temporary|insert|todo|changeme|lorem|foo|xxx|company|placeholder|example)$/.test(label) ||
    // B69-B: numbered/prefixed/suffixed template labels
    // ("example1", "placeholder123", "test-domain",
    // "demo-domain", "fake-domain", "insert-domain",
    // "domain-here") passed as real provider hosts.
    /^(example|placeholder|yourdomain|mydomain|mysite|yoursite|mywebsite|yourwebsite|myapp|yourapp|sample|demo|test|fake|dummy|mock|stub|sandbox|temp|temporary|insert|todo|changeme|lorem|foo|xxx|company|organization|appname|domainname|websitename|companyname|sitename|yourname|comingsoon|underconstruction|yourbusiness|businessname|yourbrand|brandname)-?\d+$/
      .test(label) ||
    /^(placeholder|example|sample|test|demo|fake|temp|dummy|fixture|insert|enter|replace|todo)-[a-z0-9-]+$/
      .test(label) ||
    /^(domain|site|host|server|website|app|name|company|brand|business|organization|product|project|service|platform|client|customer|account|user)-here$/
      .test(label) ||
    // B70-B: numbered generic labels (domain123) and
    // template-suffix labels (adda-example,
    // adda-placeholder) passed as real hosts.
/^(domain|website|hostname|site|host|server|company|demo|sample|test|app|fake|dummy|todo|changeme|acme|contoso|globex|initech|brand|business|product|project|service|platform|portal|client|customer|account|user|organization)\d+$/.test(label) ||
    // B73-B: brand/website/mock-company template
  // labels and numbered your-company labels.
  /^(my|your|our|the)-brand(-name)?$/.test(label) ||
  /^(company|business|brand|product|project|organization)-website$/.test(label) ||
  /^website-name$/.test(label) ||
  /^(domain|brand|company|business|website|site|host|name)-name-here$/.test(label) ||
  /^mock-(company|domain|site|website|app|business)$/.test(label) ||
  /^your(company|business|brand|website|domain|site|app)\d+$/.test(label) ||
  /-(example|placeholder|sample|dummy|fixture|todo|changeme|change-me)$/
      .test(label) ||
  // B73-C: generic <head>-site/name/domain,
  // staging/dev/mock-...-site, squashed and
  // hyphenated *-here template labels.
  /^(company|business|website|site|domain|brand|app|product|project|service|platform|organization|account|customer|client|user|portal|host|server)-(site|website|name|domain)$/.test(label) ||
  /^(staging|dev|mock|stub|sandbox|changeme|lorem|foo|xxx|temp|temporary|new|add|type|put)-(site|website|domain|app|company|business|brand|name)$/.test(label) ||
  /^(a|an)-(company|site|website|domain|business|brand|app)$/.test(label) ||
  /^(yourname|name|company|brand|business|website|domain|site|app|logo|text|content|image|picture)here$/.test(label) ||
  /^(photo|logo|text|content|image|picture)-here$/.test(label) ||
  // B74-B: *-goes-here, foo-bar-baz/hello-world,
  // generic-/some- and under-construction template
  // labels passed as real hosts.
  /^(company|business|brand|website|site|domain|name)-goes-here$/.test(label) ||
  /^(foo-bar-baz|hello-world|generic-(company|website|site|domain|brand|business)|some-(company|website|site|domain|brand|business)|website-under-construction|site-under-construction|coming-soon-page|page-coming-soon|default-(website|site|domain))$/.test(label) ||
  // B74-C: default/generic/this/some/any,
  // coming-soon-page, my-own-*, fill-* labels.
  /^(default|generic|this|some|any)-(company|site|website|domain|business|brand|app|name|host|server)$/.test(label) ||
  /^(coming-soon|under-construction)-(page|site|website)$/.test(label) ||
  /^site-under-construction$/.test(label) ||
  /^(my|our|the)-own-(domain|site|website|company|app)$/.test(label) ||
  /^fill-(name|domain|site|website|company|brand|product|service|platform)$/.test(label) ||
  // B75-A: product/service/platform template
  // labels, *-name-here, fill-in-the-blank,
  // tbd and coming-soon-domain labels.
  /^(our|the)-(product|service|platform)$/.test(label) ||
  /^(product|service|platform|app)-name-here$/.test(label) ||
  /^(fill-in-the-blank|blank-name)$/.test(label) ||
  /^tbd-(domain|site|website|company|business|brand|app|product)$/.test(label) ||
  /^(domain|site|website|company|app|product)-tbd$/.test(label) ||
  /^(coming-soon|under-construction)-(domain|app|company|business|brand|product)$/.test(label) ||
  /^(default|generic|this|some|any)-(product|service|platform)$/.test(label) ||
  /^(my|our|the)-own-(product|service|platform)$/.test(label) ||
  /^fill-(name|domain|site|website|company|brand)$/.test(label) ||
  // B75-B: *-goes-here and is-a-*/is-an-*/dyndns-*
  // template/dynamic labels passed as real hosts.
  /^(text|logo|image|content|picture)-goes-here$/.test(label) ||
  /^(is-an?|dyndns)-[a-z0-9-]+$/.test(label);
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
  // B70-B: registrable template/example-company label
  // (website.com, site.com, host.com, acme.com,
  // contoso.com, fabrikam.com, myapp.com); the same
  // word as a subdomain of a real domain stays allowed.
  if (["website", "site", "host", "acme", "contoso",
      "fabrikam", "northwind", "myapp", "globex", "initech",
      // B73-A: fictional-company registrable labels.
      // B73-B: more example-company labels.
      "wayne", "stark", "cyberdyne", "tyrell", "weyland", "oscorp",
      "hooli", "piedpiper", "dundermifflin", "soylent", "umbrella",
      // B74-A: more fictional-company labels.
      // B74-B: more fictional-company labels.
      "lexcorp", "vault-tec", "blackmesa", "aperture",
      "massivedynamic", "vandelay", "kramerica", "spacely", "wonka",
      "vought", "bluth", "hogwarts", "westeros", "black-mesa",
      "dunder-mifflin", "weyland-yutani", "pied-piper",
      // B75-A: more fictional-company labels.
      // B75-C: more fictional-company labels.
      "massive-dynamic", "adventure-works", "tailspin", "wingtip",
      "proseware", "litware", "momcorp", "planet-express", "encom",
      "shinra", "robco", "nuka-cola", "rekall", "initrode",
      "prestige-worldwide", "krusty-burger", "genco", "wakanda",
      "atlantis", "camelot", "narnia", "mordor", "asgard", "genovia",
      "freedonia", "elbonia", "latveria", "sokovia", "gotham",
      "metropolis", "daily-planet", "buy-n-large", "skynet",
      "aperture-science", "parasol", "blue-sun", "yutani", "abstergo",
      "blume", "dedsec", "nerv", "seele", "section-9"]
      .includes(labels.at(-2))) return true;
  // B71-A: example-company with a corporate suffix
  // (acme-inc.com, contoso-ltd.com) registrable label.
  if (/^(acme|contoso|fabrikam|northwind|globex|initech|umbrella|wayne|stark|cyberdyne|tyrell|weyland|oscorp|hooli|lexcorp|blackmesa|aperture|vandelay|kramerica|spacely|wonka|vought|bluth|dunder-mifflin|black-mesa|weyland-yutani|pied-piper|lex|adventure-works|tailspin|wingtip|proseware|litware|momcorp|planet-express|encom|shinra|robco|nuka-cola|rekall|initrode|prestige-worldwide|krusty-burger|genco)-(inc|ltd|llc|corp|company|industries|enterprises|traders|corporation|systems|solutions|technologies|labs|holdings|international|global|industrial|electric|power|energy|dynamics|media|foods|airlines|motors|pharma|biotech|robotics)$/
        .test(labels.at(-2) ?? "") ||
      /^(acme|contoso|fabrikam|northwind|globex|initech|wayne|stark|cyberdyne|tyrell|weyland|oscorp|hooli|lexcorp|blackmesa|aperture|vandelay|kramerica|spacely|wonka|vought|bluth|lex|adventure-works|tailspin|wingtip|proseware|litware|momcorp|planet-express|encom|shinra|robco|nuka-cola|rekall|initrode|prestige-worldwide|krusty-burger|genco)(-(inc|ltd|llc|corp|company|group|tech|labs|co|corporation|holdings|systems|electric|industries)-?\d*|\d+)$/
      .test(labels.at(-2) ?? "")) return true;
  // B70-C: ephemeral tunnel subdomains are not a
  // registrable IdP/App-Link host either.
  if (["ngrok.io", "ngrok-free.app", "ngrok.app",
      "trycloudflare.com", "loca.lt", "serveo.net",
      "duckdns.org", "no-ip.com", "dyndns.org",
      "glitch.me", "replit.app", "hf.space",
      "streamlit.app",
      // B72-A: more tunnel/dynamic-DNS/dev hosts.
      // B72-B: more tunnel/dynamic-DNS suffixes
      // (localhost.run/pinggy/ts.net tunnels,
      // ddns/no-ip/hopto/zapto/sytes/dynu/mooo/
      // gotdns/homeip dynamic DNS) passed non-lab.
// B72-C: more tunnel/dynamic-DNS
// suffixes (localtunnel/bore/cfargotunnel/
// ts.net/dynu/noip/...) are not registrable
// hosts either.
      "ts.net", "pinggy.link", "pinggy.io", "bore.pub",
      "localtunnel.me", "zrok.io", "tunnelmole.net", "ddns.net",
      "hopto.org", "zapto.org", "sytes.net", "noip.com", "dynu.com",
      "dynv6.net", "afraid.org", "serveousercontent.com",
      "instatunnel.my", "ngrok-free.dev", "devtunnels.ms",
      "github.dev", "gitpod.io", "codespaces.dev", "localhost.run",
      "lhr.life", "no-ip.org", "mooo.com", "gotdns.ch", "homeip.net",
      "tunnelto.dev", "cfargotunnel.com", "expose.sh", "pagekite.me",
      "localxpose.io", "myftp.org", "freemyip.com", "changeip.com",
      // B73-A: wildcard-DNS/dynamic-DNS/request-bin
      // hosts (nip.io/sslip.io/lvh.me wildcard DNS,
      // freeddns/ddnsfree/dynns/myddns dynamic DNS,
      // webhook.site/requestbin/pipedream/beeceptor/
      // mocky/postman-echo/httpbin test endpoints).
      // B73-B: more DDNS/tunnel suffixes.
      // B73-C: wildcard-DNS/dynamic-DNS/router-DDNS
      // suffixes are not registrable hosts either.
      "freeddns.org", "ddnsfree.com", "dynns.com", "myddns.me",
      "tunnel.dev", "localhost.direct", "lvh.me", "nip.io", "sslip.io",
      "xip.io", "traefik.me", "vcap.me", "webhook.site",
      "requestbin.com", "pipedream.net", "beeceptor.com", "mocky.io",
      "postman-echo.com", "httpbin.org", "dedyn.io", "nsupdate.info",
      "spdns.org", "dynu.net", "dnsdynamic.org", "servegame.com",
      "redirectme.net", "no-ip.biz", "dyndns.com", "ddns.org",
      "myfritz.net", "synology.me", "asuscomm.com", "tplinkdns.com",
      "localtest.me", "telebit.cloud", "dyn.com", "now-dns.com",
      "dlinkddns.com", "myqnapcloud.com", "fritz.net", "localcan.dev",
      "cpolar.io", "cpolar.top", "natappfree.cc",
      // B74-A: request-bin/dynamic-DNS hosts.
      // B74-B: more DDNS/webhook/wildcard hosts.
      // B74-C: wildcard-localhost/request-bin/
      // dynamic-DNS suffixes likewise.
      "requestcatcher.com", "hookbin.com", "putsreq.com",
      "mockbin.org", "noip.me", "ddns.me", "dyndns-home.com",
      "selfip.com", "homeunix.com", "is-a-geek.com", "doesntexist.com",
      "mine.nu", "ath.cx", "bounceme.net", "ddnsgeek.com", "ipv64.net",
      "dyn.ee", "webhookrelay.com", "smee.io", "mockapi.io",
      "localho.st", "local.gd", "webhook.cool", "postb.in",
      // B75-B: more DDNS/request-bin hosts.
      "dnsexit.com", "entrydns.net", "webhookinbox.com", "mockable.io", "reqres.in", "httpbingo.org", "requestinspector.com", "ddnss.de", "spdyn.de", "selfhost.eu", "ipv64.de", "no-ip.ca", "changeip.org",
      "httpbun.com", "no-ip.net", "dynalias.com", "dynalias.net",
      "dnsalias.com", "dnsalias.net", "myvnc.com", "serveftp.com",
      "chickenkiller.com", "crabdance.com", "kozow.com",
      "loseyourip.com", "ooguy.com", "theworkpc.com",
      // B75-A: more dynamic-DNS/request-bin hosts.
      // B75-C: FreeDNS/dynamic-DNS suffixes likewise.
      "selfip.biz", "selfip.net", "homelinux.com", "homelinux.net",
      "dyndns.biz", "dyndns.info", "dyndns.tv", "gotdns.org",
      "is-a-chef.com", "is-an-engineer.com", "is-an-accountant.com",
      "dnsdojo.com", "dontexist.com", "doomdns.com",
      "dyndns-at-home.com", "dyndns-blog.com", "dyndns-free.com",
      "dyndns-ip.com", "dyndns-mail.com", "dyndns-office.com",
      "dyndns-remote.com", "dyndns-server.com", "dyndns-web.com",
      "getmyip.com", "requestbin.io", "mockbin.com",
      "webhook-test.com", "strangled.net", "ignorelist.com",
      "casacam.net", "twilightparadox.com", "dnsdynamic.com",
      "homedns.org", "servebeer.com", "servebbs.com", "servehttp.com",
      "servepics.com", "servequake.com", "minidns.net"].some(
      (t) => host.endsWith("." + t))) return true;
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
      // B70-B: tunnel/dynamic-DNS and free-hosting
      // bare suffixes, CentralNic-style co.com/uk.com
      // and the amazonaws.com apex.
      // B70-C: more bare public suffixes + ephemeral
      // tunnel/platform hosts (no registrable domain
      // to own, or a tunnel endpoint, as written).
      "cloudfunctions.net", "ngrok.io", "ngrok-free.app",
      "trycloudflare.com", "duckdns.org", "amazonaws.com",
      "blogspot.com", "wordpress.com", "co.com", "uk.com", "us.com",
      "eu.com", "de.com", "loca.lt", "serveo.net", "no-ip.com",
      "dyndns.org", "gov.uk", "nhs.uk", "me.uk", "sch.uk", "net.uk",
      "ltd.uk", "plc.uk", "edu.sg", "gov.sg", "ac.nz", "school.nz",
"glitch.me", "replit.app", "hf.space", "streamlit.app",
// B71-A+B union bare public suffixes (deduped).
"org.in", "gov.in", "ac.in", "edu.pk", "gov.pk", "org.pk", "net.pk",
"net.in", "org.il", "asn.au", "org.nz", "net.nz",
"org.sg", "net.za",
      // B72-A: more bare suffixes + tunnel apexes.
// B72-B: more bare ccSLDs and the tunnel/
// dynamic-DNS apexes above (no registrable
// domain to own as written).
// B72-C: bare tunnel/dynamic
// suffixes above.
      "com.kh", "com.mm", "co.ke", "com.ng", "co.tz", "com.gh",
      "ts.net", "pinggy.link", "pinggy.io", "bore.pub",
      "localtunnel.me", "zrok.io", "tunnelmole.net", "ddns.net",
      "hopto.org", "zapto.org", "sytes.net", "noip.com", "dynu.com",
      "dynv6.net", "afraid.org", "serveousercontent.com",
      "instatunnel.my", "ngrok-free.dev", "devtunnels.ms",
      "github.dev", "gitpod.io", "codespaces.dev", "or.ke", "ac.ke",
      "org.ng", "org.gh", "or.tz", "org.kh", "org.mm", "gov.bn",
      "edu.bn", "com.fj", "org.fj", "localhost.run", "lhr.life",
      "no-ip.org", "mooo.com", "gotdns.ch", "homeip.net",
      "tunnelto.dev", "cfargotunnel.com", "expose.sh", "pagekite.me",
      "localxpose.io", "myftp.org", "freemyip.com", "changeip.com",
      // B73-A: wildcard-DNS/dynamic-DNS/request-bin
      // hosts (nip.io/sslip.io/lvh.me wildcard DNS,
      // freeddns/ddnsfree/dynns/myddns dynamic DNS,
      // webhook.site/requestbin/pipedream/beeceptor/
      // mocky/postman-echo/httpbin test endpoints).
      // B73-B: more DDNS/tunnel suffixes.
      // B73-B: more bare ccSLDs.
      // B73-C: bare tunnel apexes + bare ccSLDs.
      "freeddns.org", "ddnsfree.com", "dynns.com", "myddns.me",
      "tunnel.dev", "localhost.direct", "lvh.me", "nip.io", "sslip.io",
      "xip.io", "traefik.me", "vcap.me", "webhook.site",
      "requestbin.com", "pipedream.net", "beeceptor.com", "mocky.io",
      "postman-echo.com", "httpbin.org", "dedyn.io", "nsupdate.info",
      "spdns.org", "dynu.net", "dnsdynamic.org", "servegame.com",
      "redirectme.net", "no-ip.biz", "dyndns.com", "ddns.org",
      "myfritz.net", "synology.me", "asuscomm.com", "tplinkdns.com",
      "com.et", "co.ug", "com.tz", "gov.za", "edu.gh", "gov.ng",
      "edu.ng", "com.jm", "com.tt", "co.cr", "com.gt", "com.uy",
      "com.bo", "com.ec", "localtest.me", "telebit.cloud", "dyn.com",
      "now-dns.com", "dlinkddns.com", "myqnapcloud.com", "fritz.net",
      "localcan.dev", "cpolar.io", "cpolar.top", "natappfree.cc",
      // B74-A: request-bin/dynamic-DNS hosts.
      "requestcatcher.com", "hookbin.com", "putsreq.com",
      "mockbin.org", "noip.me", "ddns.me",
      "dyndns-home.com", "selfip.com", "homeunix.com",
      "is-a-geek.com", "doesntexist.com", "mine.nu",
      "ath.cx", "bounceme.net", "ddnsgeek.com",
      "co.bd", "org.np", "net.np", "org.lk", "org.my", "net.my",
      "org.th", "org.vn", "org.ph", "net.ph", "or.id", "web.id",
      "my.id", "biz.id", "sch.id", "ac.id", "go.id", "mil.id",
      "desa.id", "ponpes.id",
      // B74-A: more bare ccSLDs.
      // B74-B: more bare ccSLDs + tunnel apexes.
      // B74-C: bare tunnel apexes + bare ccSLDs.
      "com.py", "com.do", "com.hn", "com.ni", "com.sv", "com.pa",
      "co.ao", "com.mz", "com.na", "com.bw", "co.zm", "com.zw",
      "co.ve", "co.bw", "com.la", "com.mv", "com.qa", "com.kw",
      "org.hu", "com.ro", "ipv64.net", "dyn.ee", "webhookrelay.com",
      "smee.io", "requestcatcher.com", "hookbin.com", "mockapi.io",
      "localho.st", "local.gd", "webhook.cool", "putsreq.com",
      "postb.in", "mockbin.org", "httpbun.com", "no-ip.net", "noip.me",
      "ddns.me", "dynalias.com", "dynalias.net", "dnsalias.com",
      "dnsalias.net", "myvnc.com", "serveftp.com", "bounceme.net",
      "mine.nu", "chickenkiller.com", "crabdance.com", "kozow.com",
      "loseyourip.com", "ooguy.com", "theworkpc.com", "mil.bd",
      "firm.in", "ind.in", "gen.in", "res.in", "mil.in", "edu.my",
      "gov.my", "mil.my", "name.my", "ac.th", "go.th", "net.th",
      "or.th", "in.th", "net.vn", "edu.vn", "gov.vn", "info.vn",
      "pro.vn", "biz.vn", "name.vn", "edu.ph", "gov.ph", "mil.ph",
      "net.id", "gov.np", "edu.np", "mil.np", "name.np", "info.np",
      "pro.np", "net.lk", "edu.lk", "gov.lk", "sch.lk", "gob.pk",
      "com.bt", "org.af",
      // B75-A: more bare ccSLDs + tunnel apexes.
      // B75-B: more bare ccSLDs + DDNS apexes.
      // B75-C: more bare ccSLDs + dynamic apexes.
      "com.cu", "com.dz", "com.ma", "com.tn", "com.ly", "com.sd",
      "com.bb", "com.bz", "com.dm", "com.lc", "com.vc", "com.ag",
      "com.bs", "com.ky", "selfip.biz", "selfip.net", "homelinux.com",
      "homelinux.net", "dyndns.biz", "dyndns.info", "dyndns.tv",
      "gotdns.org", "is-a-chef.com", "is-an-engineer.com",
      "is-an-accountant.com", "dnsdojo.com", "dontexist.com",
      "doomdns.com", "dyndns-at-home.com", "dyndns-blog.com",
      "dyndns-free.com", "dyndns-ip.com", "dyndns-mail.com",
      "dyndns-office.com", "dyndns-remote.com", "dyndns-server.com",
      "dyndns-web.com", "getmyip.com", "requestbin.io", "mockbin.com",
      "webhook-test.com", "com.gy", "com.ht", "com.kn", "com.pr",
      "com.sr", "org.cu", "co.gg", "dnsexit.com", "entrydns.net",
      "webhookinbox.com", "mockable.io", "reqres.in", "httpbingo.org",
      "requestinspector.com", "ddnss.de", "spdyn.de", "selfhost.eu",
      "ipv64.de", "no-ip.ca", "changeip.org", "com.th", "net.la",
      "org.la", "edu.la", "com.bn", "net.bn", "com.tl", "com.mo",
      "net.hk", "org.hk", "net.tw", "org.tw", "net.cn", "org.cn",
      "ac.cn", "com.kr", "or.kr", "ac.kr", "com.jp", "or.jp", "ac.jp",
      "ne.jp", "com.nz", "com.za", "com.ke", "com.ae", "net.ae",
      "com.om", "com.jo", "com.lb", "ac.il", "net.tr", "org.tr",
      "net.ru", "org.ru", "net.ua", "org.ua", "net.pl", "org.pl",
      "net.cz", "org.cz", "com.gr", "net.gr", "org.gr", "com.pt",
      "net.pt", "org.pt", "com.es", "net.es", "org.es", "com.it",
      "net.it", "org.it", "com.fr", "net.fr", "org.fr", "com.de",
      "net.de", "org.de", "net.br", "org.br", "org.mx", "net.ar",
      "org.ar", "net.co", "org.co", "net.pe", "org.pe", "com.cl",
      "net.cl", "org.cl", "net.ve", "org.ve", "strangled.net",
      "ignorelist.com", "casacam.net", "twilightparadox.com",
      "dnsdynamic.com", "homedns.org", "servebeer.com", "servebbs.com",
      "servehttp.com", "servepics.com", "servequake.com", "minidns.net"].includes(host))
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
      // B70-B: .tor/.i2p non-DNS naming TLDs.
      "nft", "dao", "cyb", "frl", "uu", "dyn", "tor",
      // B71-A: .lib non-DNS naming TLD.
      // B72-B: more non-DNS naming TLDs.
      "i2p", "lib", "free", "gnu", "dns", "mesh", "overlay", "zt",
      "blockchain", "bitcoin",
      // B73-B: more non-DNS naming TLDs.
      "hns", "ipfs", "ens", "handshake",
      // B74-A: more non-DNS naming TLDs.
      // B74-B: more non-DNS naming TLDs.
      "sol", "kred", "luxe", "ipns", "polygon", "dweb", "web3",
      // B75-A: more non-DNS naming TLDs.
      "hi", "klever", "pog", "privacy",
      "unstoppable", "ti", "badass"].some(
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
      "wallet", "nft", "dao", "cyb", "frl", "uu", "dyn",
      // B72-B: more non-DNS naming TLDs.
      "tor", "i2p", "lib", "free", "gnu", "dns", "mesh", "overlay",
      "zt", "blockchain", "bitcoin",
      // B73-B: more non-DNS naming TLDs.
      "hns", "ipfs", "ens", "handshake",
      // B74-A: more non-DNS naming TLDs.
      // B74-B: more non-DNS naming TLDs.
      "sol", "kred", "luxe", "ipns", "polygon", "dweb", "web3",
      // B75-A: more non-DNS naming TLDs.
      "hi", "klever", "pog", "privacy",
      "unstoppable", "ti", "badass"]
      .includes(labels.at(-1)) ||
    // B70-B: registrable template/example-company
    // label (db.acme.com), provider-host parity.
    ["website", "site", "host", "acme", "contoso",
      "fabrikam", "northwind", "myapp", "globex", "initech",
      // B73-A: fictional-company registrable labels.
      // B73-B: more example-company labels.
      "wayne", "stark", "cyberdyne", "tyrell", "weyland", "oscorp",
      "hooli", "piedpiper", "dundermifflin", "soylent", "umbrella",
      // B74-A: more fictional-company labels.
      // B74-B: more fictional-company labels.
      "lexcorp", "vault-tec", "blackmesa", "aperture",
      "massivedynamic", "vandelay", "kramerica", "spacely", "wonka",
      "vought", "bluth", "hogwarts", "westeros", "pied-piper",
      "black-mesa", "dunder-mifflin", "weyland-yutani",
      // B75-A: more fictional-company labels.
      // B75-C: more fictional-company labels.
      "massive-dynamic", "adventure-works", "tailspin", "wingtip",
      "proseware", "litware", "momcorp", "planet-express", "encom",
      "shinra", "robco", "nuka-cola", "rekall", "initrode",
      "prestige-worldwide", "krusty-burger", "genco", "wakanda",
      "atlantis", "camelot", "narnia", "mordor", "asgard", "genovia",
      "freedonia", "elbonia", "latveria", "sokovia", "gotham",
      "metropolis", "daily-planet", "buy-n-large", "skynet",
      "aperture-science", "parasol", "blue-sun", "yutani", "abstergo",
      "blume", "dedsec", "nerv", "seele", "section-9"]
      .includes(labels.at(-2)) ||
    // B71-A: example-company corporate suffix DB host.
    /^(acme|contoso|fabrikam|northwind|globex|initech|umbrella|wayne|stark|cyberdyne|tyrell|weyland|oscorp|hooli|lexcorp|blackmesa|aperture|vandelay|kramerica|spacely|wonka|vought|bluth|dunder-mifflin|black-mesa|weyland-yutani|pied-piper|lex|adventure-works|tailspin|wingtip|proseware|litware|momcorp|planet-express|encom|shinra|robco|nuka-cola|rekall|initrode|prestige-worldwide|krusty-burger|genco)-(inc|ltd|llc|corp|company|industries|enterprises|traders|corporation|systems|solutions|technologies|labs|holdings|international|global|industrial|electric|power|energy|dynamics|media|foods|airlines|motors|pharma|biotech|robotics)$/
          .test(labels.at(-2) ?? "") ||
        /^(acme|contoso|fabrikam|northwind|globex|initech|wayne|stark|cyberdyne|tyrell|weyland|oscorp|hooli|lexcorp|blackmesa|aperture|vandelay|kramerica|spacely|wonka|vought|bluth|lex|adventure-works|tailspin|wingtip|proseware|litware|momcorp|planet-express|encom|shinra|robco|nuka-cola|rekall|initrode|prestige-worldwide|krusty-burger|genco)(-(inc|ltd|llc|corp|company|group|tech|labs|co|corporation|holdings|systems|electric|industries)-?\d*|\d+)$/
      .test(labels.at(-2) ?? "") ||
    // B70-C: tunnel DB host (see above).
    ["ngrok.io", "ngrok-free.app", "ngrok.app",
        "trycloudflare.com", "loca.lt", "serveo.net",
        "duckdns.org", "no-ip.com", "dyndns.org",
        "glitch.me", "replit.app", "hf.space",
        "streamlit.app",
      // B72-A: more tunnel/dynamic-DNS/dev hosts.
      // B72-B: more tunnel/dynamic-DNS suffixes
      // (localhost.run/pinggy/ts.net tunnels,
      // ddns/no-ip/hopto/zapto/sytes/dynu/mooo/
      // gotdns/homeip dynamic DNS) passed non-lab.
// B72-C: more tunnel/dynamic-DNS
// suffixes (localtunnel/bore/cfargotunnel/
// ts.net/dynu/noip/...) are not registrable
// hosts either.
      "ts.net", "pinggy.link", "pinggy.io", "bore.pub",
      "localtunnel.me", "zrok.io", "tunnelmole.net", "ddns.net",
      "hopto.org", "zapto.org", "sytes.net", "noip.com", "dynu.com",
      "dynv6.net", "afraid.org", "serveousercontent.com",
      "instatunnel.my", "ngrok-free.dev", "devtunnels.ms",
      "github.dev", "gitpod.io", "codespaces.dev", "localhost.run",
      "lhr.life", "no-ip.org", "mooo.com", "gotdns.ch", "homeip.net",
      "tunnelto.dev", "cfargotunnel.com", "expose.sh", "pagekite.me",
      "localxpose.io", "myftp.org", "freemyip.com", "changeip.com",
      // B73-A: wildcard-DNS/dynamic-DNS/request-bin
      // hosts (nip.io/sslip.io/lvh.me wildcard DNS,
      // freeddns/ddnsfree/dynns/myddns dynamic DNS,
      // webhook.site/requestbin/pipedream/beeceptor/
      // mocky/postman-echo/httpbin test endpoints).
      // B73-B: more DDNS/tunnel suffixes.
      // B73-C: wildcard-DNS/dynamic-DNS/router-DDNS
      // suffixes are not registrable hosts either.
      "freeddns.org", "ddnsfree.com", "dynns.com", "myddns.me",
      "tunnel.dev", "localhost.direct", "lvh.me", "nip.io", "sslip.io",
      "xip.io", "traefik.me", "vcap.me", "webhook.site",
      "requestbin.com", "pipedream.net", "beeceptor.com", "mocky.io",
      "postman-echo.com", "httpbin.org", "dedyn.io", "nsupdate.info",
      "spdns.org", "dynu.net", "dnsdynamic.org", "servegame.com",
      "redirectme.net", "no-ip.biz", "dyndns.com", "ddns.org",
      "myfritz.net", "synology.me", "asuscomm.com", "tplinkdns.com",
      "localtest.me", "telebit.cloud", "dyn.com", "now-dns.com",
      "dlinkddns.com", "myqnapcloud.com", "fritz.net", "localcan.dev",
      "cpolar.io", "cpolar.top", "natappfree.cc",
      // B74-A: request-bin/dynamic-DNS hosts.
      // B74-B: more DDNS/webhook/wildcard hosts.
      // B74-C: wildcard-localhost/request-bin/
      // dynamic-DNS suffixes likewise.
      "requestcatcher.com", "hookbin.com", "putsreq.com",
      "mockbin.org", "noip.me", "ddns.me", "dyndns-home.com",
      "selfip.com", "homeunix.com", "is-a-geek.com", "doesntexist.com",
      "mine.nu", "ath.cx", "bounceme.net", "ddnsgeek.com", "ipv64.net",
      "dyn.ee", "webhookrelay.com", "smee.io", "mockapi.io",
      "localho.st", "local.gd", "webhook.cool", "postb.in",
      // B75-B: more DDNS/request-bin hosts.
      "dnsexit.com", "entrydns.net", "webhookinbox.com", "mockable.io", "reqres.in", "httpbingo.org", "requestinspector.com", "ddnss.de", "spdyn.de", "selfhost.eu", "ipv64.de", "no-ip.ca", "changeip.org",
      "httpbun.com", "no-ip.net", "dynalias.com", "dynalias.net",
      "dnsalias.com", "dnsalias.net", "myvnc.com", "serveftp.com",
      "chickenkiller.com", "crabdance.com", "kozow.com",
      "loseyourip.com", "ooguy.com", "theworkpc.com",
      // B75-A: more dynamic-DNS/request-bin hosts.
      // B75-C: FreeDNS/dynamic-DNS suffixes likewise.
      "selfip.biz", "selfip.net", "homelinux.com", "homelinux.net",
      "dyndns.biz", "dyndns.info", "dyndns.tv", "gotdns.org",
      "is-a-chef.com", "is-an-engineer.com", "is-an-accountant.com",
      "dnsdojo.com", "dontexist.com", "doomdns.com",
      "dyndns-at-home.com", "dyndns-blog.com", "dyndns-free.com",
      "dyndns-ip.com", "dyndns-mail.com", "dyndns-office.com",
      "dyndns-remote.com", "dyndns-server.com", "dyndns-web.com",
      "getmyip.com", "requestbin.io", "mockbin.com",
      "webhook-test.com", "strangled.net", "ignorelist.com",
      "casacam.net", "twilightparadox.com", "dnsdynamic.com",
      "homedns.org", "servebeer.com", "servebbs.com", "servehttp.com",
      "servepics.com", "servequake.com", "minidns.net"].some(
      (t) => host.endsWith("." + t)) ||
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
      // B70-B: tunnel/dynamic-DNS and free-hosting
      // bare suffixes, CentralNic-style co.com/uk.com
      // and the amazonaws.com apex.
      // B70-C: more bare public suffixes + ephemeral
      // tunnel/platform hosts (no registrable domain
      // to own, or a tunnel endpoint, as written).
      "cloudfunctions.net", "ngrok.io", "ngrok-free.app",
      "trycloudflare.com", "duckdns.org", "amazonaws.com",
      "blogspot.com", "wordpress.com", "co.com", "uk.com", "us.com",
      "eu.com", "de.com", "loca.lt", "serveo.net", "no-ip.com",
      "dyndns.org", "gov.uk", "nhs.uk", "me.uk", "sch.uk", "net.uk",
      "ltd.uk", "plc.uk", "edu.sg", "gov.sg", "ac.nz", "school.nz",
"glitch.me", "replit.app", "hf.space", "streamlit.app",
// B71-A+B union bare public suffixes (deduped).
"org.in", "gov.in", "ac.in", "edu.pk", "gov.pk", "org.pk", "net.pk",
"net.in", "org.il", "asn.au", "org.nz", "net.nz",
"org.sg", "net.za",
      // B72-A: more bare suffixes + tunnel apexes.
// B72-B: more bare ccSLDs and the tunnel/
// dynamic-DNS apexes above (no registrable
// domain to own as written).
// B72-C: bare tunnel/dynamic
// suffixes above.
      "com.kh", "com.mm", "co.ke", "com.ng", "co.tz", "com.gh",
      "ts.net", "pinggy.link", "pinggy.io", "bore.pub",
      "localtunnel.me", "zrok.io", "tunnelmole.net", "ddns.net",
      "hopto.org", "zapto.org", "sytes.net", "noip.com", "dynu.com",
      "dynv6.net", "afraid.org", "serveousercontent.com",
      "instatunnel.my", "ngrok-free.dev", "devtunnels.ms",
      "github.dev", "gitpod.io", "codespaces.dev", "or.ke", "ac.ke",
      "org.ng", "org.gh", "or.tz", "org.kh", "org.mm", "gov.bn",
      "edu.bn", "com.fj", "org.fj", "localhost.run", "lhr.life",
      "no-ip.org", "mooo.com", "gotdns.ch", "homeip.net",
      "tunnelto.dev", "cfargotunnel.com", "expose.sh", "pagekite.me",
      "localxpose.io", "myftp.org", "freemyip.com", "changeip.com",
      // B73-A: wildcard-DNS/dynamic-DNS/request-bin
      // hosts (nip.io/sslip.io/lvh.me wildcard DNS,
      // freeddns/ddnsfree/dynns/myddns dynamic DNS,
      // webhook.site/requestbin/pipedream/beeceptor/
      // mocky/postman-echo/httpbin test endpoints).
      // B73-B: more DDNS/tunnel suffixes.
      // B73-B: more bare ccSLDs.
      // B73-C: bare tunnel apexes + bare ccSLDs.
      "freeddns.org", "ddnsfree.com", "dynns.com", "myddns.me",
      "tunnel.dev", "localhost.direct", "lvh.me", "nip.io", "sslip.io",
      "xip.io", "traefik.me", "vcap.me", "webhook.site",
      "requestbin.com", "pipedream.net", "beeceptor.com", "mocky.io",
      "postman-echo.com", "httpbin.org", "dedyn.io", "nsupdate.info",
      "spdns.org", "dynu.net", "dnsdynamic.org", "servegame.com",
      "redirectme.net", "no-ip.biz", "dyndns.com", "ddns.org",
      "myfritz.net", "synology.me", "asuscomm.com", "tplinkdns.com",
      "com.et", "co.ug", "com.tz", "gov.za", "edu.gh", "gov.ng",
      "edu.ng", "com.jm", "com.tt", "co.cr", "com.gt", "com.uy",
      "com.bo", "com.ec", "localtest.me", "telebit.cloud", "dyn.com",
      "now-dns.com", "dlinkddns.com", "myqnapcloud.com", "fritz.net",
      "localcan.dev", "cpolar.io", "cpolar.top", "natappfree.cc",
      // B74-A: request-bin/dynamic-DNS hosts.
      "requestcatcher.com", "hookbin.com", "putsreq.com",
      "mockbin.org", "noip.me", "ddns.me",
      "dyndns-home.com", "selfip.com", "homeunix.com",
      "is-a-geek.com", "doesntexist.com", "mine.nu",
      "ath.cx", "bounceme.net", "ddnsgeek.com",
      "co.bd", "org.np", "net.np", "org.lk", "org.my", "net.my",
      "org.th", "org.vn", "org.ph", "net.ph", "or.id", "web.id",
      "my.id", "biz.id", "sch.id", "ac.id", "go.id", "mil.id",
      "desa.id", "ponpes.id",
      // B74-A: more bare ccSLDs.
      // B74-B: more bare ccSLDs + tunnel apexes.
      // B74-C: bare tunnel apexes + bare ccSLDs.
      "com.py", "com.do", "com.hn", "com.ni", "com.sv", "com.pa",
      "co.ao", "com.mz", "com.na", "com.bw", "co.zm", "com.zw",
      "co.ve", "co.bw", "com.la", "com.mv", "com.qa", "com.kw",
      "org.hu", "com.ro", "ipv64.net", "dyn.ee", "webhookrelay.com",
      "smee.io", "requestcatcher.com", "hookbin.com", "mockapi.io",
      "localho.st", "local.gd", "webhook.cool", "putsreq.com",
      "postb.in", "mockbin.org", "httpbun.com", "no-ip.net", "noip.me",
      "ddns.me", "dynalias.com", "dynalias.net", "dnsalias.com",
      "dnsalias.net", "myvnc.com", "serveftp.com", "bounceme.net",
      "mine.nu", "chickenkiller.com", "crabdance.com", "kozow.com",
      "loseyourip.com", "ooguy.com", "theworkpc.com", "mil.bd",
      "firm.in", "ind.in", "gen.in", "res.in", "mil.in", "edu.my",
      "gov.my", "mil.my", "name.my", "ac.th", "go.th", "net.th",
      "or.th", "in.th", "net.vn", "edu.vn", "gov.vn", "info.vn",
      "pro.vn", "biz.vn", "name.vn", "edu.ph", "gov.ph", "mil.ph",
      "net.id", "gov.np", "edu.np", "mil.np", "name.np", "info.np",
      "pro.np", "net.lk", "edu.lk", "gov.lk", "sch.lk", "gob.pk",
      "com.bt", "org.af",
      // B75-A: more bare ccSLDs + tunnel apexes.
      // B75-B: more bare ccSLDs + DDNS apexes.
      // B75-C: more bare ccSLDs + dynamic apexes.
      "com.cu", "com.dz", "com.ma", "com.tn", "com.ly", "com.sd",
      "com.bb", "com.bz", "com.dm", "com.lc", "com.vc", "com.ag",
      "com.bs", "com.ky", "selfip.biz", "selfip.net", "homelinux.com",
      "homelinux.net", "dyndns.biz", "dyndns.info", "dyndns.tv",
      "gotdns.org", "is-a-chef.com", "is-an-engineer.com",
      "is-an-accountant.com", "dnsdojo.com", "dontexist.com",
      "doomdns.com", "dyndns-at-home.com", "dyndns-blog.com",
      "dyndns-free.com", "dyndns-ip.com", "dyndns-mail.com",
      "dyndns-office.com", "dyndns-remote.com", "dyndns-server.com",
      "dyndns-web.com", "getmyip.com", "requestbin.io", "mockbin.com",
      "webhook-test.com", "com.gy", "com.ht", "com.kn", "com.pr",
      "com.sr", "org.cu", "co.gg", "dnsexit.com", "entrydns.net",
      "webhookinbox.com", "mockable.io", "reqres.in", "httpbingo.org",
      "requestinspector.com", "ddnss.de", "spdyn.de", "selfhost.eu",
      "ipv64.de", "no-ip.ca", "changeip.org", "com.th", "net.la",
      "org.la", "edu.la", "com.bn", "net.bn", "com.tl", "com.mo",
      "net.hk", "org.hk", "net.tw", "org.tw", "net.cn", "org.cn",
      "ac.cn", "com.kr", "or.kr", "ac.kr", "com.jp", "or.jp", "ac.jp",
      "ne.jp", "com.nz", "com.za", "com.ke", "com.ae", "net.ae",
      "com.om", "com.jo", "com.lb", "ac.il", "net.tr", "org.tr",
      "net.ru", "org.ru", "net.ua", "org.ua", "net.pl", "org.pl",
      "net.cz", "org.cz", "com.gr", "net.gr", "org.gr", "com.pt",
      "net.pt", "org.pt", "com.es", "net.es", "org.es", "com.it",
      "net.it", "org.it", "com.fr", "net.fr", "org.fr", "com.de",
      "net.de", "org.de", "net.br", "org.br", "org.mx", "net.ar",
      "org.ar", "net.co", "org.co", "net.pe", "org.pe", "com.cl",
      "net.cl", "org.cl", "net.ve", "org.ve", "strangled.net",
      "ignorelist.com", "casacam.net", "twilightparadox.com",
      "dnsdynamic.com", "homedns.org", "servebeer.com", "servebbs.com",
      "servehttp.com", "servepics.com", "servequake.com", "minidns.net"].includes(host);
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
const TEMPLATE_CREDENTIAL_HASHES = new Set();
// B70-C: base64/base64url digest encodings of the
// same template words are equally derivable;
// base64 is case-sensitive, so this set is judged
// against the raw (un-lowercased) value.
const TEMPLATE_CREDENTIAL_HASHES_B64 = new Set();
for (const word of ["", "abc", "test", "example",
    "placeholder", "secret", "password", "password123",
    "letmein", "admin", "default", "welcome", "qwerty",
    "changeme", "hello", "foo", "adda", "orbit",
    "evidence", "true", "success", "approved", "pass",
    // B70-A: wider template-hash words (IdP/app names,
    // generic secret compounds, environment words) were
    // publicly derivable credentials.
    // B70-B: hash of a template compound / product
    // name (secret123, client-secret, zitadel, oidc).
    "demo", "sample", "fixture", "dummy", "todo", "zitadel", "oidc",
    "client", "12345678", "production", "staging", "temporary",
    "lorem", "client-secret", "your-secret", "secret-key", "api-key",
    "adda-app", "insert", "replace", "foobar", "administrator",
    "secret123", "changeme123", "admin123", "client_id", "logto",
// B71-A+B union: digit-extended/common
// template words (deduped).
"secret1234", "password1234",
"1234567890", "gate",
    // B71-B: hash of a generic secret compound or
    // a common-password word (adda-secret,
    // football, qwerty123) was a derivable
    // credential (weakOrCommon parity).
    "adda-secret", "super-secret", "top-secret",
    "jwt-secret", "auth-secret", "session-secret",
    "oidc-secret", "admin-password",
    "master-password", "db-password", "football",
    "iloveyou", "qwerty123", "123456789", "monkey",
    "dragon", "sunshine", "princess", "superman",
    "trustno1", "zxcvbnm", "charlie", "computer",
    "starwars", "pokemon", "batman", "shadow",
    "master", "killer", "hockey", "pepper", "ginger",
    "marlboro", "diamond", "golden", "silver",
    "summer", "winter", "spring", "autumn", "michael",
    "jennifer", "michelle", "jessica", "internet",
    // B72-A: digit-extended template words.
    // B72-B: hash of more common-password words
    // and generic compounds was derivable.
    "welcome123", "hello123", "password1", "passw0rd", "adda123",
    // B73-A: digit-extended/app-year template words.
    "letmein123", "admin1234", "adda2026", "orbit2026",
    "orbit123", "secret12345", "changeme1", "qwerty1234", "letmein123",
    "soccer", "baseball", "basketball", "purple", "banana", "orange",
    "jordan", "harley", "ranger", "buster", "tennis", "system-secret",
    "internal-secret", "production-secret", "live-secret",
    "real-secret", "main-secret", "primary-secret", "global-secret",
    "system-password", "internal-password", "postgres-password",
    "oidc-client-secret", "adda-client-secret", "app-secret-key",
    // B73-B: weak+123, leet and vault/provider
    // compound template-hash words.
    // B73-C: punctuated/space-padded/hyphenated
    // template forms hashed likewise.
    "banana123", "football123", "monkey123", "p@ssw0rd", "s3cret",
    "vault-secret", "vault-password", "secret-access-key",
    "aws-secret-access-key", "azure-client-secret",
    "stripe-secret-key", "firebase-api-key", "password!", " password",
    "pass-word", "password123!",
    // B74-A: digit-extended template words.
    // B74-B: more common/provider-compound words.
    // B74-C: digit-extended/hyphenated/CRLF forms.
    "pass123456", "hello2026", "foobar123456", "demo123456",
    "qwertyuiop", "asdf123456", "cricket123", "dhaka123",
    "bangladesh123", "123456789012", "andrew123", "liverpool",
    "chocolate", "1q2w3e4r", "oauth-client-secret",
    "twilio-auth-token", "pass123", "abc123", "abcd1234",
    "password-123", "password_123", "secret1", "admin1", "welcome1",
    // B75-A: year/common template words.
    // B75-B: more common/SaaS-compound words.
    // B75-C: digit-extended template words.
    "password\r\n", "password2026", "admin2026", "secret2026",
    "welcome2026", "qwerty2026", "letmein2026", "cricket", "dhaka",
    "bangladesh", "adda2025", "orbit2025", "password123456",
    "admin123456", "secret123456", "hello123456", "test123456",
    "demo2026", "sample2026", "michael123", "jennifer123",
    "arsenal123", "chelsea123", "coffee123", "cookie123", "strawberry",
    "yankees", "arsenal", "chelsea", "coffee", "cookie",
    "cricket123456", "dhaka2026", "bangladesh2026", "adda-app123",
    "provider123", "owner123", "device123", "review123",
    "evidence2026", "manchester", "barcelona", "daniel", "daniel123",
    "qazwsx", "asdfgh", "123456789", "1234567890", "qwerty12345",
    "password12345", "adda2027", "test2026", "stripe-api-key",
    "paypal-client-secret", "shopify-api-key", "salesforce-api-key",
    "sentry-auth-token", "datadog-api-key", "default123",
    "qwerty123456"])
// B71-A: capitalized variant and sha3-256/md5
// template hashes were publicly derivable too.
  for (const variant of [word, word.toUpperCase(),
      word ? word[0].toUpperCase() + word.slice(1) : word,
      word + "\n",
      // B72-C: reversed template word
      // hash is equally derivable.
      [...word].reverse().join("")])
for (const algo of ["md5", "sha1", "sha256",
    "sha384", "sha512", "sha3-256",
    // B72-A: other-algorithm template hashes.
    "sha512-256", "sha3-512", "shake128",
    // B73-A: remaining other-algorithm hashes.
    "shake256", "blake2b512", "sha3-384",
    "blake2s256",
    // B74-A: ripemd160/sha224 template hashes.
    "ripemd160", "sha224",
    // B75-A: sha3-224/sha512-224 template hashes.
    "sha3-224", "sha512-224"]) {
      const h = createHash(algo, algo.startsWith("shake")
        ? { outputLength: 32 } : undefined)
        .update(variant)
        .digest("hex");
      TEMPLATE_CREDENTIAL_HASHES.add(h);
      TEMPLATE_CREDENTIAL_HASHES.add(h.slice(0, 64));
      // B74-A: ripemd160 pair / sha224 padded forms.
      if (algo === "ripemd160")
        TEMPLATE_CREDENTIAL_HASHES.add(h +
          createHash("ripemd160")
            .update(variant + "1").digest("hex")
            .slice(0, 24));
      if (algo === "sha224")
        TEMPLATE_CREDENTIAL_HASHES.add(
          h + h.slice(0, 8));
      // B75-A: sha3-224/sha512-224 padded forms.
      if (algo === "sha3-224" || algo === "sha512-224")
        TEMPLATE_CREDENTIAL_HASHES.add(
          h + h.slice(0, 8));
      // B71-C: truncated (32-char) and double-hash
      // forms are equally publicly derivable.
      TEMPLATE_CREDENTIAL_HASHES.add(h.slice(0, 32));
      // B72-C: 40/48-char truncations too.
      TEMPLATE_CREDENTIAL_HASHES.add(h.slice(0, 40));
      TEMPLATE_CREDENTIAL_HASHES.add(h.slice(0, 48));
      // B73-C: 56-char, tail and middle windows.
      TEMPLATE_CREDENTIAL_HASHES.add(h.slice(0, 56));
      if (h.length > 32)
        TEMPLATE_CREDENTIAL_HASHES.add(h.slice(-32));
      if (h.length >= 48)
        TEMPLATE_CREDENTIAL_HASHES.add(h.slice(16, 48));
      // B74-C: 20/24-char, tail-24, offset windows.
      TEMPLATE_CREDENTIAL_HASHES.add(h.slice(0, 24));
      TEMPLATE_CREDENTIAL_HASHES.add(h.slice(0, 20));
      if (h.length > 24)
        TEMPLATE_CREDENTIAL_HASHES.add(h.slice(-24));
      if (h.length >= 40)
        TEMPLATE_CREDENTIAL_HASHES.add(h.slice(8, 40));
      if (h.length >= 56)
        TEMPLATE_CREDENTIAL_HASHES.add(h.slice(24, 56));
      // B75-A: tail-40, offset and head-60/16 windows.
      if (h.length > 40)
        TEMPLATE_CREDENTIAL_HASHES.add(h.slice(-40));
      if (h.length >= 36)
        TEMPLATE_CREDENTIAL_HASHES.add(h.slice(4, 36));
      if (h.length >= 44)
        TEMPLATE_CREDENTIAL_HASHES.add(h.slice(12, 44));
      TEMPLATE_CREDENTIAL_HASHES.add(h.slice(0, 60));
      TEMPLATE_CREDENTIAL_HASHES.add(h.slice(0, 16));
      // B75-C: 16/28-char and tail-20/28 windows.
      TEMPLATE_CREDENTIAL_HASHES.add(h.slice(0, 16));
      TEMPLATE_CREDENTIAL_HASHES.add(h.slice(0, 28));
      if (h.length > 20)
        TEMPLATE_CREDENTIAL_HASHES.add(h.slice(-20));
      if (h.length > 28)
        TEMPLATE_CREDENTIAL_HASHES.add(h.slice(-28));
      TEMPLATE_CREDENTIAL_HASHES.add(createHash("sha256")
        .update(h).digest("hex"));
      const d = createHash(algo, algo.startsWith("shake")
        ? { outputLength: 32 } : undefined)
        .update(variant).digest();
      for (const enc of ["base64", "base64url"]) {
        TEMPLATE_CREDENTIAL_HASHES_B64.add(d.toString(enc));
        TEMPLATE_CREDENTIAL_HASHES_B64.add(
          d.toString(enc).replace(/=+$/, ""));
        TEMPLATE_CREDENTIAL_HASHES_B64.add(
          d.toString(enc).slice(0, 32));
      }
      // B72-C: hash of the base64/base64url digest
      // form, and the double hash in base64 form.
      for (const enc of ["base64", "base64url"]) {
        TEMPLATE_CREDENTIAL_HASHES.add(createHash("sha256")
          .update(d.toString(enc)).digest("hex"));
        TEMPLATE_CREDENTIAL_HASHES_B64.add(
          createHash("sha256").update(
            createHash(algo).update(variant)
              .digest("hex")).digest(enc));
      }
    }
// B69-B: a credential that is a hash of a public
// value (client id, issuer/App-Link/DB host) is
// derivable by anyone who can read the config.
// B73-C: plain base32/rot13 encoding of a template
// word is equally derivable (helpers local to the
// plain-encoding loop below).
const b73Base32 = (x) => {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, val = 0, out = "";
  for (const b of Buffer.from(x)) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) {
      out += A[(val >>> (bits - 5)) & 31]; bits -= 5;
    }
  }
  if (bits) out += A[(val << (5 - bits)) & 31];
  return out;
};
const b73Rot13 = (x) => x.replace(/[a-z]/gi, (c) => {
  const b = c <= "Z" ? 65 : 97;
  return String.fromCharCode(
    b + (c.charCodeAt(0) - b + 13) % 26);
});
// B75-A: base32hex plain encoding helper (the
// shared base32HexOf is defined below this loop).
const b75Base32Hex = (x) => {
  const A = "0123456789ABCDEFGHIJKLMNOPQRSTUV";
  let bits = 0, val = 0, out = "";
  for (const b of Buffer.from(x)) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) {
      out += A[(val >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) out += A[(val << (5 - bits)) & 31];
  return out;
};
// B71-C: plain hex/base64 encoding of a template
// word (+ digit suffix) is not a credential either.
for (const word of ["password", "secret", "test",
    "example", "placeholder", "changeme", "admin",
    "letmein", "welcome", "default", "qwerty", "demo",
    "sample", "fixture", "dummy", "adda", "orbit",
    "zitadel", "oidc", "client-secret"])
  for (const variant of [word, word + "123",
      word + "123456", word + "12345678",
      word + "1234567890"]) {
    TEMPLATE_CREDENTIAL_HASHES.add(
      Buffer.from(variant).toString("hex"));
    // B75-A: base32hex, hex-of-reversed and
    // double-base64 plain encodings likewise.
    TEMPLATE_CREDENTIAL_HASHES_B64.add(
      b75Base32Hex(variant));
    TEMPLATE_CREDENTIAL_HASHES.add(
      Buffer.from([...variant].reverse().join(""))
        .toString("hex"));
    TEMPLATE_CREDENTIAL_HASHES_B64.add(
      Buffer.from(Buffer.from(variant)
        .toString("base64")).toString("base64"));
    TEMPLATE_CREDENTIAL_HASHES.add(b73Rot13(variant));
    TEMPLATE_CREDENTIAL_HASHES_B64.add(
      b73Base32(variant));
    // B74-C: lowercase / =-padded base32 likewise.
    TEMPLATE_CREDENTIAL_HASHES_B64.add(
      b73Base32(variant).toLowerCase());
    for (const pad of ["=", "==", "==="])
      TEMPLATE_CREDENTIAL_HASHES_B64.add(
        b73Base32(variant) + pad);
    for (const enc of ["base64", "base64url"]) {
      TEMPLATE_CREDENTIAL_HASHES_B64.add(
        Buffer.from(variant).toString(enc));
      TEMPLATE_CREDENTIAL_HASHES_B64.add(
        Buffer.from(variant).toString(enc)
          .replace(/=+$/, ""));
    }
  }

// B74-B: base32hex encoding of a public value is
// the same anyone-can-derive placeholder as base32.
const base32HexOf = (x) => {
  const A = "0123456789ABCDEFGHIJKLMNOPQRSTUV";
  let bits = 0, val = 0, out = "";
  for (const byte of Buffer.from(x)) {
    val = (val << 8) | byte; bits += 8;
    while (bits >= 5) {
      out += A[(val >>> (bits - 5)) & 31]; bits -= 5;
    }
  }
  if (bits) out += A[(val << (5 - bits)) & 31];
  return out;
};
// B74-B: md5/sha1/ripemd160 pair hashes of a
// template word are publicly derivable credentials.
for (const word of ["test", "password", "secret",
    "example", "placeholder", "changeme", "admin",
    "letmein", "welcome", "default", "qwerty",
    "demo", "sample", "fixture", "dummy", "adda",
    "orbit", "zitadel", "oidc", "client-secret"])
  // B75-A: pair suffix "3" likewise.
  for (const suffix of ["1", "2", "x", "3", "a"]) {
    TEMPLATE_CREDENTIAL_HASHES.add(
      createHash("md5").update(word).digest("hex") +
      createHash("md5").update(word + suffix)
        .digest("hex"));
    TEMPLATE_CREDENTIAL_HASHES.add(
      createHash("sha1").update(word).digest("hex") +
      createHash("sha1").update(word + suffix)
        .digest("hex").slice(0, 24));
    TEMPLATE_CREDENTIAL_HASHES.add(
      createHash("ripemd160").update(word)
        .digest("hex") +
      createHash("ripemd160").update(word + suffix)
        .digest("hex").slice(0, 24));
  }
function isHashOfPublic(value, publics) {
  // B70-C: base64/base64url digest encodings and the
  // https://host form of a public host are the same
  // publicly derivable credential as the hex form.
  if (typeof value !== "string" || !value) return false;
  const raw = value.trim().replace(
    /^(?:[\{\[\(<](?:md5|sha[-_]?1|sha[-_]?224|sha[-_]?256|sha[-_]?384|sha512-256|sha[-_]?512|sha3-?256|sha3-512|shake128|shake256|blake2s256|blake2b512|sha3-384|sha3-?224|sha512-224|ripemd160)[\}\]\)>]|(?:md5|sha[-_]?1|sha[-_]?224|sha[-_]?256|sha[-_]?384|sha512-256|sha[-_]?512|sha3-?256|sha3-512|shake128|shake256|blake2s256|blake2b512|sha3-384|sha3-?224|sha512-224|ripemd160)(?:--|::|[:=$\s_|\/.\#@~+%-]))/i, ""),
    v = raw.toLowerCase();
  // B70-B+C merged (integrator, strict superset): B's
  // expanded public forms (full URL verbatim,
  // secret:-prefixed/suffixed, public pairs, sha384)
  // judged in hex, and C's base64/base64url digest
  // encodings + https://host forms judged against the
  // raw value. B's hex-shape early return is dropped
  // only so the base64 arm can run; a non-matching
  // value still returns false.
  const pubs = [...new Set(publics.filter(
    (pub) => typeof pub === "string" && pub.length >= 4))];
  const forms = new Set();
  for (const pub of pubs)
    for (const form of [pub, pub.toLowerCase(),
        pub.toUpperCase(),
        ...(pub.includes("://")
          ? [pub + "/", pub + "/callback"]
          : ["https://" + pub, "https://" + pub + "/"]),
        ...(pub.includes(".")
          ? [`https://${pub.toLowerCase()}`,
             `https://${pub.toLowerCase()}/`] : []),
"secret:" + pub, pub + ":secret",
        // B71-B: password-prefixed, newline,
        // reversed, squashed and encoded public
        // forms hashed to a derivable credential.
        "password:" + pub, pub + ":password",
        pub + "\n", [...pub].reverse().join(""),
        pub.toLowerCase().replace(/[^a-z0-9]/g, ""),
        Buffer.from(pub).toString("hex"),
        Buffer.from(pub).toString("base64"),
// B71-A: separator-less secret-squash forms.
"secret" + pub, pub + "secret",
        // B72-A: client-secret/token-prefixed forms.
        "client-secret:" + pub, "token:" + pub,
        // B72-B: labelled/padded/port/mail forms
        // of a public value hashed likewise.
        "client:" + pub, "client_id:" + pub,
        "issuer:" + pub, "host:" + pub,
        "adda:" + pub, pub + "123", "123" + pub,
        // B73-A: IdP-labelled, client_id=,
        // callback/discovery public forms.
        "oidc:" + pub, "zitadel:" + pub,
        "logto:" + pub, "client_id=" + pub,
        pub + "/callback", pub + ":443/callback",
        ...(pub.includes("://")
          ? [pub + "/.well-known/" +
              "openid-configuration"]
          : ["https://" + pub + "/callback",
             "https://" + pub +
               "/.well-known/openid-configuration"]),
        " " + pub, pub + " ", pub + ":443",
        "admin@" + pub,
        // B73-B: host/callback and IdP/environment-
        // labelled public forms hashed likewise.
        pub + "/callback", "zitadel:" + pub,
        "logto:" + pub, "production:" + pub,
        "staging:" + pub,
        // B74-A: secret=/www/port/registrable,
        // Caesar/atbash/base32 public forms.
        "secret=" + pub, "www." + pub, pub + ":8443",
        ...(pub.split(".").length >= 3 &&
            !pub.includes("://")
          ? [pub.split(".").slice(1).join(".")] : []),
        ...Array.from({ length: 25 }, (_, i) =>
          pub.replace(/[a-z]/gi, (c) => { const b = c <= "Z" ? 65 : 97; return String.fromCharCode(b + (c.charCodeAt(0) - b + i + 1) % 26); })),
        pub.replace(/[a-z]/gi, (c) => {
          const b = c <= "Z" ? 65 : 97;
          return String.fromCharCode(
            b + 25 - (c.charCodeAt(0) - b)); }),
        b73Base32(pub),
        // B74-B: bearer/basic, bracketed and JSON
        // public forms, parent-domain/subdomain/
        // mailbox forms and OAuth endpoint paths
        // hashed likewise.
        "Bearer " + pub, "Basic " + pub,
        "[" + pub + "]", "(" + pub + ")",
        "<" + pub + ">", JSON.stringify(pub),
        ...(pub.includes(".") &&
            !pub.includes("://") &&
            pub.split(".").length >= 3
          ? (() => {
              const parent = pub.split(".")
                .slice(1).join(".");
              return [parent, "https://" + parent,
                "https://" + parent + "/callback",
                "www." + parent, "auth." + parent,
                "login." + parent, "api." + parent,
                "support@" + parent,
                "noreply@" + parent,
                "admin@" + parent,
                // B75-A: more parent mailbox and
                // subdomain-callback forms.
                "info@" + parent,
                "contact@" + parent,
                "hello@" + parent, "team@" + parent,
                "www." + parent + "/callback",
                "auth." + parent + "/callback"];
            })() : []),
        ...(!pub.includes("://")
          ? [pub + "/oauth/v2/authorize",
             pub + "/oauth/v2/token",
             "https://" + pub + "/oauth/v2/authorize",
             "https://" + pub + "/oauth/v2/token",
             pub + "/oauth2/authorize",
             pub + "/oidc/auth"]
          : [pub + "/oauth/v2/authorize",
             pub + "/oauth/v2/token"]),
        // B74-C: http form, non-default port,
        // auth-callback and labelled publics.
        ...(pub.includes("://") ? [] :
          ["http://" + pub, "http://" + pub + "/",
           "http://" + pub + "/callback",
           pub + ":8443", pub + "/auth/callback",
           "https://" + pub + "/auth/callback"]),
        "clientId=" + pub, "secret=" + pub,
        "auth:" + pub, "orbit:" + pub, "prod:" + pub,
        // B75-A: labelled-secret, login/auth and
        // bare well-known public forms hashed likewise.
        "password=" + pub, "client_secret=" + pub,
        "api_key=" + pub, "token=" + pub,
        ...(pub.includes("://")
          ? [pub + "/login", pub + "/auth",
             pub + "/oauth2/authorize"]
          : ["https://" + pub + "/login",
             "https://" + pub + "/auth",
             "https://" + pub + "/oauth2/authorize",
             pub + "/login",
             pub + "/.well-known/" +
               "openid-configuration"]),
        // B75-B: login/OAuth-path, mailbox/subdomain,
        // query/header/JSON/labelled public forms.
        ...(!pub.includes("://") ? [
          "https://" + pub + "/login",
          "https://" + pub + "/signin",
          "https://" + pub + "/oauth/authorize",
          "https://" + pub + "/oauth/token"] : []),
        ...(pub.includes(".") &&
            !pub.includes("://") &&
            pub.split(".").length >= 3
          ? (() => {
              const parent = pub.split(".")
                .slice(1).join(".");
              return ["mailto:support@" + parent,
                "info@" + parent, "hello@" + parent,
                "contact@" + parent,
                "team@" + parent, "sso." + parent,
                "accounts." + parent,
                "portal." + parent, "admin." + parent,
                "console." + parent,
                "dashboard." + parent,
                "idp." + parent, "oauth." + parent,
                "oidc." + parent,
                "account." + parent,
                "domain=" + parent];
            })() : []),
        "response_type=code&client_id=" + pub,
        "grant_type=client_credentials&client_id=" +
          pub,
        "Authorization: Bearer " + pub,
        "bearer " + pub,
        JSON.stringify({ client_id: pub }),
        JSON.stringify({ issuer: pub }),
        "client_id: " + pub, "issuer=" + pub,
        "domain=" + pub,
        // B75-C: issuer/host/domain-labelled, bare-host
        // well-known/realms, //host, host/ and
        // https://UPPER-HOST public forms.
        "issuer=" + pub, "host=" + pub,
        "domain=" + pub, "app=adda",
        pub + "/.well-known/openid-configuration",
        pub + "/realms/adda", "//" + pub, pub + "/",
        "https://" + pub.toUpperCase()])
      forms.add(form);
  for (const a of pubs)
    for (const b of pubs)
      if (a !== b) {
        for (const sep of [":", "-", "_", "", "@", "/"])
          forms.add(a + sep + b);
        // B73-A: app-labelled pair form.
        forms.add("adda:" + a + ":" + b);
        // B74-A: query-string pair form.
        // B74-B: OAuth query-string public pair.
        forms.add("client_id=" + a +
          "&redirect_uri=" + b);
        forms.add(a + "?client_id=" + b);
      }
  // B73-A: HMAC of one public value keyed by
  // another is equally anyone-can-derive.
  if (pubs.some((a) => pubs.some((b) => a !== b &&
      v === createHmac("sha256", a).update(b)
        .digest("hex"))))
    return true;
  // B74-A: HMAC-SHA512 pair and secret-keyed/
  // secret-message HMAC forms likewise.
  if (pubs.some((a) =>
      v === createHmac("sha256", "secret").update(a)
        .digest("hex") ||
      v === createHmac("sha256", a).update("secret")
        .digest("hex") ||
      pubs.some((b) => a !== b &&
        v === createHmac("sha512", a).update(b)
          .digest("hex").slice(0, 64))))
    return true;
  // B75-A: HMAC-SHA384 pair and password-keyed /
  // password-message HMAC forms likewise.
  if (pubs.some((a) =>
      v === createHmac("sha256", "password").update(a)
        .digest("hex") ||
      v === createHmac("sha256", a).update("password")
        .digest("hex") ||
      pubs.some((b) => a !== b &&
        v === createHmac("sha384", a).update(b)
          .digest("hex").slice(0, 64))))
    return true;
  return [...forms].some((form) =>
["md5", "sha1", "sha256", "sha384", "sha512",
  "sha3-256", "sha512-256", "sha3-512", "shake128",
  // B73-A: remaining other-algorithm hashes.
  "shake256", "blake2b512", "sha3-384",
  "blake2s256",
  // B75-A: ripemd160/sha224-family public hashes.
  "ripemd160", "sha224", "sha3-224",
  "sha512-224"].some((algo) => {
      const d = createHash(algo, algo.startsWith("shake")
        ? { outputLength: 32 } : undefined)
        .update(form).digest();
      const h = d.toString("hex");
      // B71-C: truncated and double-hash forms.
      const dbl = createHash("sha256").update(h).digest();
      // B75-A: md5/sha1/ripemd160 pair and 56-hex
      // padded public-hash forms likewise.
      const pair = ["md5", "sha1", "ripemd160"]
        .includes(algo)
        ? h + createHash(algo).update(form + "x")
            .digest("hex").slice(0, 64 - h.length)
        : null;
      const padded = h.length === 56
        ? h + h.slice(0, 8) : null;
      return v === pair || v === padded ||
        v === h || v === h.slice(0, 64) ||
        v === h.slice(0, 32) || v === h.slice(0, 40) ||
        v === h.slice(0, 48) || v === h.slice(0, 56) ||
        (h.length > 32 && v === h.slice(-32)) ||
        (h.length >= 48 && v === h.slice(16, 48)) ||
        // B74-C: 20/24-char, tail/offset windows.
        v === h.slice(0, 24) || v === h.slice(0, 20) ||
        (h.length > 24 && v === h.slice(-24)) ||
        (h.length >= 40 && v === h.slice(8, 40)) ||
        (h.length >= 56 && v === h.slice(24, 56)) ||
        // B75-C: 16/28-char and tail-20/28 windows.
        v === h.slice(0, 16) || v === h.slice(0, 28) ||
        (h.length > 20 && v === h.slice(-20)) ||
        (h.length > 28 && v === h.slice(-28)) ||
        // B72-C: hash of the base64 digest form.
        v === createHash("sha256")
          .update(d.toString("base64")).digest("hex") ||
        v === createHash("sha256")
          .update(d.toString("base64url"))
          .digest("hex") ||
        v === dbl.toString("hex") ||
        ["base64", "base64url"].some((enc) =>
          raw === d.toString(enc) ||
          raw === d.toString(enc).replace(/=+$/, "") ||
          raw === d.toString(enc).slice(0, 32) ||
          raw === dbl.toString(enc));
    }));
}
// B70-B: shared derived-from-public predicate
// (auth-ceremony/provider parity): host squash,
// reversed host squash, hex/base64 encodings of the
// client id / host, and hash-of-public forms.
// B72-A: rot13 / base32 of a public value is the
// same publicly derivable secret as hex/base64.
const rot13Of = (x) => x.replace(/[a-z]/gi, (c) => {
  const b = c <= "Z" ? 65 : 97;
  return String.fromCharCode(
    b + (c.charCodeAt(0) - b + 13) % 26);
});
const base32Of = (x) => {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, val = 0, out = "";
  for (const byte of Buffer.from(x)) {
    val = (val << 8) | byte; bits += 8;
    while (bits >= 5) {
      out += A[(val >>> (bits - 5)) & 31]; bits -= 5;
    }
  }
  if (bits) out += A[(val << (5 - bits)) & 31];
  return out;
};
function secretDerivedFromPublic(secret, clientId, publics) {
  if (typeof secret !== "string") return false;
  const squash = (x) =>
    x.toLowerCase().replace(/[^a-z0-9]/g, "");
  const s = squash(secret);
  const values = (Array.isArray(publics) ? publics : [])
    .filter((h) => typeof h === "string" && h);
  const hosts = values.map((h) => h.includes("://")
    ? (URL.parse(h)?.hostname ?? "") : h)
    .filter(Boolean);
  const hostSquashes = hosts
    // B74-C: reversed-label host squash likewise.
    .flatMap((h) => [h, h.split(".").slice(1).join("."),
      h.split(".").reverse().join("."),
      h.split(".").slice(1).reverse().join("."),
      // B75-C: hyphen-part-reversed label squash.
      h.split(".").reverse().map((l) =>
        l.split("-").reverse().join("-")).join("."),
      h.split(".").slice(1).reverse().map((l) =>
        l.split("-").reverse().join("-")).join(".")])
    .map(squash).filter((h) => h.length >= 8);
  const encoded = [clientId, ...hosts,
      // B75-B: parent-domain encodings likewise.
      ...hosts.map((h) =>
        h.split(".").slice(1).join("."))]
    .filter((x) => typeof x === "string" && x.length >= 4)
    .flatMap((x) => [
      Buffer.from(x).toString("hex"),
      Buffer.from(x).toString("base64"),
      Buffer.from(x).toString("base64url"),
      // B71-A: encodings of the reversed public value.
      Buffer.from(x).reverse().toString("hex"),
      Buffer.from(x).reverse().toString("base64"),
      Buffer.from(x).reverse().toString("base64url"),
      rot13Of(x), base32Of(x),
      // B74-A: hex of a Caesar-shifted public value.
      ...Array.from({ length: 25 }, (_, i) =>
        Buffer.from(x.replace(/[a-z]/gi, (c) => {
          const b = c <= "Z" ? 65 : 97;
          return String.fromCharCode(
            b + (c.charCodeAt(0) - b + i + 1) % 26);
        })).toString("hex")),
      rot13Of(x), base32Of(x), base32HexOf(x),
      // B75-A: base32hex-of-reversed, hex-of-atbash,
      // base64-of-Caesar and double-base64 forms.
      base32HexOf([...x].reverse().join("")),
      Buffer.from(x.replace(/[a-z]/gi, (c) => {
        const b = c <= "Z" ? 65 : 97;
        return String.fromCharCode(
          b + 25 - (c.charCodeAt(0) - b));
      })).toString("hex"),
      ...Array.from({ length: 25 }, (_, i) =>
        Buffer.from(x.replace(/[a-z]/gi, (c) => {
          const b = c <= "Z" ? 65 : 97;
          return String.fromCharCode(
            b + (c.charCodeAt(0) - b + i + 1) % 26);
        })).toString("base64")),
      Buffer.from(Buffer.from(x).toString("base64"))
        .toString("base64")])
    .map(squash).filter((x) => x.length >= 12);
  // B72-B: rot13/atbash of the host/client squash
  // and the base32 encoding of the client id /
  // host are the same anyone-can-derive
  // placeholder (B71-A rot13 residual).
  const rot13 = (x) => x.replace(/[a-z]/g, (c) =>
    String.fromCharCode(
      97 + (c.charCodeAt(0) - 97 + 13) % 26));
  const atbash = (x) => x.replace(/[a-z]/g, (c) =>
    String.fromCharCode(219 - c.charCodeAt(0)));
  const base32 = (x) => {
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = 0, val = 0, out = "";
    for (const b of Buffer.from(x)) {
      val = (val << 8) | b; bits += 8;
      while (bits >= 5) {
        out += A[(val >>> (bits - 5)) & 31];
        bits -= 5;
      }
    }
    if (bits > 0)
      out += A[(val << (5 - bits)) & 31];
    return out;
  };
  const transformed = [...hostSquashes,
      ...(typeof clientId === "string"
        ? [squash(clientId)] : [])]
    .filter((h) => h.length >= 8)
    .flatMap((h) => [h,
      // B75-B: vowel-stripped host/client squash.
      h.replace(/[aeiou]/g, ""), rot13(h), atbash(h),
      // B74-B: caesar/atbash of the reversed
      // host/client squash likewise.
      rot13([...h].reverse().join("")),
      atbash([...h].reverse().join("")),
      ...Array.from({ length: 25 }, (_, i) =>
        [...h].reverse().join("")
          .replace(/[a-z]/g, (c) =>
            String.fromCharCode(97 +
              (c.charCodeAt(0) - 97 + i + 1) % 26))),
      // B73-A: any Caesar shift of the host/client
      // squash is the same derived placeholder.
        // B73-B: any caesar shift of the host/client
        // squash, not only rot13.
      // B73-C: any Caesar shift of the host/client
      // squash is equally anyone-can-derive.
      ...Array.from({ length: 25 }, (_, i) =>
        h.replace(/[a-z]/g, (c) => String.fromCharCode(
          97 + (c.charCodeAt(0) - 97 + i + 1) % 26))),
      // B74-A: Caesar of the reversed squash and
      // the label-reversed host squash.
      ...Array.from({ length: 25 }, (_, i) =>
        [...h].reverse().join("")
          .replace(/[a-z]/g, (c) =>
            String.fromCharCode(97 +
              (c.charCodeAt(0) - 97 + i + 1) % 26))),
      ...hosts.map((host) => squash(
          host.split(".").reverse().join(".")))
        .filter((x) => x.length >= 8)]);
  const encoded32 = [clientId, ...hosts,
      ...hosts.map((h) =>
        h.split(".").slice(1).join("."))]
    .filter((x) => typeof x === "string" &&
      x.length >= 4)
    .flatMap((x) => [base32(x),
      // B74-A: base32 of the reversed public value.
      base32([...x].reverse().join(""))])
    .map(squash)
    .filter((x) => x.length >= 12);
  // B75-A: a vowel-stripped host squash is the
  // same anyone-can-derive placeholder.
  const vowelStripped = hostSquashes
    .map((h) => h.replace(/[aeiou]/g, ""))
    .filter((h) => h.length >= 6);
  return (s && (transformed.some((h) =>
        s.includes(h)) ||
      vowelStripped.some((h) => s.includes(h)) ||
      encoded32.some((x) => s.includes(x)) ||
      hostSquashes.some((h) => s.includes(h) ||
      s.includes([...h].reverse().join(""))) ||
      encoded.some((x) => s.includes(x) ||
          s.includes([...x].reverse().join(""))))) ||
    isHashOfPublic(secret, [clientId, ...values, ...hosts]);
}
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
      // B70-A: repeated-digit UUID without version/
      // variant nibbles, and bare template client ids.
      /^([0-9a-f])\1{7}-\1{4}-\1{4}-\1{4}-\1{12}$/.test(v) ||
      v === "demo" || v === "client-id" ||
      /^(my|demo)-[a-z0-9][a-z0-9-]*$/.test(norm))
    return true;
  if (/^(password|passwd|letmein|admin|secret|default|welcome|qwerty)[0-9!@#$%^&*._-]*$/.test(v))
    return true;
  // B67-A: separator-squashed weak word + digits
  // ("let-me-in-123456", "pass-word-123456").
  if (/^(password|passwd|letmein|admin|secret|default|welcome|qwerty)[0-9!@#$%^&*]*$/
      .test(v.replace(/[-_. ]/g, "")))
    return true;
  // B69-B: a hash of a template/weak word is a
  // publicly derivable credential (promotion checker
  // refuses the same hashes as artifacts), as are the
  // famous example/namespace UUIDs beyond the RFC one.
  if (TEMPLATE_CREDENTIAL_HASHES.has(
        v.replace(/^(?:[\{\[\(<](?:md5|sha[-_]?1|sha[-_]?224|sha[-_]?256|sha[-_]?384|sha512-256|sha[-_]?512|sha3-?256|sha3-512|shake128|shake256|blake2s256|blake2b512|sha3-384|sha3-?224|sha512-224|ripemd160)[\}\]\)>]|(?:md5|sha[-_]?1|sha[-_]?224|sha[-_]?256|sha[-_]?384|sha512-256|sha[-_]?512|sha3-?256|sha3-512|shake128|shake256|blake2s256|blake2b512|sha3-384|sha3-?224|sha512-224|ripemd160)(?:--|::|[:=$\s_|\/.\#@~+%-]))/, "")) ||
      TEMPLATE_CREDENTIAL_HASHES_B64.has(value.trim()
        .replace(/^(?:[\{\[\(<](?:md5|sha[-_]?1|sha[-_]?224|sha[-_]?256|sha[-_]?384|sha512-256|sha[-_]?512|sha3-?256|sha3-512|shake128|shake256|blake2s256|blake2b512|sha3-384|sha3-?224|sha512-224|ripemd160)[\}\]\)>]|(?:md5|sha[-_]?1|sha[-_]?224|sha[-_]?256|sha[-_]?384|sha512-256|sha[-_]?512|sha3-?256|sha3-512|shake128|shake256|blake2s256|blake2b512|sha3-384|sha3-?224|sha512-224|ripemd160)(?:--|::|[:=$\s_|\/.\#@~+%-]))/i, "")) ||
      ["550e8400-e29b-41d4-a716-446655440000",
        "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
        "6ba7b811-9dad-11d1-80b4-00c04fd430c8",
        "6ba7b812-9dad-11d1-80b4-00c04fd430c8",
        "6ba7b814-9dad-11d1-80b4-00c04fd430c8",
        "f47ac10b-58cc-4372-a567-0e02b2c3d479",
        "01234567-89ab-cdef-0123-456789abcdef",
        // B70-B: deadbeef example UUID.
        "deadbeef-dead-beef-dead-beefdeadbeef"]
        .includes(v))
    return true;
  // B70-A: generic "<word>-secret" compounds
  // ("default-secret-1", "adda-secret-1234",
  // "client-secret-12"), template phrases
  // ("lorem-ipsum-...", "foo-bar-..."), the typed
  // "administrator<digits>" and block-repeat patterns
  // ("aaaa1111bbbb2222") passed as credentials. A
  // generated value merely containing "secret" among
  // other words ("generated-secret-value-xk9m") is
  // not refused: the compound must be exactly a
  // generic head + secret/password + optional digits,
  // or a template head + secret/password.
// B71-A+B union: wider generic heads (A strong/
// secure/hidden/magic, B admin/db/root/api/...),
// B key/token tails, A secret-password doubles
// and generic "<word>-client" ids.
// B72-A: genuine/primary/otp/encryption/signing/
  // backup/recovery/reset heads, passphrase/
  // credential/passwd/pwd tails, one-time-password.
  // B72 integrator: A+B compound regexes ORed (exact superset).
  if (/^(default|temporary|temp|dev|staging|prod|adda|client|oidc|zitadel|xxx|app|auth|session|jwt|super|top|very|my|your|strong|secure|private|hidden|magic|master|admin|db|database|root|user|login|shared|api|access|bearer|service|account|genuine|primary|initial|otp|totp|mfa|encryption|signing|backup|recovery|reset)-(secret|password|key|token|passphrase|credential|credentials|passwd|pwd)(-(secret|password))?(-[0-9x]+)?$/
      .test(norm) ||
    /^(default|temporary|temp|dev|staging|prod|adda|client|oidc|zitadel|xxx|app|auth|session|jwt|super|top|very|my|your|strong|secure|private|hidden|magic|master|admin|db|database|root|user|login|shared|api|access|bearer|service|account|system|internal|production|live|real|main|primary|global|postgres)(-client)?-(secret|password|key|token)(-(secret|password|key|token))?(-[0-9x]+)?$/
      .test(norm) ||
      /^one-time-(password|secret|code)(-[0-9x]+)?$/
        .test(norm) ||
      // B73-A: vault/kms/hmac/company/wifi/database
      // compounds, signing-key/session-cookie/
      // public-key forms and wider generic client
      // ids (exact compound only; a generated value
      // merely containing the head still passes, and
      // adda-client itself stays allowed).
      /^(vault|kms|hmac|team|company|business|wifi|network|postgres|mysql|redis|mongo|mariadb|mongodb)-(secret|password|passphrase|credential|credentials|key|token)(-[0-9x]+)?$/
        .test(norm) ||
      /^(jwt|oauth|oidc|sso)-(signing|encryption)-(key|secret)(-[0-9x]+)?$/
        .test(norm) ||
      /^(session-cookie|public-key)(-[0-9x]+)?$/
        .test(norm) ||
      /^adda-(web|mobile|android|ios|desktop|spa|native)-client$/
        .test(norm) ||
      /^(mobile-app|web-app|android|ios|confidential|openid|logto)-client$/
        .test(norm) ||
      /^client-?id-?\d+$/.test(norm) ||
      /^(app|adda|orbit)\d+$/.test(norm) ||
      // B73-B: vault/KMS-style and provider
      // secret-access-key compounds.
      /^(vault|kms|hsm|pki|tls|ssl|ssh|gpg|pgp)-(secret|password|key|token|passphrase|credential)(-[0-9x]+)?$/
        .test(norm) ||
      /^(secret-access-key|aws-secret-access-key|azure-client-secret|stripe-secret-key|firebase-api-key|gcp-service-account-key)(-[0-9x]+)?$/
        .test(norm) ||
      // B73-C: gateway/proxy/oauth2/public heads,
      // credential tails on the B72-C heads,
      // secret/token/password/credential/key
      // doubles, service-account/internal-api keys.
      /^(gateway|proxy|oauth2|public)-(secret|password|key|token|passphrase|credential|credentials|passwd|pwd)(-[0-9x]+)?$/.test(norm) ||
      /^(sso|identity|idp|oauth|openid|cookie|webhook|csrf|refresh|signing|encryption)-(credential|credentials)(-[0-9x]+)?$/.test(norm) ||
      /^(secret|password|token|credential|key)-(secret|password|token|credential|key)(-[0-9x]+)?$/.test(norm) ||
      /^service-account-(key|secret|token|credential)(-[0-9x]+)?$/.test(norm) ||
      /^(internal|system|production|live|real|main|primary|global|postgres)-api-(key|secret|token)(-[0-9x]+)?$/.test(norm) ||
      // B74-A: provider/service compounds and wider
      // generic client ids (exact compound only).
      /^(github|gitlab|google|microsoft|discord|telegram|twilio|sendgrid|firebase|supabase|cloudflare)-(api-key|auth-token|bot-token|client-secret|service-key|secret|password|token|key|credential)(-[0-9x]+)?$/.test(norm) ||
      /^(smtp|vpn|ldap|saml|webauthn|fcm|turn|kafka|bot|deploy|pipeline|runner)-(secret|password|key|token|credential|signing-key|server-key)(-[0-9x]+)?$/.test(norm) ||
      /^(orbit-web|adda-oidc|adda-oauth|adda-sso|adda-auth|the|our|live|real|official|private|internal|partner|customer|user|account|tenant|company|team|admin|system|platform|gateway|website|device|phone|electron|angular|vue|node|python|kotlin)-client$/.test(norm) ||
      /^(adda|zitadel|logto)-client-id$/.test(norm) ||
      // B74-B: provider-app compounds, private-key
      // forms, infra tokens and connection-string
      // placeholders (exact compound only).
      /^(oauth|google|github|gitlab|facebook|discord|slack|apple|microsoft|azure|aws|gcp|firebase|supabase|twilio|sendgrid|mailgun|smtp|ldap|saml)-(client-secret|app-secret|api-key|auth-token|access-token|signing-secret|bind-password|signing-key|secret|password|token|key)(-[0-9x]+)?$/.test(norm) ||
      /^(rsa|ec|ed25519|ssh|tls|ssl|pgp|gpg|jwt)-(private|secret)-key(-[0-9x]+)?$/.test(norm) ||
      /^(consul|nomad|terraform|ansible|docker|npm|pypi)-(token|password|secret|key)(-[0-9x]+)?$/.test(norm) ||
      /^(pre-shared-key|shared-secret-key|connection-string|conn-string|database-url|db-url)(-[0-9x]+)?$/.test(norm) ||
      // B74-C: platform/tenant/payment/cache heads,
      // passphrase/credential-token doubles,
      // <head>-api-key, 2fa/verification compounds.
      /^(backend|frontend|mobile|web|android|ios|desktop|server|platform|portal|tenant|customer|vendor|partner|merchant|payment|billing|cache|queue|storage|bucket)-(secret|password|key|token|passphrase|credential|credentials|passwd|pwd)(-?[0-9x]+)?$/.test(norm) ||
      /^(passphrase-(secret|password|key|token|credential)|secret-passphrase|credential-token|token-credential)(-?[0-9x]+)?$/.test(norm) ||
      /^(private|public|shared|master|service|client|app|web|mobile|server|backend|frontend|platform|tenant|customer)-api-(key|secret|token)(-?[0-9x]+)?$/.test(norm) ||
      /^(2fa|two-factor|verification|verify|confirmation|activation|invite|invitation|registration|signup)-(secret|password|key|token|code)(-?[0-9x]+)?$/.test(norm) ||
      /^(password-reset-secret|forgot-password)(-?[0-9x]+)?$/.test(norm) ||
      // B75-A: more provider/generic compounds and
      // wider generic client ids (exact compound
      // only; a generated value merely containing
      // the head still passes).
      /^(stripe|anthropic|linkedin|reddit|twitch|dropbox|salesforce|zendesk|sentry|pagerduty|atlassian|jenkins|netlify|vercel|digitalocean|whatsapp|kerberos)-(api-key|api-secret|api-token|auth-token|client-secret|access-token|secret|password|token|key|credential)(-?[0-9x]+)?$/.test(norm) ||
      /^(external|protected|confidential|sensitive|enterprise|corporate|organization|organisation|department|regional|digital|virtual|cloud|central|official|verified|trusted|approved|certified|authentic)-(secret|password|key|token|passphrase|credential|credentials|passwd|pwd)(-?[0-9x]+)?$/.test(norm) ||
      /^(external|protected|enterprise|corporate|organization|organisation|department|regional|global|local|remote|online|digital|virtual|cloud|core|central|verified|trusted|approved|certified|sensitive|critical|authentic|genuine)-client(-id)?$/.test(norm) ||
      /^(adda-api|orbit-api|orbit-mobile|orbit-android|orbit-ios|zitadel-web|logto-web|zitadel-mobile|logto-mobile)-client(-id)?$/.test(norm) ||
      /^(sso|identity|idp|oauth|openid|cookie|webhook|csrf|refresh|signing|encryption)-(credential|credentials)(-?[0-9x]+)?$/.test(norm) ||
      /^(secret|password|token|credential|key)-(secret|password|token|credential|key)(-?[0-9x]+)?$/.test(norm) ||
      /^service-account-(key|secret|token|credential)(-?[0-9x]+)?$/.test(norm) ||
      /^(internal|system|production|live|real|main|primary|global|postgres)-api-(key|secret|token)(-?[0-9x]+)?$/.test(norm) ||
      // B72-C compound heads (integrator exact-OR).
      /^(default|temporary|temp|dev|staging|prod|adda|client|oidc|zitadel|xxx|app|auth|session|jwt|super|top|very|my|your|strong|secure|private|hidden|magic|master|admin|db|database|root|user|login|shared|api|access|bearer|service|account|sso|identity|idp|oauth|openid|signing|encryption|cookie|webhook|csrf|refresh)-(secret|password|key|token)(-(secret|password))?(-[0-9x]+)?$/
        .test(norm) ||
      /^(secret|password)-(secret|password)(-[0-9x]+)?$/
        .test(norm) ||
      /^(app|web|mobile|oidc|oauth|public|frontend|backend|zitadel|adda-app|orbit|main|primary|default|prod|production|staging|dev|service|api|server|native|desktop|spa|webapp)-client$/
        .test(norm) || /^client-?\d+$/.test(norm) ||
      /^client-(app|web|mobile|oidc|oauth)$/
        .test(norm) ||
      // B72-C generic client ids (integrator exact-OR).
      /^(app|web|mobile|oidc|oauth|public|frontend|backend|zitadel|sso|auth|login|identity|idp)-client$|^(client-app|(oidc|oauth|app|web|mobile|sso|auth|login|identity|idp)-client-id)$/
        .test(norm) || v === "client123" ||
      // B73-B: wider generic client ids.
      /^(logto|confidential)-client$/.test(norm) ||
      /^app\d+$/.test(norm) ||
      /^(web|mobile|spa|public|native|desktop|webapp)-client-?\d+$/.test(norm) ||
      // B73-C: platform/confidential/oauth2 client
      // ids, numbered generic clients, pure-digit
      // ids, adda-<platform>-client.
      /^(android|ios|flutter|react|confidential|oauth2)-client(-id)?$/.test(norm) ||
      /^(android|ios|public|confidential|oauth2)-client-id$/.test(norm) ||
      /^client-id-\d+$/.test(norm) || /^\d+$/.test(norm) ||
      /^(app|client)[a-z0-9]$/.test(norm) ||
      /^adda-(web|mobile|android|ios|app)-client$/.test(norm) ||
      // B74-B: wider generic client ids (adda-client
      // itself stays allowed; only its -id form and
      // the generic heads are refused).
      /^adda-client-id$/.test(norm) ||
      /^(orbit|zitadel|logto|frontend|backend|api|service|server|user|customer|account|portal|platform|product|project|company|business|brand|domain|site|host|generic|default|main|primary|prod|production|staging|dev)-client(-id)?$/.test(norm) ||
      /^(app|web|mobile|oidc|oauth|sso|auth|login|identity|idp|client-app|client-web|client-mobile|adda|orbit|main|primary|default|prod|production|staging|dev|service|api|server|native|desktop|spa|webapp|frontend|backend|zitadel|public)-client-\d+$/.test(norm) ||
      /^client-(app|web|mobile)-\d+$/.test(norm) ||
      // B74-C: generic -client-id and numbered
      // platform client ids.
      /^(server|service|api|native|desktop|spa|frontend|backend|zitadel|logto|openid|main|primary|default|prod|production|staging|dev|flutter|react)-client-id$/.test(norm) ||
      /^adda-(web|mobile|android|ios|app|desktop|spa|native)-client-id$/.test(norm) ||
      /^(android|ios|flutter|react|oauth2|confidential|logto|openid)-client-\d+$/.test(norm) ||
      // B75-B: SaaS provider compounds and language/
      // device generic client ids (exact compound).
      /^(stripe|paypal|shopify|salesforce|hubspot|zendesk|intercom|atlassian|jira|confluence|bitbucket|jenkins|circleci|grafana|prometheus|elastic|vercel|netlify|heroku|digitalocean|linode|vultr|fastly|akamai|sentry|datadog|pagerduty)-(api-key|api-token|auth-token|client-secret|app-secret|access-token|signing-secret|webhook-secret|secret|password|token|key|credential)(-[0-9x]+)?$/.test(norm) ||
      /^(swift|java|rust|php|ruby|dotnet|nextjs|nuxt|svelte|ember|ionic|cordova|xamarin|unity|unreal|godot|tv|watch|tablet|browser|chrome|firefox|safari|edge|opera|go)-client(-id)?$/.test(norm) ||
      // B75-C: service/notification/analytics and
      // generic-quality compounds (incl. attached
      // digits), our/the and adda-<head> client ids.
      /^(decryption|superuser|service|default|initial|license|product|serial|email|mail|sms|push|notification|analytics|monitoring|logging|ci|cd|common|general|secondary|external|open|actual|true|official|development)-(secret|password|key|token|passphrase|credential|credentials|passwd|pwd)(-?[0-9x]+)?$/.test(norm) ||
      /^(our|the)-client-id$/.test(norm) ||
      /^adda-(oidc|oauth|sso|auth|login|identity|idp|main|prod|production|live|official|real)-client-id$/.test(norm) ||
      /^adda-client-id-\d+$/.test(norm) ||
      /^(lorem-ipsum|foo-bar)(-[a-z0-9]+)*$/.test(norm) ||
      /^administrator[0-9!@#$%^&*._-]*$/.test(v) ||
      /^([a-z0-9])\1{3,}([a-z0-9])\2{3,}([a-z0-9])\3{3,}([a-z0-9])\4{3,}$/
        .test(v.replace(/[-_. ]/g, "")) ||
      // B71-A: three-block repeat (aaa111bbb222ccc333).
      /^([a-z0-9])\1{2,}([a-z0-9])\2{2,}([a-z0-9])\3{2,}([a-z0-9])\4{2,}([a-z0-9])\5{2,}([a-z0-9])\6{2,}$/
        .test(v.replace(/[-_. ]/g, "")))
    return true;
  // B69-B: placeholder word as the suffix token of a
  // credential compound ("client-secret-test-123",
  // "adda-secret-example-99").
  if (/(secret|client|credential|password|token|key|id|value)-(test|example|sample|dummy|fixture|demo)(-\d+)?$/
      .test(norm))
    return true;
  // B68-B: leetspeak spellings of the weak words
  // ("p@ssw0rd...", "s3cret...", "adm1n...") and
  // common-password-list words with only a digit/
  // separator suffix ("iloveyou!2026#42",
  // "football-...-digits") are the same typed-
  // placeholder class. A common word inside a longer
  // passphrase ("football-club-secret-99") still
  // passes: the suffix may carry no letters.
  // B72-B: app-name + year (+ digits) is a typed
  // placeholder, not a generated credential.
  if (/^(adda|orbit|zitadel|logto)[-_]\d{4}([-_][0-9]+)?$/
      .test(norm) ||
      /^(adda|orbit|zitadel|logto)\d{4}[0-9]*$/.test(v))
    return true;
  const weakOrCommon = new Set((
    "password|passwd|letmein|admin|administrator|secret|default|" +
    "welcome|qwerty|changeme|iloveyou|football|" +
    "monkey|dragon|sunshine|princess|superman|" +
    "trustno1|trustno|zxcvbnm|charlie|computer|" +
    "starwars|pokemon|batman|shadow|master|killer|" +
    "hockey|pepper|ginger|marlboro|diamond|golden|" +
    "silver|summer|winter|spring|autumn|michael|" +
    "jennifer|michelle|jessica|internet|soccer|baseball|basketball|purple|banana|orange|jordan|harley|ranger|buster|tennis|andrew|liverpool|chocolate|arsenal|chelsea|yankees|strawberry|coffee|cookie|cricket|dhaka|bangladesh|manchester|barcelona|daniel|qazwsx|asdfgh|realmadrid|juventus|lakers|cowboys").split("|"));
  if (new RegExp(
      `^(${[...weakOrCommon].join("|")})` +
      "[0-9!@#$%^&*._-]*$").test(v))
    return true;
  // Leet form judged at a split point, so a digit
  // suffix ("p@ssw0rd123456") is not itself leet-mapped
  // into letters that would hide the weak head.
  // B70-B: $-for-s, !-for-i and +-for-t leet
  // (p@$$w0rd, $3cret, adm!n) hid the weak head.
  const unleet = (head) => head.replace(/@/g, "a")
    .replace(/0/g, "o").replace(/1/g, "i")
    .replace(/3/g, "e").replace(/4/g, "a")
    .replace(/5/g, "s").replace(/7/g, "t")
    .replace(/\$/g, "s").replace(/!/g, "i")
    .replace(/\+/g, "t")
    // B73-B: 6/8/9 leet (6olden, 8atman, 5pr1n9).
    .replace(/6/g, "g").replace(/8/g, "b")
    .replace(/9/g, "g");
  for (let i = 4; i <= v.length; i++)
    if (/^[0-9!@#$%^&*._-]*$/.test(v.slice(i)) &&
        (weakOrCommon.has(unleet(v.slice(0, i))) ||
          // B73-B: 1-for-l leet (f00tb411).
          weakOrCommon.has(unleet(v.slice(0, i)
            .replace(/1/g, "l")))))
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
    // B71-A: step-2 sequences (acegikmoqsuwy...) are
    // the same typed-placeholder class.
    let step2 = 0;
    for (let i = 1; i < alnum.length; i++)
      if (Math.abs(alnum.charCodeAt(i) -
          alnum.charCodeAt(i - 1)) === 2) step2++;
    if (step2 >= (alnum.length - 1) * 0.75) return true;
    // B72-A: step-3 sequences (adgjmpsvy...) and
    // constant-digit strings (pi/Fibonacci/primes).
    // B72-B: step-3 sequences (adgjmpsvy...) are
    // the same typed-placeholder class.
    let step3 = 0;
    for (let i = 1; i < alnum.length; i++)
      if (Math.abs(alnum.charCodeAt(i) -
          alnum.charCodeAt(i - 1)) === 3) step3++;
    if (step3 >= (alnum.length - 1) * 0.75) return true;
    // B73-B: step-4/5 sequences (aeimquy...,
    // afkpuz...) are the same typed class.
    // B74-B: step-6..9 sequences likewise.
    for (const step of [4, 5, 6, 7, 8, 9]) {
      let n = 0;
      for (let i = 1; i < alnum.length; i++)
        if (Math.abs(alnum.charCodeAt(i) -
            alnum.charCodeAt(i - 1)) === step) n++;
      if (n >= (alnum.length - 1) * 0.75) return true;
    }
    if (["3141592653589793", "1123581321345589",
        "2357111317192329",
        // B73-A: e/phi/sqrt(2)/sqrt(3)/gamma and
        // odd/even digit-sequence prefixes.
        "2718281828459045", "1618033988749894",
        "1414213562373095", "1732050807568877",
        "5772156649015328", "1357924680",
        "2468135790"].some(
        (c) => alnum.startsWith(c))) return true;
    // B67-A+B: keyboard-column walks join row walks.
    // B73-A: alternating letter/digit sequences
    // (a1b2c3..., 1a2b3c...) are typed placeholders.
    if (alnum.length >= 12) {
      const alt = (lettersFirst) => {
        let ok = true;
        for (let i = 0; i < alnum.length; i++) {
          const isLetter = /[a-z]/.test(alnum[i]);
          if (isLetter !== ((i % 2 === 0) ===
              lettersFirst)) { ok = false; break; }
          if (i >= 2) {
            const d = alnum.charCodeAt(i) -
              alnum.charCodeAt(i - 2);
            if (d !== 1 &&
                !(alnum[i - 2] === "9" &&
                  alnum[i] === "0")) { ok = false; break; }
          }
        }
        return ok;
      };
      if (alt(true) || alt(false)) return true;
    }
    for (const row of ["qwertyuiop", "asdfghjkl",
        "zxcvbnm", "1234567890",
        "1qaz2wsx3edc4rfv5tgb6yhn7ujm",
        // B74-B: QWERTZ/AZERTY keyboard rows.
        "qwertzuiop", "azertyuiop",
        "1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9ol0p",
        "qazwsxedcrfvtgbyhnujm", "qazxswedcvfrtgbnhyujm",
        // B75-B: Dvorak/Colemak keyboard rows.
        "pyfgcrlaoeuidhtns", "qwfpgjluyarstdhneio",
        // B69-B: diagonal walks ("1q2w3e4r...").
        "1q2w3e4r5t6y7u8i9o0p", "q1w2e3r4t5y6u7i8o9p0"]) {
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
  // B97-B secret files (secret-file.mjs): *_FILE twins of the
  // two credentials, plus DATABASE_PASSWORD only so a direct
  // setting is refused instead of silently ignored.
  "OIDC_CLIENT_SECRET_FILE", "DATABASE_URL_FILE",
  "DATABASE_PASSWORD", "DATABASE_PASSWORD_FILE",
  "ADDA_IDP", "ADDA_APP_LINK_HOST", "ADDA_FLAGS", "ADDA_SYNTHETIC_DATA",
  "ADDA_ALLOW_LOCAL_DB", "ADDA_DB_TLS_ACK", "ADDA_REGISTRATION",
  "ADDA_REGISTRATION_ALLOWLIST", "ADDA_OIDC_ALLOW_HTTP_LOOPBACK",
  "ADDA_LOG_LEVEL", "ADDA_TRUSTED_PROXIES", "ADDA_MLS_RETENTION_DAYS",
  "ADDA_MLS_RETENTION_DRY_RUN", "ADDA_BIND_HOST",
  "ADDA_BIND_PRIVATE_ACK"];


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
    env[k] = ownValue(source, k);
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

  // B97-B: resolve *_FILE secrets into the direct variables
  // BEFORE any validation below, so a file-sourced credential
  // passes through every existing check (placeholder, length,
  // TLS, ambient-PG*, derived-from-public, ...) with no
  // exemptions. Both-set / unreadable / empty / oversize /
  // non-regular files are startup errors naming the variables
  // only. Caps: OIDC secret 1024 B (deployed value cap is 512
  // chars), DATABASE_URL 4096 B (value cap 2048 chars),
  // database password 1024 B.
  const secretSources = { oidcClientSecret: "none",
    databaseUrl: "none", databasePassword: "none" };
  {
    const oidcSecret = resolveFileSecret(env,
      "OIDC_CLIENT_SECRET", "OIDC_CLIENT_SECRET_FILE", 1024);
    if (oidcSecret.error) errors.push(oidcSecret.error);
    env.OIDC_CLIENT_SECRET = oidcSecret.value;
    secretSources.oidcClientSecret = oidcSecret.source;
    const dbUrl = resolveFileSecret(env,
      "DATABASE_URL", "DATABASE_URL_FILE", 4096);
    if (dbUrl.error) errors.push(dbUrl.error);
    env.DATABASE_URL = dbUrl.value;
    secretSources.databaseUrl = dbUrl.source;
    const dbPassword = resolveFileSecret(env,
      "DATABASE_PASSWORD", "DATABASE_PASSWORD_FILE", 1024);
    if (dbPassword.error) errors.push(dbPassword.error);
    else if (dbPassword.source === "env")
      errors.push("DATABASE_PASSWORD is not supported " +
        "(use DATABASE_URL, DATABASE_URL_FILE or " +
        "DATABASE_PASSWORD_FILE with a passwordless DATABASE_URL)");
    else if (dbPassword.source === "file") {
      secretSources.databasePassword = "file";
      const spliced = env.DATABASE_URL
        ? spliceDatabasePassword(env.DATABASE_URL, dbPassword.value)
        : null;
      if (spliced === null)
        errors.push("DATABASE_PASSWORD_FILE requires a " +
          "passwordless DATABASE_URL with a user " +
          "(no password already present)");
      else env.DATABASE_URL = spliced;
    }
  }

  const databaseUrl = env.DATABASE_URL ?? "";
  // B72-C: DATABASE_URL was length-unbounded (a
  // 5000-char password passed); cap total length
  // like the issuer/redirect cap below. Policy
  // bound for the integrator to confirm/raise.
  if (databaseUrl.length > 2048)
    errors.push("DATABASE_URL must be at most 2048 characters");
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
      // B70-B: squashed/reversed reuse across DB and
      // OIDC compromises both like the verbatim form.
      const squashReuse = (x) =>
        x.toLowerCase().replace(/[^a-z0-9]/g, "");
      const dbSquash = squashReuse(dbPass);
      const secretSquashReuse = squashReuse(oidcSecret);
      if (dbPass.length >= 12 && oidcSecret &&
          (oidcSecret === dbPass ||
            oidcSecret.includes(dbPass) ||
            dbPass.includes(oidcSecret) ||
            (dbSquash.length >= 12 && secretSquashReuse &&
              (secretSquashReuse.includes(dbSquash) ||
                dbSquash.includes(secretSquashReuse) ||
                secretSquashReuse.includes(
                  [...dbSquash].reverse().join("")) ||
                // B73-B: a caesar-shifted copy of the
                // other credential is the same reuse.
                Array.from({ length: 25 }, (_, i) =>
                  dbSquash.replace(/[a-z]/g, (c) =>
                    String.fromCharCode(97 +
                      (c.charCodeAt(0) - 97 + i + 1)
                        % 26)))
                  .some((f) =>
                    secretSquashReuse.includes(f)) ||
                // B75-B: atbash copy likewise.
                secretSquashReuse.includes(
                  dbSquash.replace(/[a-z]/g, (c) =>
                    String.fromCharCode(
                      219 - c.charCodeAt(0)))) ||
                // B71-B: a rotated copy of the other
                // credential is the same reuse.
                (secretSquashReuse.length ===
                    dbSquash.length &&
                  (dbSquash + dbSquash)
                    .includes(secretSquashReuse)))) ||
            // B72-B: plain hex/base64 encoding of
            // the other credential is the same reuse.
            [dbPass, oidcSecret].some((value, i) => {
              const other =
                (i ? dbPass : oidcSecret).trim();
              return value.length >= 12 && [
                Buffer.from(value).toString("hex"),
                Buffer.from(value).toString("base64"),
                Buffer.from(value)
                  .toString("base64url"),
                // B73-B: base32 encoding likewise.
                base32Of(value),
                // B74-B: base32hex, upper-case hex and
                // reversed-base64 encodings likewise.
                base32HexOf(value),
                Buffer.from(value).toString("hex")
                  .toUpperCase(),
                [...Buffer.from(value)
                  .toString("base64")].reverse()
                  .join(""),
                [...Buffer.from(value)
                  .toString("base64url")].reverse()
                  .join(""),
                // B75-B: lowercase-base32, reversed-
                // hex and base64-of-reversed reuse.
                base32Of(value).toLowerCase(),
                [...Buffer.from(value).toString("hex")]
                  .reverse().join(""),
                Buffer.from([...value].reverse()
                  .join("")).toString("base64"),
                Buffer.from([...value].reverse()
                  .join("")).toString("base64url"),
              ].includes(other);
            }) ||
            // B71-B: one credential hashed as the
            // other (secret = sha256(db password) or
            // the reverse) compromises both.
            [dbPass, oidcSecret].some((value, i) =>
              value.length >= 12 &&
              ["md5", "sha1", "sha256", "sha384", "sha512",
                  "sha3-256",
                  // B73-B: other-algorithm hash reuse.
                  "sha512-256", "sha3-512", "shake128",
                  "blake2s256",
                  // B74-B: remaining algorithm reuse.
                  "sha224", "sha3-384", "shake256",
                  "blake2b512", "ripemd160"]
                .some((algo) => {
                  const d = createHash(algo,
                    algo.startsWith("shake")
                      ? { outputLength: 32 } : undefined)
                    .update(value).digest();
                  // B72-B: algo-prefixed, truncated,
                  // double-hash and md5-pair forms of
                  // the other credential likewise.
                  const other = (i ? dbPass : oidcSecret)
                    .trim().replace(
                      // B73-B: {SHA256}-style prefix too.
                      /^(?:[\{\[](?:md5|sha[-_]?1|sha[-_]?224|sha[-_]?256|sha[-_]?384|sha512-256|sha[-_]?512|sha3-?256|sha3-512|shake128|shake256|blake2s256|blake2b512|sha3-384|ripemd160)[\}\]]|(?:md5|sha[-_]?1|sha[-_]?224|sha[-_]?256|sha[-_]?384|sha512-256|sha[-_]?512|sha3-?256|sha3-512|shake128|shake256|blake2s256|blake2b512|sha3-384|ripemd160)(?:--|[:=$\s_|\/.\#@-]))/i,
                      "");
                  const hex = d.toString("hex");
                  return other === hex ||
                    other === hex.slice(0, 64) ||
                    other === hex.slice(0, 32) ||
                    // B73-B: 40/48 truncations and hash
                    // of the base64 form likewise.
                    other === hex.slice(0, 40) ||
                    other === hex.slice(0, 48) ||
                    // B74-B: 56/tail windows, short-
                    // digest padding, md5-pair, hash
                    // of the hex form and HMAC reuse.
                    other === hex.slice(0, 56) ||
                    other === hex.slice(-32) ||
                    (hex.length < 64 &&
                      other === hex +
                        hex.slice(0, 64 - hex.length)) ||
                    other === createHash("md5")
                      .update(value).digest("hex") +
                      createHash("md5")
                        .update(value + "1")
                        .digest("hex") ||
                    other === createHash("sha256")
                      .update(Buffer.from(value)
                        .toString("hex")).digest("hex") ||
                    other === createHmac("sha256", value)
                      .update("secret").digest("hex") ||
                    // B75-B: labelled/newline hash,
                    // secret/adda HMAC, md5-pair-2,
                    // sha1-pair, unpadded-base64 and
                    // 20/24/tail/offset truncation reuse.
                    other === createHash("sha256")
                      .update(value + "\n")
                      .digest("hex") ||
                    other === createHash("sha256")
                      .update("secret:" + value)
                      .digest("hex") ||
                    other === createHmac("sha256",
                      "secret").update(value)
                      .digest("hex") ||
                    other === createHmac("sha256", value)
                      .update("adda").digest("hex") ||
                    other === createHash("md5")
                      .update(value).digest("hex") +
                      createHash("md5")
                        .update(value + "2")
                        .digest("hex") ||
                    other === createHash("sha1")
                      .update(value).digest("hex") +
                      createHash("sha1")
                        .update(value + "x")
                        .digest("hex").slice(0, 24) ||
                    other === d.toString("base64")
                      .replace(/=+$/, "") ||
                    other === d.toString("base64url")
                      .replace(/=+$/, "") ||
                    other === hex.slice(0, 20) ||
                    other === hex.slice(0, 24) ||
                    other === hex.slice(-24) ||
                    other === hex.slice(8, 40) ||
                    other === hex.slice(24, 56) ||
                    other === createHash("sha256")
                      .update(Buffer.from(value)
                        .toString("base64"))
                      .digest("hex") ||
                    other === createHash("sha256")
                      .update(hex).digest("hex") ||
                    other === createHash("md5")
                      .update(value).digest("hex") +
                      createHash("md5")
                        .update(value + "x")
                        .digest("hex") ||
                    other === d.toString("base64") ||
                    other === d.toString("base64url");
                }))))
        errors.push("OIDC_CLIENT_SECRET must differ from the DATABASE_URL password in production or with ADDA_IDP set");
      // B69-B: DB password built from / hashed from
      // public config (DB/issuer/App-Link host, client
      // id) mirrors the OIDC-secret derivation rule;
      // it passed while the secret form was refused.
      const squashDb = (x) =>
        x.toLowerCase().replace(/[^a-z0-9]/g, "");
      const dbPublicHosts = [db.hostname,
        URL.parse(env.OIDC_ISSUER ?? "")?.hostname ?? "",
        env.ADDA_APP_LINK_HOST ?? ""];
      const dbHostSquashes = dbPublicHosts
        // B74-C: reversed-label host squash likewise.
    .flatMap((h) => [h, h.split(".").slice(1).join("."),
      h.split(".").reverse().join("."),
      h.split(".").slice(1).reverse().join("."),
      // B75-C: hyphen-part-reversed label squash.
      h.split(".").reverse().map((l) =>
        l.split("-").reverse().join("-")).join("."),
      h.split(".").slice(1).reverse().map((l) =>
        l.split("-").reverse().join("-")).join(".")])
        .map(squashDb).filter((h) => h.length >= 8);
      const clientSquashDb =
        squashDb(env.OIDC_CLIENT_ID ?? "");
      if (dbPass && ((squashDb(dbPass) &&
            (dbHostSquashes.some(
              (h) => squashDb(dbPass).includes(h)) ||
              (clientSquashDb.length >= 8 &&
                squashDb(dbPass).includes(clientSquashDb)))) ||
          isHashOfPublic(dbPass,
            [...dbPublicHosts, env.OIDC_CLIENT_ID ?? ""]) ||
          // B70-B: full-URL hash / encoded / reversed
          // public derivation (secret parity).
          secretDerivedFromPublic(dbPass,
            env.OIDC_CLIENT_ID ?? "",
            [db.hostname, env.OIDC_ISSUER ?? "",
              env.OIDC_REDIRECT_URI ?? "",
              env.ADDA_APP_LINK_HOST ?? ""])))
        errors.push("DATABASE_URL password must not be derived from public config in production or with ADDA_IDP set");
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
    // B72-C: issuer/redirect URLs were length-
    // unbounded (5000-char paths passed, auth/provider
    // parity). 2048 matches the provider proof
    // redirect cap; policy bound to confirm/raise.
    if (oidc.issuer.length > 2048)
      errors.push("OIDC_ISSUER must be at most 2048 characters outside lab mode");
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
    if ((env.OIDC_REDIRECT_URI ?? "").length > 2048)
      errors.push("OIDC_REDIRECT_URI must be at most 2048 characters outside lab mode");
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
    // B71-C: unbounded / control-bearing credentials
    // passed deployed (auth/provider parity).
    if (oidc.clientId.length > 255 ||
        /[\x00-\x1f\x7f]/.test(oidc.clientId))
      errors.push("OIDC_CLIENT_ID must be at most 255 characters without control characters outside lab mode");
    if ((env.OIDC_CLIENT_SECRET ?? "").length > 512 ||
        /[\x00-\x1f\x7f]/.test(env.OIDC_CLIENT_SECRET ?? ""))
      errors.push("OIDC_CLIENT_SECRET must be at most 512 characters without control characters outside lab mode");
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
    // B69-B: DB host joins issuer/App-Link (a secret
    // built from the database host passed), and a
    // secret that is a hash of any public value
    // (client id / hosts) is derivable, not secret.
    const publicHosts = [
      URL.parse(oidc.issuer)?.hostname ?? "", appLinkHost,
      URL.parse(env.DATABASE_URL ?? "")?.hostname ?? "",
      URL.parse(env.OIDC_REDIRECT_URI ?? "")?.hostname ?? ""];
    const hostSquashes = publicHosts
      .flatMap((h) => [h,
        h.split(".").slice(1).join("."),
        // B74-C: reversed-label squash likewise.
        h.split(".").reverse().join("."),
        h.split(".").slice(1).reverse().join(".")])
      .map(squash).filter((h) => h.length >= 8);
    if ((secretSquash && hostSquashes.some(
        (h) => secretSquash.includes(h))) ||
        isHashOfPublic(env.OIDC_CLIENT_SECRET ?? "",
          [...publicHosts, oidc.clientId]) ||
        // B70-B: full-URL hash / encoded / reversed
        // public derivation (auth/provider parity).
        secretDerivedFromPublic(
          env.OIDC_CLIENT_SECRET ?? "", oidc.clientId,
          [oidc.issuer, env.OIDC_REDIRECT_URI ?? "",
            appLinkHost,
            URL.parse(env.DATABASE_URL ?? "")?.hostname
              ?? ""]))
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
  // B73-C: the allowlist was length/count unbounded
  // (auth-ceremony parity caps: 8192 chars / 256
  // entries / 320 per entry, no control/space inside
  // an entry).
  const allowlistEntries =
    (env.ADDA_REGISTRATION_ALLOWLIST ?? "").split(",")
      .map(v => v.trim()).filter(Boolean);
  if ((env.ADDA_REGISTRATION_ALLOWLIST ?? "").length > 8192 ||
      allowlistEntries.length > 256 ||
      // B74-C: a duplicate entry is ambiguous wiring
      // (auth-ceremony parity), not a wider allowlist.
      // B75-C: case-insensitive duplicate / empty
      // entry (auth/provider parity).
      new Set(allowlistEntries.map((v) =>
        v.toLowerCase())).size !==
        allowlistEntries.length ||
      ((env.ADDA_REGISTRATION_ALLOWLIST ?? "") !== "" &&
        (env.ADDA_REGISTRATION_ALLOWLIST ?? "")
          .split(",").some((v) => !v.trim())) ||
      allowlistEntries.some(v => v.length > 320 ||
        /[\x00-\x20\x7f]/.test(v)))
    errors.push("ADDA_REGISTRATION_ALLOWLIST must be at most 8192 characters, 256 entries of at most 320 characters");

  // REV-05: the OIDC loopback-HTTP seam exists only so the mock-IdP
  // ceremony test can run discovery/JWKS/token against 127.0.0.1.
  // It is a startup error in any deployed mode, so it can never
  // weaken a staging/production issuer to plain HTTP.
  // B74-C: a non-"1" value ("true"/"yes") was inert
  // everywhere, so operator intent silently differed
  // from runtime; only "0"/"1" are wiring values.
  if ((env.ADDA_OIDC_ALLOW_HTTP_LOOPBACK !== undefined &&
        env.ADDA_OIDC_ALLOW_HTTP_LOOPBACK !== "" &&
        !["0", "1"].includes(
          env.ADDA_OIDC_ALLOW_HTTP_LOOPBACK)) ||
      (deployed && env.ADDA_OIDC_ALLOW_HTTP_LOOPBACK === "1"))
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

  // B96-A container-bridge bind (opt-in, loopback by default).
  // server.mjs used to hardcode 127.0.0.1, so a published
  // container port (forwarded to the container's bridge
  // interface, never to its loopback) could not reach the app.
  // ADDA_BIND_HOST names the exact interface to listen on:
  // unset/empty or a loopback literal keeps the historic
  // guarantee with no other requirement. A private literal
  // (the bridge address) is a deliberate widening and requires
  // ALL of: a deployed mode (lab prototype defaults must never
  // leave loopback), ADDA_BIND_PRIVATE_ACK=1, and a non-empty
  // ADDA_TRUSTED_PROXIES whose entries are themselves loopback
  // or private (the local edge/gateway that terminates TLS and
  // asserts X-Forwarded-For; a public trusted proxy would mean
  // the private bind is being reached from off-host). Anything
  // else -- wildcard, public, link-local, hostname, zone id,
  // whitespace, port/bracket forms, non-canonical numerics --
  // is a startup error, never a silent fallback to loopback
  // (operator intent and runtime must not disagree) and never
  // a wider bind. This does not by itself make the compose app
  // profile runnable: database TLS is still required (see
  // docs/ADDA_STAGING.md) and is not bypassed here.
  let bindHost = "127.0.0.1";
  let bindPrivate = false;
  const rawBind = env.ADDA_BIND_HOST ?? "";
  const rawBindAck = env.ADDA_BIND_PRIVATE_ACK ?? "";
  if (!["", "0", "1"].includes(rawBindAck))
    errors.push("ADDA_BIND_PRIVATE_ACK must be 0 or 1 when set");
  if (rawBind !== "") {
    const normalized = rawBind === rawBind.trim() &&
        !rawBind.includes("%")
      ? normalizeIp(rawBind) : null;
    const cls = bindAddressClass(normalized);
    if (!normalized || !cls)
      errors.push("ADDA_BIND_HOST must be a loopback or private IP " +
        "literal (no wildcard, public, link-local or hostname)");
    else if (cls === "private") {
      if (!deployed)
        errors.push("ADDA_BIND_HOST private bind requires " +
          "staging|production mode (refused in lab mode)");
      if (rawBindAck !== "1")
        errors.push("ADDA_BIND_HOST private bind requires " +
          "ADDA_BIND_PRIVATE_ACK=1");
      if (!trustedProxies.size ||
          [...trustedProxies].some((ip) => !bindAddressClass(ip)))
        errors.push("ADDA_BIND_HOST private bind requires " +
          "ADDA_TRUSTED_PROXIES naming only loopback/private " +
          "edge addresses");
      bindHost = normalized;
      bindPrivate = true;
    } else bindHost = normalized;
  }

  if (errors.length) {
    const err = new Error("Invalid configuration: " + errors.join("; "));
    err.code = "invalid_config";
    err.errors = errors;
    throw err;
  }
  const config = { mode, deployed, port, bindHost, bindPrivate,
    oidc, flags, logLevel,
    idp: idp || null, appLinkHost: appLinkHost || null, registration,
    mlsRetentionDays, mlsRetentionDryRun };
  // Avoid returning credentials from JSON.stringify or console.log.
  Object.defineProperty(config, "trustedProxies", { value: trustedProxies });
  // B97-B: resolved OIDC secret (direct or *_FILE) for the
  // ceremony wiring in server.mjs, non-enumerable like
  // databaseUrl so JSON.stringify/console.log cannot leak it;
  // secretSources is log-safe source metadata only.
  Object.defineProperty(config, "oidcClientSecret",
    { value: env.OIDC_CLIENT_SECRET ?? "" });
  Object.defineProperty(config, "secretSources",
    { value: Object.freeze(secretSources) });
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
