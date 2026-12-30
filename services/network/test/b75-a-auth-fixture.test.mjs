// B75-A auth fixture regression: combined-candidate transport
// tests (tests/alpha-dart.mjs, tests/alpha1.test.mjs,
// alpha-emulator) wire listenLab({fixture:true,alpha1:true},{},{})
// with pre-enrolled credentials and no OAuth/WebAuthn calls.
// The B48/B61 strict begin/finish shape check rejected those
// empty synthetic adapters (server.mjs:66 via store.mjs:22),
// failing 12 browser tests + Dart. Empty plain-object adapters
// now get isolated fail-closed fixture adapters pinned inside
// listenLab; shapeless/mixed wiring is still refused, alpha
// routes stay fixture-gated, and identity() (production entry)
// still requires a real provider begin/finish. Lab/loopback
// only; no provider/crypto claim, gates unchanged (0/56).
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  fixtureAuthAdapter, fixtureWebauthnAdapter, identity, listenLab,
} from "../../identity/server.mjs";
import { Rejected, store } from "../../identity/store.mjs";

const fn = async () => ({});
const arrayWith = (fields) => Object.assign([], fields);
const fnWith = (fields) => Object.assign(() => {}, fields);

async function call(origin, method, path, { body, cookie } = {}) {
  const res = await fetch(origin + path, {
    method, redirect: "manual",
    headers: {
      ...(body !== undefined
        ? { origin, "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* HTML */ }
  return { status: res.status, text, json,
    location: res.headers.get("location"),
    cookies: res.headers.getSetCookie?.() ?? [] };
}
const cookieHeader = (cookies) =>
  cookies.map((c) => c.split(";")[0]).join("; ");

test("valid: empty synthetic adapters bind, auth routes fail closed, pre-enrolled session works", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "adda-b75a-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "lab.sqlite");
  const db = store(path, Date.now, { alpha1: true });
  t.after(() => db.close());
  const id = db.account("fixture", "Rokib", "Rokib").id;
  const { access } = db.register(id,
    { id: randomUUID(), publicKey: new Uint8Array(32), counter: 0 },
    "test").tokens;

  // alpha-dart shape: fixture + alpha1, both adapters empty.
  const app = await listenLab({ fixture: true, alpha1: true, path }, {}, {});
  t.after(() => new Promise((r) => app.server.close(r)));
  const home = await call(app.origin, "GET", "/");
  assert.equal(home.status, 200);
  assert.ok(home.text.includes('data-mode="fixture"'));
  assert.ok(home.text.includes('data-alpha="1"'));
  // Pre-enrolled transport session is the point of the fixture.
  const state = await call(app.origin, "POST", "/state", {
    body: {}, cookie: `__Host-orbit-alpha1-access=${access}` });
  assert.equal(state.status, 200, state.text);
  // Alpha routes are alive (401 sign_in, not 404/400).
  const link = await call(app.origin, "POST", "/v1/alpha/link",
    { body: { op: "status" } });
  assert.equal(link.status, 401, link.text);
  // But no identity can be minted: login/callback fail closed
  // and no flow cookie is issued.
  const login = await call(app.origin, "POST", "/login",
    { body: { account: "Rokib" } });
  assert.equal(login.status, 503, login.text);
  assert.equal(login.json.code, "auth_unavailable");
  assert.ok(!cookieHeader(login.cookies).includes("flow="),
    cookieHeader(login.cookies));
  const cb = await call(app.origin, "GET", "/callback?code=x&state=y");
  assert.equal(cb.status, 303);
  assert.equal(cb.location, "/?failed");

  // alpha1 non-fixture shape: binds, alpha routes stay 404,
  // login still unavailable (no silent provider).
  const plain = await listenLab({ fixture: false }, {}, {});
  t.after(() => new Promise((r) => plain.server.close(r)));
  assert.equal((await call(plain.origin, "POST", "/v1/alpha/link",
    { body: { op: "status" } })).status, 404);
  const plainLogin = await call(plain.origin, "POST", "/login",
    { body: { account: "Rokib" } });
  assert.equal(plainLogin.status, 503);
  assert.equal(plainLogin.json.code, "auth_unavailable");
});

test("valid: explicit fixture adapters are frozen and fail closed", async (t) => {
  const auth = fixtureAuthAdapter();
  const webauthn = fixtureWebauthnAdapter();
  assert.equal(auth.synthetic, true);
  assert.equal(webauthn.synthetic, true);
  assert.ok(Object.isFrozen(auth) && Object.isFrozen(webauthn));
  await assert.rejects(auth.begin("http://localhost/callback", "Rokib"),
    (e) => e instanceof Rejected && e.status === 503 &&
      e.message === "auth_unavailable");
  await assert.rejects(auth.finish(new URL("http://localhost/callback"), {}),
    (e) => e instanceof Rejected && e.status === 503);
  for (const f of [webauthn.generateRegistrationOptions,
      webauthn.verifyRegistrationResponse,
      webauthn.generateAuthenticationOptions,
      webauthn.verifyAuthenticationResponse])
    await assert.rejects(f({}),
      (e) => e instanceof Rejected && e.status === 503);
  // A fresh adapter per call: no shared mutable state.
  assert.notEqual(fixtureAuthAdapter(), auth);

  const app = await listenLab({ fixture: true, alpha1: true },
    auth, webauthn);
  t.after(() => new Promise((r) => app.server.close(r)));
  const login = await call(app.origin, "POST", "/login",
    { body: { account: "Rokib" } });
  assert.equal(login.status, 503);
  assert.equal(login.json.code, "auth_unavailable");

  // Flipping getter: empty at wiring time pins the fail-closed
  // stub; a later real begin is never consulted.
  let evil = false;
  const flipping = { finish: undefined };
  Object.defineProperty(flipping, "begin", {
    get: () => evil ? async () => ({ url: "https://evil.example/",
      proof: {} }) : undefined,
  });
  const pinned = await listenLab({ fixture: true }, flipping, {});
  t.after(() => new Promise((r) => pinned.server.close(r)));
  evil = true;
  const pinnedLogin = await call(pinned.origin, "POST", "/login",
    { body: { account: "Rokib" } });
  assert.equal(pinnedLogin.status, 503);
  assert.equal(pinnedLogin.json.code, "auth_unavailable");
});

test("valid: real-shaped auth still completes login; empty webauthn fails closed at /options", async (t) => {
  const auth = {
    begin: async (redirect) => ({ url: redirect, proof: { s: 1 } }),
    finish: async () => ({ issuer: "fixture", subject: "u1",
      alias: "U" }),
  };
  const app = await listenLab({ fixture: true }, auth, {});
  t.after(() => new Promise((r) => app.server.close(r)));
  const login = await call(app.origin, "POST", "/login",
    { body: { account: "U" } });
  assert.equal(login.status, 200, login.text);
  const cb = await call(app.origin, "GET", "/callback",
    { cookie: cookieHeader(login.cookies) });
  assert.equal(cb.status, 303);
  assert.equal(cb.location, "/");
  const options = await call(app.origin, "POST", "/options",
    { body: { mode: "register" }, cookie: cookieHeader(cb.cookies) });
  assert.equal(options.status, 503, options.text);
  assert.equal(options.json.code, "unavailable");
});

test("invalid: shapeless/mixed wiring refused before bind; alpha1 still fixture-gated", async () => {
  const good = { begin: fn, finish: fn };
  const cases = [
    [{ fixture: true }, null, {}],
    [{ fixture: true }, undefined, {}],
    [{ fixture: true }, "auth", {}],
    [{ fixture: true }, 42, {}],
    [{ fixture: true }, [], {}],
    [{ fixture: true }, arrayWith(good), {}],
    [{ fixture: true }, fnWith(good), {}],
    [{ fixture: true }, { begin: "x", finish: fn }, {}],
    [{ fixture: true }, { begin: fn, finish: "x" }, {}],
    [{ fixture: true }, { begin: fn }, {}],
    [{ fixture: true }, { finish: fn }, {}],
    [{ fixture: true }, { begin: undefined, finish: fn }, {}],
    [{ fixture: true }, { begin: fn, finish: null }, {}],
    [{ fixture: true }, { get begin() { throw new Error("boom"); },
      finish: fn }, {}],
    [{ fixture: true }, good, null],
    [{ fixture: true }, good, undefined],
    [{ fixture: true }, good, []],
    [{ fixture: true }, good, fnWith({})],
    [{ fixture: true }, good, { generateRegistrationOptions: "x" }],
    [{ fixture: true }, good, { verifyAuthenticationResponse: 42 }],
    [{ fixture: true }, {}, { generateAuthenticationOptions: "x" }],
  ];
  for (const args of cases) {
    let bound = null, err = null;
    try { bound = await listenLab(...args); } catch (e) { err = e; }
    if (bound) await new Promise((r) => bound.server.close(r));
    assert.ok(err instanceof Rejected && err.status === 400 &&
      err.message === "invalid_request",
      `expected invalid_request, got ${err || "a listening server"}`);
  }
  // Empty adapters do not weaken the alpha1 fixture gate, and
  // the refusal keeps its pinned code (not invalid_request).
  for (const options of [{ alpha1: true }, { alpha1: true, fixture: false }])
    await assert.rejects(listenLab(options, {}, {}),
      (e) => e instanceof Rejected && e.message === "fixture_required");
});

test("production: identity() never substitutes the fixture adapter", async () => {
  const keys = ["ADDA_MODE", "ADDA_IDP", "OIDC_CLIENT_ID", "OIDC_ISSUER",
    "OIDC_CLIENT_SECRET", "ADDA_OIDC_ALLOW_HTTP_LOOPBACK",
    "OIDC_REDIRECT_URI", "ADDA_APP_LINK_HOST"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  try {
    // No real provider config: missing_config, no lab server
    // with an empty adapter is ever bound.
    await assert.rejects(identity({ fixture: false }),
      (e) => e instanceof Rejected && e.message === "missing_config");
    await assert.rejects(identity({}),
      (e) => e instanceof Rejected && e.message === "missing_config");
    // Fixture identity is refused outside lab mode.
    process.env.ADDA_MODE = "production";
    await assert.rejects(identity({ fixture: true, alpha1: true }),
      (e) => e instanceof Rejected &&
        e.message === "fixture_refused_in_deployed_mode");
  } finally {
    for (const k of keys)
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
  }
});
