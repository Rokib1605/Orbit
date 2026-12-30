import { watchers } from "../alpha/watch.mjs";
import { createServer } from "node:http";
import { mkdirSync, readFileSync } from "node:fs";
import { check, Rejected, store, secret, digest } from "./store.mjs";

const cookie = (name, value, age, same = "Strict") =>
  "__Host-orbit-" +
  name +
  "=" +
  value +
  "; Path=/; Secure; HttpOnly; SameSite=" +
  same +
  "; Max-Age=" +
  age;
const sessionCookies = (t) => [
  cookie("access", t?.access || "", t ? 600 : 0),
  cookie("refresh", t?.refresh || "", t ? 86400 : 0),
];
// B75-A: valid isolated fixture adapters for transport tests
// that use pre-enrolled credentials in a disposable store and
// never call OAuth/WebAuthn (tests/alpha-dart.mjs,
// tests/alpha1.test.mjs, alpha-emulator wire listenLab with
// empty {} adapters). Each call returns a fresh frozen adapter
// whose ceremony entry points fail closed: no flow, account or
// session is ever minted through them. They are lab wiring
// only -- identity() below never substitutes them for a real
// provider, and provider() validation is unchanged.
export function fixtureAuthAdapter() {
  const unavailable = async () => {
    throw new Rejected(503, "auth_unavailable");
  };
  return Object.freeze({
    synthetic: true, begin: unavailable, finish: unavailable });
}
export function fixtureWebauthnAdapter() {
  const unavailable = async () => {
    throw new Rejected(503, "unavailable");
  };
  return Object.freeze({ synthetic: true,
    generateRegistrationOptions: unavailable,
    verifyRegistrationResponse: unavailable,
    generateAuthenticationOptions: unavailable,
    verifyAuthenticationResponse: unavailable });
}
export async function identity(options = {}) {
  const { provider } = await import("./provider.mjs");
  const webauthn = await import("@simplewebauthn/server");
  // REV-16 adversarial: snapshot options once. fixture was read
  // here for provider() and again in listenLab(), so a getter
  // could flip it between the provider gate and the lab wiring.
  // B48-C: a string/null/array options spread silently into
  // defaults (identity("fixture") wired the real provider)
  // and a throwing getter crashed raw. Plain object or the
  // pinned refusal.
  check(options && typeof options === "object" &&
    !Array.isArray(options), 400, "invalid_request");
  let snapshot;
  try {
    snapshot = { fixture: options.fixture, path: options.path,
      port: options.port, alpha1: options.alpha1,
      watchTimeout: options.watchTimeout };
  } catch { check(false, 400, "invalid_request"); }
  const auth = await provider(snapshot.fixture ?? false);
  // B75-A: production/fixture entry always wires the provider's
  // real begin/finish, pinned here. listenLab's empty-adapter
  // fixture substitution is for direct transport-test wiring
  // only; a provider result without both functions is missing
  // config, never a silently unavailable login.
  let begin, finish;
  try { begin = auth?.begin; finish = auth?.finish; }
  catch { check(false, 500, "missing_config"); }
  check(auth && typeof auth === "object" && !Array.isArray(auth) &&
    typeof begin === "function" && typeof finish === "function",
    500, "missing_config");
  return listenLab(snapshot, { begin, finish }, webauthn);
}

// Transport tests use pre-enrolled fixture credentials in a disposable store.
export async function listenLab(options, auth, webauthn) {
  // B48-C: destructuring threw raw on null/throwing-getter
  // options, auth and webauthn; auth.begin/finish were re-read
  // per request, so a flipping getter could swap the provider
  // after wiring. Snapshot + pin every wiring field once;
  // shapeless wiring is the pinned refusal, before any bind.
  check(options && typeof options === "object" &&
    !Array.isArray(options), 400, "invalid_request");
  let fixture, path, port, alpha1, watchTimeout;
  let authBegin, authFinish;
  let generateRegistrationOptions, verifyRegistrationResponse,
    generateAuthenticationOptions, verifyAuthenticationResponse;
  try {
    ({ fixture = false, path = ":memory:", port = 0,
      alpha1 = false, watchTimeout = 20000 } = options);
    authBegin = auth?.begin;
    authFinish = auth?.finish;
    ({ generateRegistrationOptions, verifyRegistrationResponse,
      generateAuthenticationOptions, verifyAuthenticationResponse } =
      webauthn ?? {});
  } catch { check(false, 400, "invalid_request"); }
  // B61-C: array/function auth carrying begin/finish and
  // array/function webauthn wired the lab server; shapeless
  // wiring is the pinned refusal, before any bind.
  // B75-A: a plain-object auth with BOTH begin/finish absent is
  // the empty synthetic adapter transport tests wire on
  // purpose (pre-enrolled credentials, loopback-only bind, no
  // OAuth calls); the B48/B61 strict shape check rejected it
  // and broke the browser/Dart suites. It is pinned to the
  // fail-closed fixture adapter below, so /login and /callback
  // can never mint a flow/account/session. Mixed wiring (one
  // present, one absent) and non-function values stay refused,
  // as does every shapeless auth/webauthn shape above.
  const emptyAuth = authBegin === undefined &&
    authFinish === undefined;
  check(auth && typeof auth === "object" && !Array.isArray(auth) &&
    (emptyAuth || (typeof authBegin === "function" &&
      typeof authFinish === "function")) &&
    webauthn && typeof webauthn === "object" &&
    !Array.isArray(webauthn) &&
    [generateRegistrationOptions, verifyRegistrationResponse,
     generateAuthenticationOptions, verifyAuthenticationResponse]
      .every((f) => f === undefined || typeof f === "function") &&
    typeof path === "string" && path.length >= 1 &&
    path.length <= 4096 &&
    Number.isInteger(watchTimeout) && watchTimeout >= 1 &&
    watchTimeout <= 120_000, 400, "invalid_request");
  if (emptyAuth) {
    const fixtureAuth = fixtureAuthAdapter();
    authBegin = fixtureAuth.begin;
    authFinish = fixtureAuth.finish;
  }
  // Absent WebAuthn entry points likewise pin to the
  // fail-closed fixture adapter instead of a raw TypeError at
  // /options or /verify (request_failed); present functions
  // are pinned as wired.
  const fixtureWebauthn = fixtureWebauthnAdapter();
  generateRegistrationOptions ??=
    fixtureWebauthn.generateRegistrationOptions;
  verifyRegistrationResponse ??=
    fixtureWebauthn.verifyRegistrationResponse;
  generateAuthenticationOptions ??=
    fixtureWebauthn.generateAuthenticationOptions;
  verifyAuthenticationResponse ??=
    fixtureWebauthn.verifyAuthenticationResponse;
  // REV-16 adversarial: REV-15 made store() alpha1 exact-true,
  // but this server still treated alpha1:"false" as truthy and
  // enabled the /alpha pages, phone/delivery routes and
  // watchers (with db.phone undefined); fixture:"false"
  // likewise selected the fixture cookie scope/label. Only
  // exact true enables either, matching provider/enrollment.
  alpha1 = alpha1 === true;
  fixture = fixture === true;
  check(!alpha1 || fixture, 400, "fixture_required");
  // REV-15 adversarial: string port = unix-socket path to
  // listen(), bypassing the loopback TCP bind (see http.mjs).
  check(Number.isInteger(port) && port >= 0 && port <= 65535,
    400, "invalid_port");
  const db = store(path, Date.now, { alpha1 }),
    flows = new Map(),
    rates = new Map();
  const live = alpha1 ? watchers(watchTimeout) : null;
  const expiry = () => Date.now() + 300000;
  function rate(key, max) {
    const now = Date.now();
    // B18-B AN6: a bucket minted while the clock was stepped
    // forward kept an until years out after correction, so it
    // never pruned and the key stayed rate-limited forever
    // (verified ip bucket pinned at cap). A remaining window
    // longer than the whole 60 s window is a broken clock.
    for (const [k, v] of rates)
      if (v.until <= now || v.until - now > 60000) rates.delete(k);
    const val = rates.get(key) ?? { until: now + 60000, n: 0 };
    rates.set(key, val);
    check(++val.n <= max, 429, "slow_down");
  }
  function flow(type, value) {
    const key = secret();
    flows.set(digest(key), { type, value, until: expiry() });
    return cookie("flow", key, 300, "Lax");
  }
  function take(key, type, consume = true) {
    const k = digest(key || ""),
      f = flows.get(k);
    // B18-B AN6: same stepped-clock arm for ceremony flows --
    // a flow minted at +10y was still redeemable after
    // correction. Flows live 300 s; a longer remaining life
    // is a broken clock, not a ceremony.
    const takeNow = Date.now();
    check(f?.type === type && f.until > takeNow &&
      f.until - takeNow <= 300000, 401, "expired");
    if (consume) flows.delete(k);
    return f.value;
  }
  const server = createServer(async (req, res) => {
    const origin = "http://localhost:" + req.socket.localPort;
    const cookies = Object.fromEntries(
      (req.headers.cookie || "").split(/; */).map((pair) => pair.split("=")),
    );
    const scope = alpha1 ? "alpha1-" : fixture ? "fixture-" : "oidc-";
    const key = (k) => cookies["__Host-orbit-" + scope + k];
    const json = (body, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const redirect = (location) => {
      res.writeHead(303, { Location: location });
      res.end();
    };
    const set = (...values) =>
      res.setHeader(
        "Set-Cookie",
        values.map((s) => s.replace("__Host-orbit-", "__Host-orbit-" + scope)),
      );
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    try {
      check(req.headers.host === origin.slice(7), 403);
      rate("ip:" + req.socket.remoteAddress, 450);
      const url = new URL(req.url, origin);
      check(url.origin === origin);
      const route = url.pathname;
      for (const [k, f] of flows)
        if (f.until <= Date.now() || f.until - Date.now() > 300000)
          flows.delete(k);
      if (req.method === "GET") {
        if (route === "/callback") {
          try {
            const who = await authFinish(url, take(key("flow"), "oidc"));
            const user = db.account(who.issuer, who.subject, who.alias);
            set(flow("enroll", user));
            return redirect("/");
          } catch {
            return redirect("/?failed");
          }
        }
        if (alpha1 && ["/alpha", "/alpha/ui.mjs", "/alpha/client.mjs", "/alpha/plan.mjs", "/alpha/chat.css"].includes(route)) {
          const page = route === "/alpha";
          const path = page ? "/alpha/chat.html" : route;
          const type = page ? "text/html" : route.endsWith(".css") ? "text/css" : "text/javascript";
          res.setHeader("Content-Type", type + "; charset=utf-8");
          return res.end(readFileSync(new URL("../../apps/web/src" + path, import.meta.url)));
        }
        if (route === "/") {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          return res.end(
            '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ORBIT · Devices</title><link rel="stylesheet" href="/identity.css"></head><body data-mode="' +
              (fixture ? "fixture" : "provider") +
              (alpha1 ? '" data-alpha="1' : '') +
              '"><div id="root"></div><script src="/identity.js"></script></body></html>',
          );
        }
        check(["/identity.js", "/identity.css"].includes(route), 404);
        res.setHeader(
          "Content-Type",
          route.endsWith("js") ? "text/javascript" : "text/css",
        );
        return res.end(
          readFileSync(new URL("../../dist" + route, import.meta.url)),
        );
      }
      check(
        req.method === "POST" &&
          req.headers.origin === origin &&
          req.headers["content-type"] === "application/json",
        403,
      );
      let raw = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        raw += chunk;
        check(raw.length <= 24000, 413);
      }
      const data = JSON.parse(raw);
      // B48-C: a JSON array body passed the object check and
      // wandered into route handlers as shapeless data.
      check(data && typeof data === "object" && !Array.isArray(data), 400);
      const access = key("access");
      if (route === "/login") {
        rate("login:" + req.socket.remoteAddress, 24);
        const { url, proof } = await authBegin(
          origin + "/callback",
          data.account,
        );
        set(flow("oidc", proof), ...sessionCookies(null));
        return json({ url });
      }
      if (route === "/state") {
        if (flows.get(digest(key("flow") || ""))?.type === "enroll") {
          const u = take(key("flow"), "enroll", false);
          return json({
            status: "enroll",
            alias: u.alias,
            existing: db.devices(u.id).some((d) => d.status === "trusted"),
          });
        }
        return json(db.state(access));
      }
      if (route === "/cancel") {
        flows.delete(digest(key("flow") || ""));
        set(cookie("flow", "", 0, "Lax"));
        return json({ ok: true });
      }
      if (route === "/refresh") {
        rate("renew:" + req.socket.remoteAddress, 30);
        const tokens = db.rotate(key("refresh"));
        set(...sessionCookies(tokens));
        return json({ ok: true });
      }
      if (route === "/options") {
        const user = take(key("flow"), "enroll", false);
        rate("options:" + user.id, 12);
        const current = db.devices(user.id);
        const register = data.mode === "register";
        const creds = current
          .filter((d) => d.status === "trusted")
          .map((d) => ({ id: d.credential }));
        check(register || creds.length);
        const options = register
          ? await generateRegistrationOptions({
              rpName: "ORBIT Test",
              rpID: "localhost",
              userID: new TextEncoder().encode(user.id),
              userName: user.alias + " · " + user.id.slice(0, 6),
              attestationType: "none",
              excludeCredentials: creds,
              authenticatorSelection: {
                userVerification: "required",
                residentKey: "preferred",
              },
            })
          : await generateAuthenticationOptions({
              rpID: "localhost",
              allowCredentials: creds,
              userVerification: "required",
            });
        user.challenge = {
          value: options.challenge,
          register,
          until: Date.now() + 90000,
        };
        return json(options);
      }
      if (route === "/verify") {
        const user = take(key("flow"), "enroll", false),
          ch = user.challenge;
        delete user.challenge;
        check(ch && ch.until > Date.now() &&
          ch.until - Date.now() <= 90000, 410, "expired");
        const common = {
          response: data.response,
          expectedOrigin: origin,
          expectedRPID: "localhost",
          expectedChallenge: ch.value,
          requireUserVerification: true,
        };
        let tokens, code;
        if (ch.register) {
          const ok = await verifyRegistrationResponse(common);
          check(ok.verified && ok.registrationInfo);
          const label =
            String(data.label || "Browser")
              .trim()
              .slice(0, 36) || "Browser";
          ({ tokens, code } = db.register(
            user.id,
            ok.registrationInfo.credential,
            label,
          ));
        } else {
          const d = db
            .devices(user.id)
            .find(
              (d) =>
                d.credential === data.response.id && d.status === "trusted",
            );
          check(d);
          const result = await verifyAuthenticationResponse({
            ...common,
            credential: {
              id: d.credential,
              publicKey: d.key,
              counter: d.counter,
            },
          });
          check(result.verified);
          tokens = db.authenticate(
            user.id,
            d.credential,
            d.counter,
            result.authenticationInfo.newCounter,
          );
        }
        take(key("flow"), "enroll");
        set(...sessionCookies(tokens), cookie("flow", "", 0, "Lax"));
        return json({ code });
      }
      if (alpha1 && route === "/v1/alpha/link") {
        rate("link:" + req.socket.remoteAddress,60);
        const result = db.phone.manage(access,data);
        if (data.op !== "status") live.notify();
        return json(result);
      }
      const mobile = alpha1 && route === "/v1/alpha/phone";
      if (alpha1 && (mobile || route === "/v1/alpha/delivery")) {
        let credentials = access;
        if (mobile) {
          check(!req.headers.cookie && !url.search);
          if (data.op === "pair") {
            rate("pair:" + req.socket.remoteAddress,12);
            check(!req.headers.authorization);
            return json(db.phone.redeem(data));
          }
          const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || "");
          check(match,401,"sign_in");
          credentials = { phone:match[1] };
          if (["unlink", "profile", "invite", "accept", "block", "unblock"].includes(data.op)) {
            const a = db.phone.linked(match[1]);
            rate("phone-control:" + a.sid, 60);
            if (["invite", "accept", "block", "unblock"].includes(data.op)) {
              rate("phone-friends:" + a.uid, 24);
            }
            const result = db.phone.control(match[1],data);
            if (data.op !== "profile") live.notify();
            return json(result);
          }
        }
        rate("delivery:" + req.socket.remoteAddress, 300);
        const snapshot = () => db.deliver(credentials, data);
        if (data.op === "watch") {
          // Registration and the first check are synchronous.
          const result = await live.wait(data.session, snapshot, res);
          if (result && !res.destroyed) json(result);
          return;
        }
        const result = snapshot();
        if (["create", "send", "remove", "read", "heart"].includes(data.op)) live.notify();
        return json(result);
      }
      check(route === "/action", 404);
      const a = db.actor(access, true);
      check(data.session === a.sid, 409, "session_changed");
      rate("device:" + a.device, 36);
      rate("user:" + a.uid, 70);
      if (data.op === "approve") rate("approve:" + a.uid, 5);
      const result = db.mutate(access, data);
      live?.notify();
      if (data.op === "logout" || data.op === "logout_all")
        set(...sessionCookies(null));
      return json(result);
    } catch (e) {
      if (res.destroyed) return;
      if (e instanceof Rejected) return json({ code: e.message }, e.status);
      return json({ code: "request_failed" }, 400);
    }
  });
  server.on("close", db.close);
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(port, "127.0.0.1", resolve),
  );
  return { server, origin: "http://localhost:" + server.address().port };
}
if (import.meta.main) {
  const fixture = process.argv.includes("--fixture");
  const alpha1 = process.argv.includes("--alpha1");
  process.umask(0o077);
  mkdirSync(".local", { recursive: true, mode: 0o700 });
  const { origin } = await identity({
    alpha1,
    port: alpha1 ? 4184 : fixture ? 4182 : 4183,
    fixture,
    path: ".local/" + (alpha1 ? "alpha1" : fixture ? "sample" : "provider") + ".sqlite",
  });
  console.log(
    "ORBIT · " +
      (alpha1 ? "Alpha 1 sample delivery" : fixture ? "Synthetic provider" : "Configured provider") +
      " · " +
      origin,
  );
}
