// PROD-next4 union copy: verbatim INT-next5 file except the
// non-string-source block, updated to the documented union
// decision (NOTES-A.md): rev20 enrollment refuses non-string /
// aliased sources outright (0 ok, stricter fail-closed) instead
// of INT-next5 coerce-to-"unknown" (10 ok). Per-source 10/30,
// per-key 3/20 and concurrent-approval 5/12 blocks verbatim.
// INT-next5 adversarial ceremony wiring (child A). Synthetic only:
// fake ceremony/session over real loopback HTTP, fixture enrollment
// with a dummy DB (begin/verify paths touch no tables), fake-DB
// device approvals. No real IdP tenant, device or database.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { createNetworkServer } from "../http.mjs";
import { featureFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { enrollment } from "../enrollment.mjs";
import { deviceApprovals } from "../device-approval.mjs";
import { NetworkFailure } from "../delivery.mjs";
import { calculateJwkThumbprint } from "jose";

const tok = "a".repeat(43);
const device = () => {
  const { publicKey, privateKey } =
    generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    key: publicKey,
    spki: publicKey.export({ type: "spki", format: "der" })
      .toString("base64url"),
    sign: (c) => sign("sha256", Buffer.from(c), privateKey)
      .toString("base64url"),
    // B80: B78-B binds key to its JWK thumbprint.
    thumb: () => calculateJwkThumbprint(
      publicKey.export({ format: "jwk" })),
  };
};
const pairs = async (n) => Promise.all(Array.from({ length: n },
  async () => { const d = device(); return [d.key, await d.thumb()]; }));
const session = { relationships: {}, delivery: {}, rotate: async () => ({}) };
function fakeCeremony(calls) {
  return {
    begin: async (spki, sample, source) => {
      calls.push(["begin", sample, source]);
      return { url: "u", handle: tok, challenge: "c" };
    },
    finish: async () => { calls.push(["finish"]); throw new NetworkFailure("sign_in"); },
    requestDeviceApproval: async () => { calls.push(["request"]); return { id: tok }; },
    reviewDevice: async (access) => { calls.push(["review", access]); return { handle: tok }; },
    decideDevice: async () => { calls.push(["decide"]); return { status: "approved" }; },
    claimDevice: async () => { calls.push(["claim"]); return { access: "x" }; },
  };
}
async function serve(t, options) {
  const app = createNetworkServer(session, options);
  const address = await app.listen();
  t.after(() => app.close());
  const base = `http://127.0.0.1:${address.port}`;
  const req = async (path, { method = "POST", body, raw, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    return { status: res.status, body: await res.json() };
  };
  return { base, req };
}
const onFlags = () => featureFlags("oidc_ceremony:on", "lab", false);

test("flag parsing variants fail closed; duplicates refused consistently (AS5)", () => {
  const en = (...a) => {
    try { return featureFlags(...a).enabled("oidc_ceremony"); }
    catch { return "throw"; }
  };
  for (const bad of ["oidc_ceremony :on", "oidc_ceremony: on",
      "oidc_ceremony:ON", "OIDC_CEREMONY:on", "oidc_ceremony=true",
      "oidc_ceremony:on:extra", "oidc_ceremony:on;b05:on",
      "oidc_ceremоny:on", "oidc_ceremony：on"])
    assert.equal(en(bad, "lab", false), "throw", bad);
  assert.equal(en(["oidc_ceremony:on"], "lab", false), "throw");
  assert.equal(en(null, "lab", false), "throw");
  // Duplicate tokens (AS5): one strict parser shared by config+runtime,
  // contradictory/duplicate tokens refuse in both (no parser differential).
  assert.equal(en("oidc_ceremony:on,oidc_ceremony:off", "lab", false), "throw");
  assert.equal(en("oidc_ceremony:off,oidc_ceremony:on", "lab", false), "throw");
  assert.equal(en("oidc_ceremony:on,oidc_ceremony:on", "lab", false), "throw");
  assert.equal(en("oidc_ceremony:off,oidc_ceremony:on", "production", true), "throw");
  // Mode typo/case/whitespace and staging-ack truthiness.
  for (const mode of ["LAB", " lab", "lab ", "Production", null, 1])
    assert.equal(en("oidc_ceremony:on", mode, true), false, String(mode));
  for (const ack of ["1", 1, "true", "false", null])
    assert.equal(en("oidc_ceremony:on", "staging", ack), false, String(ack));
  assert.equal(en("oidc_ceremony:on", "staging", true), true);
});

test("config: ack/mode/duplicate variants startup-refused outside lab/staging+ack", () => {
  const base = {
    DATABASE_URL: "postgres://adda:secret@db.adda-sec02-synthetic.com:5432/adda?sslmode=verify-full",
    OIDC_ISSUER: "https://id.adda-sec02-synthetic.com",
    OIDC_CLIENT_ID: "adda-client",
    OIDC_CLIENT_SECRET: "secret-value-0123456789",
    OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/auth/callback",
    ADDA_APP_LINK_HOST: "app.adda-sec02-synthetic.com",
    ADDA_IDP: "zitadel",
    ADDA_FLAGS: "oidc_ceremony:on",
  };
  for (const ack of ["01", " 1", "1 ", "true", "yes", ""])
    assert.throws(() => loadConfig({ ...base, ADDA_MODE: "staging",
      ADDA_SYNTHETIC_DATA: ack }), /oidc_ceremony/, ack);
  assert.throws(() => loadConfig({ ...base, ADDA_MODE: "staging ",
    ADDA_SYNTHETIC_DATA: "1" }), /ADDA_MODE/);
  assert.throws(() => loadConfig({ ...base, ADDA_MODE: "production",
    ADDA_FLAGS: "oidc_ceremony:off,oidc_ceremony:on" }), /ADDA_FLAGS/); // AS5
  assert.throws(() => loadConfig({ ...base, ADDA_MODE: "production",
    ADDA_FLAGS: "oidc_ceremony:on,oidc_ceremony:off" }), /ADDA_FLAGS/);
  assert.doesNotThrow(() => loadConfig({ ADDA_MODE: "lab",
    ADDA_FLAGS: "oidc_ceremony:on" }));
});

test("flag-off ceremony routes indistinguishable from unknown paths", async (t) => {
  const calls = [];
  const { req } = await serve(t, {
    ceremony: fakeCeremony(calls), flags: featureFlags("", "lab", false),
  });
  const spki = device().spki;
  const cases = [
    { body: { version: 1, data: { spki } } },
    { method: "GET" },
    { body: {}, headers: { "content-type": "text/plain" } },
    { raw: "x".repeat(200000) },
    { body: { version: 1, data: { spki } },
      headers: { authorization: "Bearer " + tok } },
  ];
  for (const opt of cases) {
    const ceremony = await req("/v1/enrollment/begin", opt);
    const unknown = await req("/v1/nope", opt);
    assert.deepEqual(ceremony, unknown);
    assert.equal(ceremony.status, 404);
  }
  const review = await req("/v1/enrollment/review",
    { body: { version: 1, data: { id: tok, spki } } });
  assert.deepEqual(review, await req("/v1/nope",
    { body: { version: 1, data: { id: tok, spki } } }));
  assert.deepEqual(calls, []);
});

test("path, bearer, exact-field and content-type variants fail closed", async (t) => {
  const calls = [];
  const { req } = await serve(t, { ceremony: fakeCeremony(calls), flags: onFlags() });
  const spki = device().spki;
  const begin = { version: 1, data: { spki } };
  for (const path of ["/v1/enrollment/begin/", "/v1/enrollment/begin?x=1",
      "/v1/enrollment/%62egin", "/V1/enrollment/begin",
      "//v1/enrollment/begin", "/v1/enrollment/begin%2f"])
    assert.equal((await req(path, { body: begin })).status, 404, path);
  // Bearer on an unprotected route: any Authorization header refused.
  for (const authorization of ["Bearer " + tok, "bearer " + tok,
      "Basic abc", ""])
    assert.equal((await req("/v1/enrollment/begin",
      { body: begin, headers: { authorization } })).status, 400);
  // Protected route: only exact "Bearer <43-char token>".
  const review = { version: 1, data: { id: tok, spki } };
  for (const authorization of [undefined, "bearer " + tok,
      "Bearer  " + tok, "Bearer " + tok.slice(1), "Bearer " + tok + "a",
      "Bearer " + "a".repeat(42) + "+"])
    assert.equal((await req("/v1/enrollment/review", {
      body: review,
      headers: authorization === undefined ? {} : { authorization },
    })).status, 401, String(authorization));
  // Exact fields: extra/proto/version/data-shape refusals, no dispatch.
  for (const raw of [
      `{"version":1,"data":{"spki":"${spki}","__proto__":{"x":1}}}`,
      `{"version":1,"data":{"__proto__":{"spki":"${spki}"}}}`,
      `{"version":"1","data":{"spki":"${spki}"}}`,
      `{"version":1,"data":[]}`,
      `{"version":1,"data":{"spki":"${spki}"},"x":1}`,
      JSON.stringify({ version: 1, data: { spki: spki + "=" } }),
      "",
    ])
    assert.equal((await req("/v1/enrollment/begin", { raw })).status, 400, raw);
  assert.equal((await req("/v1/enrollment/decide", {
    body: { version: 1, data: { id: tok, handle: tok, approve: "true",
      signature: "abc" } },
    headers: { authorization: "Bearer " + tok },
  })).status, 400);
  for (const ct of ["text/json", "application/json;charset=utf8",
      "application/json;boundary=x", "application/json;charset=\"utf-8\""])
    assert.equal((await req("/v1/enrollment/begin",
      { body: begin, headers: { "content-type": ct } })).status, 415, ct);
  assert.deepEqual(calls, []);
  // XFF/X-Real-IP never become the ceremony source key.
  const ok = await req("/v1/enrollment/begin", { body: begin,
    headers: { "x-forwarded-for": "1.2.3.4", "x-real-ip": "5.6.7.8" } });
  assert.equal(ok.status, 200);
  assert.deepEqual(calls, [["begin", undefined, "127.0.0.1"]]);
});

test("malformed ceremony/flags wiring is 404, not a 500 oracle", async (t) => {
  const spki = device().spki;
  const begin = { version: 1, data: { spki } };
  for (const options of [
    { ceremony: {}, flags: onFlags() },
    { ceremony: { begin: "x" }, flags: onFlags() },
    { ceremony: [], flags: onFlags() },
    { ceremony: fakeCeremony([]), flags: {} },
    { ceremony: fakeCeremony([]), flags: "oidc_ceremony:on" },
    { ceremony: fakeCeremony([]),
      flags: { enabled: () => { throw new Error("boom"); } } },
    { ceremony: fakeCeremony([]), flags: { enabled: () => "yes" } },
  ]) {
    const { req } = await serve(t, options);
    const res = await req("/v1/enrollment/begin", { body: begin });
    assert.equal(res.status, 404, JSON.stringify(options.flags));
    assert.equal(res.body.error.code, "not_found");
  }
});

test("malformed junk cannot exhaust the ceremony throttle", async (t) => {
  const calls = [];
  const { req } = await serve(t, { ceremony: fakeCeremony(calls), flags: onFlags() });
  const spki = device().spki;
  for (let i = 0; i < 60; i++) {
    const junk = await req("/v1/enrollment/begin", {
      raw: "not json",
      headers: { "content-type": "text/plain",
        "x-forwarded-for": `10.0.0.${i}` },
    });
    assert.equal(junk.status, 415);
  }
  assert.equal((await req("/v1/enrollment/begin",
    { body: { version: 1, data: { spki } } })).status, 200);
  assert.equal((await req("/v1/enrollment/review", {
    body: { version: 1, data: { id: tok, spki } },
    headers: { authorization: "Bearer " + tok },
  })).status, 200);
  assert.equal((await req("/v1/enrollment/claim",
    { body: { version: 1, data: { id: tok, signature: "abc" } } })).status, 200);
});

test("well-formed begin junk cannot 429 finish/review/claim", async (t) => {
  const calls = [];
  const { req } = await serve(t, { ceremony: fakeCeremony(calls), flags: onFlags() });
  const spki = device().spki;
  for (let i = 0; i < 60; i++)
    assert.equal((await req("/v1/enrollment/begin",
      { body: { version: 1, data: { spki } } })).status, 200);
  assert.equal((await req("/v1/enrollment/begin",
    { body: { version: 1, data: { spki } } })).status, 429);
  // Finish reaches the ceremony (401 sign_in from the fake), the
  // authenticated review and the claim are in separate buckets.
  assert.equal((await req("/v1/enrollment/finish", {
    body: { version: 1, data: { handle: tok,
      callback: "https://app.example/cb?code=x&state=y", signature: "abc" } },
  })).status, 401);
  assert.equal((await req("/v1/enrollment/review", {
    body: { version: 1, data: { id: tok, spki } },
    headers: { authorization: "Bearer " + tok },
  })).status, 200);
  assert.equal((await req("/v1/enrollment/claim",
    { body: { version: 1, data: { id: tok, signature: "abc" } } })).status, 200);
});

test("concurrent begin cannot bypass per-source/per-key pending caps", async () => {
  const dummyDb = { transaction: async () => { throw new Error("dummy db"); } };
  const env = { ADDA_MODE: "lab" };
  {
    const auth = await enrollment(dummyDb, { fixture: true, env });
    const keys = Array.from({ length: 30 }, device);
    const r = await Promise.allSettled(
      keys.map((k) => auth.begin(k.spki, "Rokib", "1.2.3.4")));
    assert.equal(r.filter((x) => x.status === "fulfilled").length, 10);
  }
  {
    const auth = await enrollment(dummyDb, { fixture: true, env });
    const k = device();
    const r = await Promise.allSettled(Array.from({ length: 20 },
      (_, i) => auth.begin(k.spki, "Rokib", "src" + i)));
    assert.equal(r.filter((x) => x.status === "fulfilled").length, 3);
  }
  {
    // Union decision: non-string / aliased sources are refused
    // outright (rev20), never identity-keyed or coerced buckets.
    const auth = await enrollment(dummyDb, { fixture: true, env });
    let ok = 0;
    for (let i = 0; i < 15; i++) {
      try { await auth.begin(device().spki, "Rokib", { toString: () => "same" }); ok++; }
      catch { /* refused */ }
    }
    assert.equal(ok, 0);
    for (const aliased of ["1.2.3.4 ", "1.2.3.4\t", " 1.2.3.4", ""])
      await assert.rejects(auth.begin(device().spki, "Rokib", aliased),
        (e) => e.code === "sign_in");
  }
});

test("concurrent finish burns the handle exactly once; unknown ids generic", async () => {
  const dummyDb = { transaction: async () => { throw new Error("dummy db"); } };
  const auth = await enrollment(dummyDb,
    { fixture: true, env: { ADDA_MODE: "lab" } });
  const k = device();
  const b = await auth.begin(k.spki, "Rokib", "s");
  const sig = k.sign(b.challenge);
  const r = await Promise.allSettled([
    auth.finish(b.handle, b.url, sig),
    auth.finish(b.handle, b.url, sig),
    auth.requestDeviceApproval(b.handle, b.url, sig),
  ]);
  // Exactly one attempt gets past verifyCeremony (to the dummy DB);
  // the rest fail as generic sign_in, and replay stays burned.
  assert.equal(r.filter((x) => x.status === "rejected" &&
    x.reason.message === "dummy db").length, 1);
  assert.equal(r.filter((x) => x.status === "rejected" &&
    x.reason.code === "sign_in").length, 2);
  await assert.rejects(auth.finish(b.handle, b.url, sig),
    (e) => e.code === "sign_in");
  await assert.rejects(auth.reviewDevice(tok, tok, device().spki),
    (e) => e.code === "sign_in");
  await assert.rejects(auth.decideDevice(tok, tok, tok, true, "abc"),
    (e) => e.code === "sign_in");
  await assert.rejects(auth.claimDevice(tok, "abc"),
    (e) => e.code === "sign_in");
});

test("concurrent approval requests cannot bypass the per-account cap", async () => {
  // Fake DB: account with an active device, thumbprint free, audit
  // ok; commit latency after the checks widens the race window the
  // way a real database round-trip does.
  // B28-A pin fix: stub the AW1 to_regclass guard as present (as the
  // sibling rollback test below already does); rows: [] is now a
  // malformed guard result and audit fails closed, so every request
  // rejected before the cap was exercised. Cap assertion unchanged.
  const fakeDb = {
    transaction: async (work) => {
      const db = {
        query: async (sql) => {
          if (sql.includes("FROM orbit_accounts"))
            return { rows: [{ id: "acct-1" }] };
          if (sql.includes("d.revoked_at IS NULL LIMIT 1"))
            return { rows: [{ "?column?": 1 }] };
          if (sql.includes("to_regclass"))
            return { rows: [{ present: "orbit_security_audit" }] };
          return { rows: [] };
        },
      };
      const result = await work(db);
      await new Promise((r) => setTimeout(r, 20));
      return result;
    },
  };
  const approvals = deviceApprovals(fakeDb, Date.now, {});
  const verified = { issuer: "https://id.example", subject: "sub-1" };
  const deadline = Date.now() + 300000;
  const r = await Promise.allSettled((await pairs(12)).map(
    (p) => approvals.request(verified, ...p, deadline)));
  assert.equal(r.filter((x) => x.status === "fulfilled").length, 5);
});

test("approval reservation is rollback-safe and re-invocation-safe", async () => {
  const verified = { issuer: "https://id.example", subject: "sub-1" };
  const deadline = Date.now() + 300000;
  const mkDb = (mode) => ({
    transaction: async (work) => {
      const db = { query: async (sql) => {
        if (sql.includes("FROM orbit_accounts"))
          return { rows: [{ id: "acct-1" }] };
        if (sql.includes("d.revoked_at IS NULL LIMIT 1"))
          return { rows: [{ "?column?": 1 }] };
        if (sql.includes("to_regclass"))
          return { rows: [{ present: "orbit_security_audit" }] };
        if (sql.includes("INSERT INTO orbit_security_audit") &&
            mode === "rollback")
          throw new Error("audit boom"); // rollback AFTER reserve
        return { rows: [] };
      } };
      const result = await work(db);
      if (mode === "reinvoke") await work(db); // wrapper retry
      await new Promise((r) => setTimeout(r, 5));
      return result;
    },
  });
  { // 12 concurrent, every txn rolls back after reserving: all
    // fail, and no reservation leaks -- a healthy DB then admits
    // exactly cap 5 of the next 12.
    const approvals = deviceApprovals(mkDb("rollback"), Date.now, {});
    const r = await Promise.allSettled((await pairs(12)).map(
      (p) => approvals.request(verified, ...p, deadline)));
    assert.equal(r.filter((x) => x.status === "fulfilled").length, 0);
  }
  {
    let mode = "rollback";
    const db = { transaction: (w) => mkDb(mode).transaction(w) };
    const approvals = deviceApprovals(db, Date.now, {});
    await assert.rejects(
      approvals.request(verified, ...(await pairs(1))[0], deadline));
    mode = "ok";
    const r = await Promise.allSettled((await pairs(12)).map(
      (p) => approvals.request(verified, ...p, deadline)));
    assert.equal(r.filter((x) => x.status === "fulfilled").length, 5);
  }
  { // Callback re-invoked by a retrying wrapper: one reservation,
    // released once; cap still exactly 5 of 12, no leak/shrink.
    const approvals = deviceApprovals(mkDb("reinvoke"), Date.now, {});
    const r = await Promise.allSettled((await pairs(12)).map(
      (p) => approvals.request(verified, ...p, deadline)));
    assert.equal(r.filter((x) => x.status === "fulfilled").length, 5);
  }
});
