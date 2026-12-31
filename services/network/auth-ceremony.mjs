// B37-B P01 real auth wiring: lazy ceremony facade mounted by
// server.mjs behind the oidc_ceremony flag (default OFF;
// production/unknown forced off in flags.mjs, explicit ":on"
// startup-refused in config.mjs -- gates unchanged).
//
// Fail-closed contract: when the flag is on but the identity
// provider is absent/misconfigured/unreachable, every ceremony
// op rejects with AuthUnavailableError (HTTP 503
// auth_unavailable) and NO session is minted. There is no
// fallback identity, no fixture outside explicit lab, and no
// credential is invented, defaulted or logged here: presence
// of OIDC_CLIENT_SECRET is checked, its value never leaves env.
//
// Construction is synchronous and network-free: the PKCE +
// App Links contract is validated up front, and enrollment()
// (which runs OIDC discovery, incl. the S256 advertisement
// check in provider.mjs) is built lazily on the first op.
// A discovery/config failure is cached only for a short
// cooldown so a provider that comes up later is picked up
// without a restart; success is cached for the process.
// Pending ceremonies live inside the cached enrollment()
// instance, so begin/finish/approval/recovery share state.
import { enrollment } from "./enrollment.mjs";
import { parseFlags, PROTOTYPE_FEATURES }
  from "./flags.mjs";
import { createHash, createHmac } from "node:crypto";
import { domainToUnicode } from "node:url";
import { resolveFileSecret } from "./secret-file.mjs";

export class AuthUnavailableError extends Error {
  constructor(reason) {
    super("auth_unavailable");
    this.name = "AuthUnavailableError";
    this.code = "auth_unavailable";
    this.status = 503;
    // Operator-facing classification only (never a secret,
    // issuer URL, client id or provider response body).
    this.reason = reason;
  }
}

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
const ENV_KEYS = ["ADDA_MODE", "ADDA_IDP",
  "ADDA_REGISTRATION",
  "ADDA_REGISTRATION_ALLOWLIST", "ADDA_FLAGS",
  "ADDA_SYNTHETIC_DATA", "ADDA_APP_LINK_HOST", "OIDC_ISSUER",
  "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_REDIRECT_URI",
  // B97-B: secret-file twin (config parity, secret-file.mjs).
  "OIDC_CLIENT_SECRET_FILE",
  "ADDA_OIDC_ALLOW_HTTP_LOOPBACK"];
const PLACEHOLDER_TLDS = ["invalid", "example", "test",
  "local", "internal", "onion", "home", "lan", "corp",
  "intranet", "alt", "arpa", "localdomain", "bit", "eth",
  "private",
  // B69-B: B68-B config non-DNS TLD parity.
  "crypto", "exit", "bbs", "chan", "libre", "neo", "oz",
  "pirate", "root", "null", "oss", "geek", "glue",
  "gopher", "indy", "micro", "parody", "fur", "coin",
  "emc", "bazar", "zil", "wallet", "nft", "dao", "cyb",
  // B70-B: .tor/.i2p non-DNS naming TLDs.
  "frl", "uu", "dyn", "tor", "i2p",
  // B71-A: .lib/.free/.gnu non-DNS TLDs.
  // B72-B: more non-DNS naming TLDs (config parity).
      // B74-A: more non-DNS naming TLDs.
  "lib", "free", "gnu", "dns", "mesh", "overlay", "zt", "blockchain",
  "hns", "ipfs", "ens", "handshake", "sol", "kred", "luxe", "ipns",
  "polygon", "dweb", "web3",
  // B75-A: more non-DNS naming TLDs.
  "hi", "klever", "pog", "privacy",
  "unstoppable", "ti", "badass",
  "bitcoin"];
// B69-B: B68-B/B69-B config template-label parity
// (hyphenated/generic/numbered/prefixed labels).
const isTemplateHostLabel = (label) =>
  ["example", "yourdomain", "your-domain", "yoursite",
    "your-site", "placeholder", "domain", "hostname",
    "mydomain", "mysite", "yourcompany", "mycompany",
    "myhost", "myserver", "yourhost", "yourserver",
    // B70-A: bare template labels ("id.yourapp.com",
    // "id.company.com", "id.sample.com", "id.demo.com")
    // passed as real provider hosts; only hyphenated/
    // prefixed forms were refused.
    // B70-B: change-me/todo/foobar/yourapp and
    // domain-name/app-name template labels.
    // B70-C: template name labels (config parity).
    "yourwebsite", "mywebsite", "yourweb", "myweb", "yourapp", "myapp",
    "appname", "company", "organization", "website", "sample", "demo",
    "fake", "dummy", "mock", "stub", "sandbox", "changeme", "todo",
    "lorem", "temporary", "insert", "xxx", "foo", "test", "change-me",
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
      "prototype", "unnamed", "untitled", "no-name", "noname"]
    .includes(label) ||
  /^your-[a-z0-9-]+$/.test(label) ||
  /^(my|our|the)-(domain|site|host|server|company|website|app|business|organisation|organization)$/
    .test(label) ||
  /^\d+(sample|demo|test|fake|dummy|mock|stub|sandbox|temp|temporary|insert|todo|changeme|lorem|foo|xxx|company|placeholder|example)$/.test(label) ||
  /^(example|placeholder|yourdomain|mydomain|mysite|yoursite|mywebsite|yourwebsite|myapp|yourapp|sample|demo|test|fake|dummy|mock|stub|sandbox|temp|temporary|insert|todo|changeme|lorem|foo|xxx|company|organization|appname|domainname|websitename|companyname|sitename|yourname|comingsoon|underconstruction|yourbusiness|businessname|yourbrand|brandname)-?\d+$/.test(label) ||
  /^(placeholder|example|sample|test|demo|fake|temp|dummy|fixture|insert|enter|replace|todo)-[a-z0-9-]+$/.test(label) ||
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
const isPlaceholderHost = (host) => {
  const h = host.toLowerCase().replace(/\.$/, "");
  // B67-A: example ccSLD (config.mjs parity).
  const labels = h.split(".");
  const exampleCcSld = labels.length >= 3 &&
    labels.at(-3) === "example" &&
    ["co", "org", "com", "net", "ac"].includes(labels.at(-2)) &&
    /^[a-z]{2}$/.test(labels.at(-1));
  // B68-A/C: template labels anywhere and bare public
  // suffixes (B67-B config parity); exampleCcSld above
  // is subsumed by the "example" label but kept explicit.
  if (labels.some(isTemplateHostLabel)) return true;
  // B70-B: a registrable label that is itself the
  // template/example-company name (website.com,
  // site.com, host.com, acme.com, contoso.com,
  // fabrikam.com, myapp.com) is a filled placeholder;
  // the same word as a subdomain of a real domain
  // stays allowed.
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
  // B69-C: B68-B config parity -- hyphenated/generic
  // template labels (your-own-domain, my-domain,
  // domain, hostname, placeholder-domain, sample-*)
  // passed as real provider hosts here. A my-<app>
  // subdomain of a real domain stays allowed.
  if (labels.some((l) => ["example", "yourdomain",
        "your-domain", "yoursite", "your-site",
        "placeholder", "domain", "hostname", "mydomain",
        "mysite", "yourcompany", "mycompany", "myhost",
        "myserver", "yourhost", "yourserver"].includes(l) ||
      /^your-[a-z0-9-]+$/.test(l) ||
      /^my-(domain|site|host|server|company)$/.test(l) ||
      /^(placeholder|example|sample)-[a-z0-9-]+$/.test(l)))
    return true;
  // B70-C: ephemeral tunnel subdomains (config
  // parity) are not a registrable host either.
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
      (t) => h.endsWith("." + t))) return true;
  if (["co.uk", "org.uk", "ac.uk", "com.au", "net.au",
      "org.au", "co.nz", "com.bd", "net.bd", "org.bd",
      "co.in", "com.br", "com.cn", "com.tw", "co.jp",
      "co.kr", "github.io", "gitlab.io", "appspot.com",
      "herokuapp.com", "netlify.app", "vercel.app",
      "firebaseapp.com", "web.app", "pages.dev",
      "workers.dev", "s3.amazonaws.com",
      "azurewebsites.net", "cloudfront.net",
      // B69-B: B68-B config bare-suffix parity.
      // B69-C: B68-B bare public suffixes (ccSLDs and
      // platform suffixes, config parity).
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
      // and the amazonaws.com apex (no registrable
      // domain to own as written).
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
      "servehttp.com", "servepics.com", "servequake.com", "minidns.net"].includes(h))
    return true;
  return exampleCcSld ||
    h === "localhost" || h.endsWith(".localhost") ||
    PLACEHOLDER_TLDS.some((t) => h === t || h.endsWith("." + t)) ||
    ["example.com", "example.net", "example.org"].some(
      (d) => h === d || h.endsWith("." + d));
};
const isIpLiteral = (host) =>
  host.includes(":") || /^\d+(\.\d+){0,3}$/.test(host);
// Canonical path: no dot segments, no encoded/empty segments,
// no trailing slash (mirrors config.mjs isCanonicalUrlPath and
// provider.mjs checkRedirect; Zitadel exact-matches redirect_uri).
const canonicalPath = (raw) => {
  const path = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*(\/[^?#]*)?/i
    .exec(raw)?.[1] ?? null;
  return path !== null && path.length > 1 &&
    /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(path) &&
    !path.split("/").some((s) => s === "." || s === "..");
};

// B66-C: B65-B canonical-host / placeholder-credential
// parity (config.mjs). This validator is the documented
// re-check for callers bypassing loadConfig, yet non-lab
// accepted single-label/uppercase/trailing-dot/:443
// issuers, trailing-slash issuer paths and placeholder
// credentials that config refuses. Lab synthetic shapes
// are preserved (scope: mode !== "lab", matching the
// placeholder/IP refusal already here).
const PLACEHOLDER_WORDS = new Set([
  "changeme", "change-me", "placeholder", "example",
  "secret", "password", "letmein", "default", "test",
  "fixture", "dummy", "sample", "todo", "xxx",
  "your-client-id", "your-client-secret",
]);
// B67-A: full config.mjs placeholder class (B66-A/B):
// word+digit suffix, period to half length, phrases,
// weak-word+digits (incl. separator-squashed), repeated
// weak token, sequence/keyboard row+column walks.
// B69-B: config parity -- hash of a template word is
// a publicly derivable credential; hash of a public
// value (client id / host) likewise.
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
    // name (secret123, client-secret, zitadel, oidc)
    // is the same publicly derivable credential.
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
const isHashOfPublic = (value, publics) => {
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
};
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
const secretDerivedFromPublic = (secret, clientId, publics) => {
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
  // B70-B: reversed host squash and hex/base64
  // encodings of the client id / host embedded in
  // the secret are the same derived placeholder.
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
};
const isPlaceholderCredential = (value) => {
  if (typeof value !== "string") return false;
  const v = value.trim().toLowerCase();
  if (v.startsWith("replace-") || v.startsWith("change-") ||
      v.startsWith("changeme") || PLACEHOLDER_WORDS.has(v))
    return true;
  for (const word of PLACEHOLDER_WORDS)
    if (v.startsWith(word) &&
        /^[0-9._-]*$/.test(v.slice(word.length)))
      return true;
  if (v.length >= 2 && new Set(v).size === 1) return true;
  for (let p = 1; v.length >= 12 && v.length >= 2 * p; p++) {
    let periodic = true;
    for (let i = p; i < v.length; i++)
      if (v[i] !== v[i % p]) { periodic = false; break; }
    if (periodic) return true;
  }
  const norm = v.replace(/_+/g, "-");
  if (/(^|-)(change-me|changeme|replace-me|replace-with|replace-this|insert|todo|fill-in|fill-this|placeholder)(-|$)/.test(norm) ||
      /(^|-)your-([a-z]+-)*(here|id|secret)(-|$)/.test(norm))
    return true;
  // B69-B: B68-B config template-prefix parity.
  // B69-C: B68-B config parity -- placeholder word as
  // first token of a compound credential (your-client,
  // test-client-id, client-id-here, squashed
  // testclientid123) is the copied-template shape.
  if (/^your-/.test(norm) ||
      /^(test|example|sample|dummy|fixture)-(client|secret|id|password|credential|token|key|account|user|app|value)(-|$)/.test(norm) ||
      /(^|-)(client|secret|credential|password|token|key|id|value)-here(-|$)/.test(norm) ||
      /^(test|example|sample|dummy|fixture)(client|secret)/
        .test(v.replace(/[-_. ]/g, "")))
    return true;
  // B68-A/C: B67-B config parity -- RFC example/nil-ish/
  // repeated-digit UUID and my-*/demo-* template ids.
  if (v === "123e4567-e89b-12d3-a456-426614174000" ||
      /^0{8}-0{4}-[0-9a-f]{4}-[0-9a-f]{4}-0{11}[0-9a-f]$/.test(v) ||
      /^([0-9a-f])\1{7}-\1{4}-4\1{3}-[89ab]\1{3}-\1{12}$/.test(v) ||
      // B70-A: repeated-digit UUID without version/
      // variant nibbles, and bare template client ids.
      /^([0-9a-f])\1{7}-\1{4}-\1{4}-\1{4}-\1{12}$/.test(v) ||
      v === "demo" || v === "client-id" ||
      /^(my|demo)-[a-z0-9][a-z0-9-]*$/.test(norm))
    return true;
  if (/^(password|passwd|letmein|admin|secret|default|welcome|qwerty)[0-9!@#$%^&*._-]*$/.test(v) ||
      /^(password|passwd|letmein|admin|secret|default|welcome|qwerty)[0-9!@#$%^&*]*$/
        .test(v.replace(/[-_. ]/g, "")))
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
  // B69-B: template-hash / example-UUID / suffix
  // placeholder, and B68-B leet/common-password
  // parity with config.mjs.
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
        .includes(v) ||
      /(secret|client|credential|password|token|key|id|value)-(test|example|sample|dummy|fixture|demo)(-\d+)?$/
        .test(norm))
    return true;
  // B69-C: B68-B config parity -- leetspeak weak words
  // (p@ssw0rd..., s3cret...) and common-password words
  // with only a digit/separator suffix (iloveyou!2026#42)
  // are the typed-placeholder class; a common word
  // inside a longer passphrase still passes.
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
  const alnum = v.replace(/[^a-z0-9]/g, "");
  if (alnum.length >= 8) {
    let steps = 0;
    // B68-A/C: descending sequences (B67-B config parity).
    let downSteps = 0;
    for (let i = 1; i < alnum.length; i++) {
      const d = alnum.charCodeAt(i) - alnum.charCodeAt(i - 1);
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
};
// B67-A: secret equal to / derived from the public
// client id is not a secret (config.mjs parity).
const secretDerivedFromClientId = (clientId, secret) => {
  if (typeof clientId !== "string" ||
      typeof secret !== "string") return false;
  const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const c = squash(clientId), s = squash(secret);
  // B68-A/C: raw containment either direction (B67-B) and
  // separator-resquashed/reversed client id embedded in
  // the secret (config parity).
  return (clientId.length >= 8 &&
      (secret.includes(clientId) ||
        clientId.includes(secret))) ||
    (c.length >= 8 && s.length > 0 &&
      (s.includes(c) ||
        s.includes([...c].reverse().join("")))) ||
    (c.length >= 6 && s.length > 0 &&
      (s === c || (s.startsWith(c) &&
        /^\d+$/.test(s.slice(c.length)))));
};
// B67-A: canonical real host parity (config.mjs
// B66-A/B67-A): label <= 63, host <= 253, alpha-only
// TLD >= 2 or valid punycode, valid xn-- labels.
const isCanonicalRealHost = (raw, parsed,
    { allowDefaultPort = false } = {}) => {
  if (!parsed) return false;
  const authority =
    /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(raw)?.[1] ?? "";
  const expected = parsed.port
    ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  if (authority !== expected &&
      !(allowDefaultPort && authority === `${parsed.hostname}:443`))
    return false;
  const labels = parsed.hostname.split(".");
  if (labels.length < 2 || parsed.hostname.length > 253 ||
      !labels.every((label) => label.length <= 63 &&
        /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label) &&
        (!label.startsWith("xn--") ||
          domainToUnicode(label) !== label)))
    return false;
  const tld = labels.at(-1);
  return /^[a-z]{2,}$/.test(tld) ||
    /^xn--[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(tld);
};
// Issuer path: empty or canonical segments, no trailing
// slash (iss is byte-exact; config G6 parity).
const canonicalIssuerPath = (raw) => {
  const match = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*(\/[^?#]*)?/i
    .exec(raw);
  if (!match) return false;
  const path = match[1];
  return path === undefined || path === "" || (
    /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(path) &&
    !path.split("/").some((x) => x === "." || x === ".."));
};

// Pure contract validation (no network, no secrets returned).
// Returns {ok:true, mode, redirectHost} or {ok:false, reason}.
// Reasons: provider_absent | provider_misconfigured |
// applink_mismatch. fixture:true is lab-only test wiring and
// skips provider presence (enrollment/provider still refuse
// fixture outside lab); server.mjs never passes it.
export function validateAuthContract(env, options = {}) {
  if (!env || typeof env !== "object" || Array.isArray(env))
    return { ok: false, reason: "provider_misconfigured" };
  // B46-C: a throwing env/options getter threw raw out of this
  // pure validator (and out of createAuthCeremony, crashing
  // server startup instead of mounting the fail-closed 503
  // facade). Unreadable wiring is provider_misconfigured.
  let fixture, snap;
  try {
    // B60-C: array options carrying fixture:true bypassed
    // provider presence in lab; arrays are shapeless.
    // B61-A BA61-5: function options carrying fixture
    // laundered the same way; plain objects only.
    if (!options || typeof options !== "object" ||
        Array.isArray(options))
      return { ok: false, reason: "provider_misconfigured" };
    // B70-C: extra/inherited options fields were
    // silently ignored (fixture + admin bypassed
    // provider presence in lab). Exact options shape.
    for (let o = options; o && o !== Object.prototype;
        o = Object.getPrototypeOf(o))
      if (!Reflect.ownKeys(o).every((k) => k === "fixture"))
        return { ok: false, reason: "provider_misconfigured" };
    const fixtureValue = ownValue(options, "fixture");
    // B72-C: a non-boolean fixture was silently
    // treated as no-fixture instead of misconfigured
    // wiring (createAuthCeremony parity).
    if (fixtureValue !== undefined &&
        typeof fixtureValue !== "boolean")
      return { ok: false, reason: "provider_misconfigured" };
    fixture = fixtureValue === true;
    snap = Object.fromEntries(
      ENV_KEYS.map((k) => [k, ownValue(env, k)]));
  } catch { return { ok: false, reason: "provider_misconfigured" }; }
  for (const k of ENV_KEYS)
    if (snap[k] !== undefined && typeof snap[k] !== "string")
      return { ok: false, reason: "provider_misconfigured" };
  // B97-B: resolve OIDC_CLIENT_SECRET_FILE into the snapshot
  // (config parity) so a direct ceremony caller that bypasses
  // loadConfig gets the same fail-closed both-set/unreadable
  // refusal, and enrollment/provider receive the resolved
  // value in snap env. The *_FILE key itself never propagates.
  {
    const resolved = resolveFileSecret(snap,
      "OIDC_CLIENT_SECRET", "OIDC_CLIENT_SECRET_FILE", 1024);
    if (resolved.error)
      return { ok: false, reason: "provider_misconfigured" };
    snap.OIDC_CLIENT_SECRET = resolved.value;
    delete snap.OIDC_CLIENT_SECRET_FILE;
  }
  const mode = snap.ADDA_MODE === undefined ? "lab" : snap.ADDA_MODE;
  if (!["lab", "staging", "production"].includes(mode))
    // B49-C: never echo an unvalidated mode (unbounded /
    // newline-bearing) into status() or operator logs.
    return { ok: false, mode: null, reason: "provider_misconfigured" };
  if (fixture === true) {
    if (mode !== "lab")
      return { ok: false, mode, reason: "provider_misconfigured" };
    return { ok: true, mode, redirectHost: "client.invalid", env: snap };
  }
  // B73-C: registration/allowlist/loopback-flag
  // wiring was ignored here, so the contract (and
  // ceremony status) reported configured for env
  // config/enrollment refuse at build. Mirror them:
  // registration enum, allowlist required + bounded
  // (8192 chars / 256 entries / 320 per entry, policy
  // caps), lab-only loopback-HTTP flag.
  // B74-C: a bogus/lab ADDA_IDP, a malformed
  // ADDA_FLAGS, or a flag opt-in config refuses
  // (a05 deployed, core/prototype/oidc_ceremony in
  // production or staging without the synthetic ack)
  // was ignored here, so status() reported configured
  // for env config refuses at build.
  let flagsOk = true;
  try {
    const parsed = parseFlags(snap.ADDA_FLAGS ?? "");
    const on = (f) => parsed.get(f) === true;
    flagsOk = !(mode !== "lab" && on("a05")) &&
      !(mode === "production" && (on("core") ||
        on("oidc_ceremony") ||
        PROTOTYPE_FEATURES.some(on))) &&
      !(mode === "staging" &&
        snap.ADDA_SYNTHETIC_DATA !== "1" &&
        (on("core") || on("oidc_ceremony") ||
          PROTOTYPE_FEATURES.some(on)));
  } catch { flagsOk = false; }
  const registration = snap.ADDA_REGISTRATION ??
    (mode !== "lab" ? "closed" : "open");
  const allowlist = (snap.ADDA_REGISTRATION_ALLOWLIST ?? "")
    .split(",").map((v) => v.trim()).filter(Boolean);
  if (!flagsOk ||
      !["", "zitadel", "logto"].includes(snap.ADDA_IDP ?? "") ||
      (mode === "lab" && (snap.ADDA_IDP ?? "") !== "") ||
      // B74-C: non-"1" loopback value / duplicate
      // allowlist entry (config parity).
      (snap.ADDA_OIDC_ALLOW_HTTP_LOOPBACK !== undefined &&
        snap.ADDA_OIDC_ALLOW_HTTP_LOOPBACK !== "" &&
        !["0", "1"].includes(
          snap.ADDA_OIDC_ALLOW_HTTP_LOOPBACK)) ||
      // B75-C: case-insensitive duplicate / empty
      // allowlist entry (config/provider parity).
      new Set(allowlist.map((v) => v.toLowerCase())).size !==
        allowlist.length ||
      ((snap.ADDA_REGISTRATION_ALLOWLIST ?? "") !== "" &&
        (snap.ADDA_REGISTRATION_ALLOWLIST ?? "")
          .split(",").some((v) => !v.trim())) ||
      !["closed", "open", "allowlist"].includes(registration) ||
      (registration === "allowlist" && allowlist.length === 0) ||
      (snap.ADDA_REGISTRATION_ALLOWLIST ?? "").length > 8192 ||
      allowlist.length > 256 ||
      allowlist.some((v) => v.length > 320 ||
        /[\x00-\x20\x7f]/.test(v)) ||
      (mode !== "lab" &&
        snap.ADDA_OIDC_ALLOW_HTTP_LOOPBACK === "1"))
    return { ok: false, mode, reason: "provider_misconfigured" };
  const { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId,
    OIDC_CLIENT_SECRET: secret, OIDC_REDIRECT_URI: redirect,
    ADDA_APP_LINK_HOST: appLinkHost } = snap;
  if (!issuer || !clientId || !secret || !redirect)
    return { ok: false, mode, reason: "provider_absent" };
  if (/\s/.test(clientId) || secret.trim().length < 16 ||
      // B71-C: unbounded / control-bearing credentials
      // passed non-lab (config/provider parity).
      (mode !== "lab" && (clientId.length > 255 ||
        secret.length > 512 ||
        /[\x00-\x1f\x7f]/.test(clientId) ||
        /[\x00-\x1f\x7f]/.test(secret))) ||
      /^replace[-_]/i.test(clientId) || /^replace[-_]/i.test(secret) ||
      (mode !== "lab" && (secret !== secret.trim() ||
        isPlaceholderCredential(clientId) ||
        isPlaceholderCredential(secret) ||
        secretDerivedFromClientId(clientId, secret) ||
        // B69-B: secret built/hashed from public
        // issuer/redirect/App-Link host or client id
        // (config parity).
        secretDerivedFromPublic(secret, clientId,
          [issuer, redirect, appLinkHost]))))
    return { ok: false, mode, reason: "provider_misconfigured" };
  const issuerUrl = URL.parse(issuer);
  const loopbackHttp = snap.ADDA_OIDC_ALLOW_HTTP_LOOPBACK === "1" &&
    mode === "lab" && issuerUrl?.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(issuerUrl.hostname);
  // B72-C: issuer/redirect length cap (config/
  // provider parity; 2048 policy bound).
  if (!issuerUrl || issuer.length > 2048 ||
      issuerUrl.username || issuerUrl.password ||
      issuerUrl.search || issuerUrl.hash ||
      (issuerUrl.protocol !== "https:" && !loopbackHttp) ||
      (mode !== "lab" && (isPlaceholderHost(issuerUrl.hostname) ||
        isIpLiteral(issuerUrl.hostname) ||
        !isCanonicalRealHost(issuer, issuerUrl) ||
        !canonicalIssuerPath(issuer))))
    return { ok: false, mode, reason: "provider_misconfigured" };
  // App Links contract: the OIDC redirect is a fixed https URL
  // on a real hostname (never a custom scheme, IP literal,
  // placeholder or non-default port), pinned to
  // ADDA_APP_LINK_HOST when the owner has configured one.
  // Deployed modes require the pin (config.mjs enforces the
  // same at startup; re-checked here so a caller that bypasses
  // loadConfig still fails closed).
  const redirectUrl = URL.parse(redirect);
  if (!redirectUrl || redirect.length > 2048 ||
      redirectUrl.protocol !== "https:" ||
      redirectUrl.username || redirectUrl.password ||
      redirectUrl.search || redirectUrl.hash || redirectUrl.port ||
      !canonicalPath(redirect) ||
      isIpLiteral(redirectUrl.hostname) ||
      (mode !== "lab" && (isPlaceholderHost(redirectUrl.hostname) ||
        !isCanonicalRealHost(redirect, redirectUrl,
          { allowDefaultPort: true }))))
    return { ok: false, mode, reason: "provider_misconfigured" };
  if (appLinkHost) {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.([a-z]{2,}|xn--[a-z0-9][a-z0-9-]*[a-z0-9])$/
        .test(appLinkHost) ||
        appLinkHost.length > 253 ||
        appLinkHost.split(".").some((l) => l.length > 63 ||
          (l.startsWith("xn--") &&
            domainToUnicode(l) === l)) ||
        (mode !== "lab" && isPlaceholderHost(appLinkHost)))
      return { ok: false, mode, reason: "provider_misconfigured" };
    if (redirectUrl.hostname !== appLinkHost)
      return { ok: false, mode, reason: "applink_mismatch" };
  } else if (mode !== "lab") {
    return { ok: false, mode, reason: "provider_absent" };
  }
  return { ok: true, mode, redirectHost: redirectUrl.hostname, env: snap };
}

const OPS = ["begin", "finish", "requestDeviceApproval",
  "reviewDevice", "decideDevice", "claimDevice", "recover"];

// options: {env, clock, fixture + fixtureSample (lab tests
// only; the synthetic identity name enrollment.begin needs in
// fixture mode -- server.mjs never passes either),
// retryCooldownMs, loadEnrollment (test seam for discovery
// failure; defaults to the real enrollment())}
export function createAuthCeremony(database, options = {}) {
  // B46-C: snapshot every option exactly once (fixtureSample was
  // re-read per begin, so mutating the options object after
  // wiring retargeted the fixture identity); unreadable or
  // non-object options yield the fail-closed facade, never a
  // construction crash in server.mjs.
  let clock = Date.now, fixture = false, cooldownMs = 30_000,
    load = (db, opts) => enrollment(db, opts), fixtureSample,
    contract = { ok: false, reason: "provider_misconfigured" };
  try {
    if (!options || typeof options !== "object" ||
        Array.isArray(options)) throw new Error("options");
    // B70-C: extra/inherited wiring fields silently
    // ignored; exact options shape (fail-closed facade).
    for (let o = options; o && o !== Object.prototype;
        o = Object.getPrototypeOf(o))
      if (!Reflect.ownKeys(o).every((k) =>
          ["env", "clock", "fixture", "fixtureSample",
            "retryCooldownMs", "loadEnrollment"].includes(k)))
        throw new Error("options");
    // B72-C: snapshot each wiring value exactly once
    // (ownValue: no Object.prototype pollution) and
    // validate the snapshot; B71-C validated then
    // re-read, so a flipping getter smuggled a huge
    // cooldown / oversize fixtureSample past the check.
    // env:null is explicit shapeless wiring, never a
    // silent fall back to process.env.
    const snap = { clock: ownValue(options, "clock"),
      fixture: ownValue(options, "fixture"),
      retryCooldownMs: ownValue(options, "retryCooldownMs"),
      loadEnrollment: ownValue(options, "loadEnrollment"),
      env: ownValue(options, "env"),
      fixtureSample: ownValue(options, "fixtureSample") };
    // B71-C: invalid wiring values were silently
    // defaulted (non-function loadEnrollment/clock fell
    // back to the real enrollment/clock, invalid
    // cooldown to 30 s, non-string fixtureSample was
    // handed to begin). Fail-closed facade instead.
    if (snap.env === null ||
        (snap.clock !== undefined &&
          typeof snap.clock !== "function") ||
        (snap.loadEnrollment !== undefined &&
          typeof snap.loadEnrollment !== "function") ||
        (snap.fixture !== undefined &&
          typeof snap.fixture !== "boolean") ||
        (snap.retryCooldownMs !== undefined &&
          !(Number.isSafeInteger(snap.retryCooldownMs) &&
            snap.retryCooldownMs >= 0 &&
            snap.retryCooldownMs <= 3_600_000)) ||
        (snap.fixtureSample !== undefined &&
          !(typeof snap.fixtureSample === "string" &&
            snap.fixtureSample.length >= 1 &&
            snap.fixtureSample.length <= 128 &&
            !/[\x00-\x1f\x7f]/.test(snap.fixtureSample))))
      throw new Error("options");
    clock = snap.clock === undefined ? Date.now
      : typeof snap.clock === "function" ? snap.clock
      : () => { throw new Error("clock"); };
    fixture = snap.fixture === true;
    cooldownMs = Number.isSafeInteger(snap.retryCooldownMs) &&
      snap.retryCooldownMs >= 0 ? snap.retryCooldownMs : 30_000;
    if (typeof snap.loadEnrollment === "function")
      load = snap.loadEnrollment;
    fixtureSample = snap.fixtureSample;
    contract = validateAuthContract(snap.env ?? process.env,
      { fixture });
  } catch { /* fail-closed facade above */ }
  // B53-C: the database object was handed to the lazy
  // enrollment build by reference, so swapping
  // database.transaction after wiring (before the first op,
  // or between cooldown retries) retargeted the ceremony's
  // session-minting transactions, and a throwing transaction
  // getter crashed the op raw. Pin transaction exactly once
  // (intrinsic bind) into the frozen facade the build sees;
  // unreadable/shapeless wiring is a null transaction, which
  // enrollment/device-approval ops refuse sign_in (begin,
  // which needs no database, is unaffected). An explicit
  // non-function clock is a broken clock (enrollment parity),
  // not a silent fall back to the real clock: tick() below
  // then refuses discovery 503 until wiring is fixed.
  let pinnedDatabase;
  try {
    // B60-C: an array database carrying transaction pinned
    // it (notifications parity); shapeless is null.
    // B61-C: function database likewise (array was B60-C).
    const tx = database && typeof database === "object" &&
      !Array.isArray(database)
        ? ownValue(database, "transaction") : null;
    pinnedDatabase = Object.freeze({ transaction:
      typeof tx === "function"
        ? Function.prototype.bind.call(tx, database) : null });
  } catch { pinnedDatabase = Object.freeze({ transaction: null }); }
  let ready = null;       // Promise<enrollment> once built
  let failedAt = null;    // clock() of last build failure
  let failedBrokenClock = false;
  let lastReason = contract.ok ? null : contract.reason;

  // B49-C: a throwing clock crashed ceremony() raw (and masked
  // the provider failure when stamping the cooldown). An
  // unreadable clock cannot account the cooldown, so discovery
  // is not attempted under it; an already-built enrollment
  // keeps serving (its own clock handling is pinned there).
  const tick = () => {
    try {
      const value = clock();
      return Number.isSafeInteger(value) ? value : null;
    } catch { return null; }
  };

  async function ceremony() {
    if (!contract.ok) throw new AuthUnavailableError(contract.reason);
    if (ready) return ready;
    const now = tick();
    if (now === null)
      throw new AuthUnavailableError(
        lastReason ?? "provider_unreachable");
    // B38-C adversarial: the cooldown only applied when the
    // clock was a safe integer at/after failedAt, so a NaN or
    // stepped-back clock re-ran discovery on every request
    // (provider hammering). A broken/backward clock fails
    // closed inside the cooldown; if the failure itself was
    // stamped by a broken clock, the cooldown starts at the
    // first sane reading instead of bricking auth forever.
    if (failedBrokenClock) {
      failedBrokenClock = false;
      failedAt = now;
    }
    if (failedAt !== null &&
        (now < failedAt || now - failedAt < cooldownMs))
      throw new AuthUnavailableError(
        lastReason ?? "provider_unreachable");
    const building = (async () => {
      try {
        // B60-C: the validated env was handed over by
        // reference, so a failed build mutating it
        // retargeted the cooldown retry to an unvalidated
        // issuer/secret. Each build gets a fresh copy.
        const raw = await load(pinnedDatabase,
          { env: { ...contract.env }, clock, fixture });
        // B49-C: a shapeless enrollment result (null, no ops,
        // throwing/flipping op getters) was cached forever and
        // every op crashed raw TypeError with no recovery.
        // Snapshot each op exactly once; a result with no
        // usable op is a provider failure (cooldown + retry),
        // a missing single op fails that op closed 503 below.
        let ops = null;
        try {
          // B60-C: an array enrollment result carrying the
          // ops was cached as usable; shapeless is a
          // provider failure (cooldown + retry).
          // B71-C: an enrollment result carrying extra/
          // inherited fields was cached as usable; exact
          // op shape (subset of OPS, as enrollment.mjs
          // returns) or it is a provider failure.
          let exact = raw && typeof raw === "object" &&
            !Array.isArray(raw);
          if (exact)
            for (let o = raw; o && o !== Object.prototype;
                o = Object.getPrototypeOf(o))
              if (!Reflect.ownKeys(o).every(
                  (k) => OPS.includes(k))) exact = false;
          if (exact)
            ops = Object.fromEntries(OPS.map((op) => {
              const fn = ownValue(raw, op); // one read
              // B73-C: an op carrying extra properties
              // is not the exact-shape op enrollment
              // returns; only intrinsic function keys.
              const protoDesc = typeof fn === "function"
                ? Object.getOwnPropertyDescriptor(fn,
                    "prototype") : null;
              const exactFn = typeof fn === "function" &&
                Reflect.ownKeys(fn).every((k) =>
                  ["length", "name", "prototype"]
                    .includes(k)) &&
                // B74-C: properties on the op's prototype
                // were silently ignored; only an empty
                // (constructor-only) prototype is exact.
                // B75-C: a constructor-less replacement
                // prototype is not that shape either.
                (!protoDesc || ("value" in protoDesc &&
                  protoDesc.value &&
                  typeof protoDesc.value === "object" &&
                  Reflect.ownKeys(protoDesc.value).length === 1 &&
                  protoDesc.value.constructor === fn));
              return [op, exactFn ? fn : null];
            }));
        } catch { ops = null; }
        if (!ops || OPS.every((op) => ops[op] === null))
          throw new Error("enrollment_unavailable");
        lastReason = null; // recovered: no stale operator reason
        failedAt = null;
        failedBrokenClock = false;
        return { ops, self: raw };
      } catch (error) {
        // Discovery/config/PKCE-advertisement failures are
        // provider-unavailable, never a 500 and never a
        // session. The provider error detail stays server-side.
        const stamp = tick();
        if (stamp !== null) failedAt = stamp;
        else failedBrokenClock = true;
        let errorCode = null;
        try { errorCode = error?.code; } catch { errorCode = null; }
        lastReason = errorCode === "pkce_s256_not_advertised"
          ? "pkce_s256_not_advertised" : "provider_unreachable";
        if (ready === building) ready = null;
        throw new AuthUnavailableError(lastReason);
      }
    })();
    ready = building;
    // Concurrent first ops share one discovery (single-flight);
    // a rejection must not become an unhandled rejection for
    // callers that already received it via `building`.
    building.catch(() => {});
    return building;
  }

  const facade = {
    // Non-secret operator status for startup logs / health.
    status: () => ({
      configured: contract.ok,
      reason: contract.ok ? lastReason : contract.reason,
      mode: contract.mode ?? null,
      redirectHost: contract.ok ? contract.redirectHost : null,
    }),
  };
  for (const op of OPS)
    facade[op] = async (...args) => {
      if (op === "begin" && fixture)
        args = [args[0], fixtureSample, args[2]];
      const built = await ceremony();
      const fn = built.ops[op];
      if (typeof fn !== "function")
        throw new AuthUnavailableError("provider_unreachable");
      // B53-C: intrinsic call (b37-integrator gateOpen
      // parity): the built op's own .call could substitute a
      // different function than the snapshotted op, or throw
      // raw instead of running it (verified EVIL/raw).
      return Function.prototype.call.call(fn, built.self, ...args);
    };
  return facade;
}
