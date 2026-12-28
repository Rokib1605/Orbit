// AUTONOMOUS-NEXT2-B wiring prep: real P04 flag tokens
// (flags.mjs/config.mjs) + P01 token/JWKS fetch timeout
// (identity/idp-fetch.mjs). Synthetic only; no network beyond a
// fake fetch; flags remain off by default everywhere.
import assert from "node:assert/strict";
import test from "node:test";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { timedFetch } from "../../identity/idp-fetch.mjs";

const P04 = ["p04_outbox", "p04_vault", "p04_attachment_bytes"];
const stagingEnv = (extra = {}) => ({
  ADDA_MODE: "staging",
  DATABASE_URL: "postgres://u:p@db.internal:5432/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://id.adda-sec02-synthetic.com",
  OIDC_CLIENT_ID: "adda", OIDC_CLIENT_SECRET: "x".repeat(32),
  OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/callback",
  ...extra,
});

test("P04 flags: known tokens, default OFF in lab/staging/production", () => {
  for (const mode of ["lab", "staging", "production"]) {
    const f = featureFlags("", mode, true);
    for (const name of P04) assert.equal(f.enabled(name), false, mode + name);
  }
  // Token parses now (previously unknown -> startup throw).
  assert.equal(parseFlags("p04_outbox:on").get("p04_outbox"), true);
});

test("P04 flags: opt-in lab only, staging needs ack, production never", () => {
  const all = P04.map((n) => n + ":on").join(",");
  for (const name of P04) {
    assert.equal(featureFlags(all, "lab", false).enabled(name), true);
    assert.equal(featureFlags(all, "staging", true).enabled(name), true);
    assert.equal(featureFlags(all, "staging", false).enabled(name), false);
    assert.equal(featureFlags(all, "staging", "1").enabled(name), false);
    assert.equal(featureFlags(all, "production", true).enabled(name), false);
    assert.equal(featureFlags(all, "bogus-mode", true).enabled(name), false);
  }
  // Explicit off always wins; snapshot carries the new keys false.
  assert.equal(featureFlags("p04_vault:off", "lab", false)
    .enabled("p04_vault"), false);
  const snap = featureFlags("", "lab", false).snapshot();
  for (const name of P04) assert.equal(snap[name], false);
});

test("config: P04 :on startup-refused production + staging-no-ack", () => {
  assert.throws(
    () => loadConfig(stagingEnv({ ADDA_FLAGS: "p04_outbox:on" })),
    /p04_outbox in staging requires ADDA_SYNTHETIC_DATA=1/);
  const ok = loadConfig(stagingEnv({
    ADDA_FLAGS: "p04_outbox:on,p04_vault:on,p04_attachment_bytes:on",
    ADDA_SYNTHETIC_DATA: "1",
  }));
  assert.equal(ok.mode, "staging");
  assert.throws(() => loadConfig({
    ...stagingEnv(), ADDA_MODE: "production",
    ADDA_IDP: "zitadel", ADDA_APP_LINK_HOST: "app.adda-sec02-synthetic.com",
    ADDA_FLAGS: "p04_vault:on", ADDA_SYNTHETIC_DATA: "1",
  }), /p04_vault must stay off in production/);
});

test("timedFetch: hung IdP fetch aborts at deadline", async () => {
  const hung = (url, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener("abort",
      () => reject(opts.signal.reason), { once: true });
  });
  const f = timedFetch(hung, 100);
  const started = Date.now();
  await assert.rejects(f("https://id.invalid/token", {}),
    (e) => e.name === "TimeoutError" || e.name === "AbortError");
  assert.ok(Date.now() - started < 2_000);
});

test("timedFetch: caller signal merged, fast fetch untouched", async () => {
  const seen = [];
  const fast = async (url, opts) => { seen.push(opts); return { ok: true }; };
  const f = timedFetch(fast, 5_000);
  assert.deepEqual(await f("https://id.invalid/jwks", { method: "GET" }),
    { ok: true });
  assert.equal(seen[0].method, "GET");
  assert.ok(seen[0].signal instanceof AbortSignal);
  assert.equal(seen[0].signal.aborted, false);
  const ctl = new AbortController();
  const hung = (url, opts) => new Promise((_, reject) =>
    opts.signal.addEventListener("abort",
      () => reject(opts.signal.reason), { once: true }));
  const pending = timedFetch(hung, 60_000)("https://id.invalid/token",
    { signal: ctl.signal });
  const assertion = assert.rejects(pending,
    (e) => e.name === "AbortError");
  ctl.abort();
  await assertion;
});

test("timedFetch: invalid config throws, no disable value", () => {
  for (const bad of [0, -1, 99, 60_001, 1.5, NaN, Infinity, "5000", null])
    assert.throws(() => timedFetch(fetch, bad), /idp_fetch_config_invalid/);
  assert.throws(() => timedFetch(null, 5_000), /idp_fetch_config_invalid/);
  assert.equal(typeof timedFetch(fetch), "function"); // default 5 s
});
