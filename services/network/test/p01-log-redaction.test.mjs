// P01 synthetic log-scan test: proves handle / challenge / code /
// tokens / sub / secret never reach a log line, including nested
// objects, headers, callback URLs, error messages and free text.
// All values are synthetic. This is the CI-suitable scan the
// checklist asks for; scanForSecrets reports labels, not values.
import assert from "node:assert/strict";
import test from "node:test";
import { redactForLog, safeLogLine, scanForSecrets, scrubString } from "../log-redaction.mjs";

const SECRETS = {
  handle: "hdl_9fK2mQ7xR4vN8pL3sT6wY1zA5bC0dE",
  challenge: "ORBIT-device-v1.challenge_7Hk3P9mQ2xR8vN4sT6wY1zA5bC0",
  code: "authcode_4vN8pL3sT6wY1zA5bC0dE9fK2mQ7xR",
  accessToken: "at_8pL3sT6wY1zA5bC0dE9fK2mQ7xR4vN8pL3",
  refreshToken: "rt_6wY1zA5bC0dE9fK2mQ7xR4vN8pL3sT6wY1",
  idToken: "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMtc3ViIn0.signaturepart9fK2mQ7xR4vN8",
  sub: "synthetic-sub-2481",
  clientSecret: "cs_3sT6wY1zA5bC0dE9fK2mQ7xR4vN8pL3sT",
  verifier: "verifier_9fK2mQ7xR4vN8pL3sT6wY1zA5bC0dE9fK2",
  state: "state_5bC0dE9fK2mQ7xR4vN8pL3sT6wY1zA5bC",
  nonce: "nonce_0dE9fK2mQ7xR4vN8pL3sT6wY1zA5bC0d",
  session: "sess_2mQ7xR4vN8pL3sT6wY1zA5bC0dE9fK2mQ7",
};
const ALL = Object.values(SECRETS);

test("log-scan: full synthetic ceremony record leaks nothing", () => {
  const line = safeLogLine("info", "ceremony_finish_failed", {
    op: "finish", status: 401, ms: 123, count: 2,
    error_code: "sign_in",
    handle: SECRETS.handle,
    challenge: SECRETS.challenge,
    code: SECRETS.code,
    sub: SECRETS.sub,
    client_secret: SECRETS.clientSecret,
    nested: {
      access_token: SECRETS.accessToken,
      refreshToken: SECRETS.refreshToken,
      id_token: SECRETS.idToken,
      verifier: SECRETS.verifier,
      state: SECRETS.state,
      nonce: SECRETS.nonce,
      session: SECRETS.session,
      subject_id: SECRETS.sub,
    },
    headers: {
      authorization: `Bearer ${SECRETS.accessToken}`,
      cookie: `session=${SECRETS.session}`,
      "content-type": "application/json",
    },
    callback: `https://app.invalid/callback?code=${SECRETS.code}&state=${SECRETS.state}`,
    detail: `exchange failed for sub=${SECRETS.sub} code=${SECRETS.code}`,
  }, { secrets: ALL, ts: "2026-12-26T00:00:00.000Z" });

  assert.deepEqual(scanForSecrets(line, SECRETS), []);
  const parsed = JSON.parse(line);
  // Observability surface survives; secrets do not.
  assert.equal(parsed.event, "ceremony_finish_failed");
  assert.equal(parsed.op, "finish");
  assert.equal(parsed.status, 401);
  assert.equal(parsed.ms, 123);
  assert.equal(parsed.error_code, "sign_in");
  assert.equal(parsed.handle, "[redacted]");
  assert.equal(parsed.code, "[redacted]");
  assert.equal(parsed.sub, "[redacted]");
  assert.equal(parsed.nested.refreshToken, "[redacted]");
  assert.equal(parsed.headers.authorization, "[redacted]");
});

test("log-scan: redaction holds WITHOUT known-secret list (keys + patterns)", () => {
  const line = safeLogLine("error", "ceremony_error", {
    handle: SECRETS.handle, challenge: SECRETS.challenge,
    code: SECRETS.code, sub: SECRETS.sub,
    clientSecret: SECRETS.clientSecret,
    tokens: [SECRETS.accessToken, SECRETS.idToken],
    url: `https://app.invalid/cb?code=${SECRETS.code}&state=${SECRETS.state}#x`,
    auth: `Bearer ${SECRETS.accessToken}`,
    freeText: `handle=${SECRETS.handle} sub: ${SECRETS.sub}`,
  }, { ts: "2026-12-26T00:00:00.000Z" });
  assert.deepEqual(scanForSecrets(line, SECRETS), []);
});

test("key variants all redacted (case/separator/suffix)", () => {
  const out = redactForLog({
    Handle: "x1", CHALLENGE: "x2", "client-secret": "x3",
    pushToken: "x4", turn_secret: "x5", Subject: "x6",
    code_verifier: "x7", refresh: "x8", state: "x9",
    spki: "x10", allowlist: "issuer|subject",
  });
  assert.ok(Object.values(out).every((v) => v === "[redacted]"));
});

test("error objects: safe code kept, message scrubbed, stack/props dropped", () => {
  const err = new Error(`token exchange failed code=${SECRETS.code} sub=${SECRETS.sub}`);
  err.code = "sign_in";
  err.handle = SECRETS.handle;
  const out = redactForLog({ err });
  assert.equal(out.err.error_code, "sign_in");
  assert.deepEqual(scanForSecrets(JSON.stringify(out), SECRETS), []);
  assert.equal(out.err.stack, undefined);
  assert.equal(out.err.handle, undefined);
});

test("scrubString: JWT, bearer, email, UUID, opaque token; SHA and words spared", () => {
  assert.equal(scrubString(`jwt ${SECRETS.idToken} end`), "jwt [redacted] end");
  assert.equal(scrubString(`Authorization: Bearer ${SECRETS.accessToken}`),
    "Authorization: Bearer [redacted]");
  assert.equal(scrubString("user synthetic.person@example.invalid failed"),
    "user [redacted] failed");
  assert.equal(scrubString("account 123e4567-e89b-12d3-a456-426614174000"),
    "account [redacted]");
  assert.ok(!scrubString(`tok ${SECRETS.session}`).includes(SECRETS.session));
  const sha = "93e80194aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"; // 40 lower-hex
  assert.equal(scrubString(`checkpoint ${sha}`), `checkpoint ${sha}`);
  assert.equal(scrubString("ceremony_finish_failed"), "ceremony_finish_failed");
});

test("known-secret scrub catches short/opaque values patterns would miss", () => {
  const shortSub = "sub-42x";
  assert.equal(scrubString(`who ${shortSub} ok`, [shortSub]), "who [redacted] ok");
  // Sub-4-char values are not scrubbed (would mangle ordinary text);
  // such values must be protected by key redaction instead.
  assert.equal(scrubString("a abc b", ["abc"]), "a abc b");
});

test("safe-shape fields: error_code/op validated, unsafe values redacted", () => {
  const out = redactForLog({
    error_code: "sign_in", op: "finish", breaker_state: "half_open",
    bad: undefined,
  });
  assert.deepEqual(out, { error_code: "sign_in", op: "finish", breaker_state: "half_open" });
  assert.equal(redactForLog({ error_code: SECRETS.code }).error_code, "[redacted]");
  assert.equal(redactForLog({ op: "finish; rm -rf" }).op, "[redacted]");
});

test("structure guards: circular, deep, long, non-plain values cannot blow up a log line", () => {
  const circular = { op: "finish" };
  circular.self = circular;
  assert.equal(redactForLog(circular).self, "[circular]");
  let deep = { handle: SECRETS.handle };
  for (let i = 0; i < 20; i++) deep = { nested: deep };
  assert.ok(!JSON.stringify(redactForLog(deep)).includes(SECRETS.handle));
  assert.ok(redactForLog("x".repeat(5000)).length <= 512);
  assert.equal(redactForLog({ fn: () => SECRETS.code }).fn, "[redacted]");
  assert.equal(redactForLog({ n: 42, b: true, z: null }).n, 42);
});

test("safeLogLine pins level/event shapes", () => {
  const line = JSON.parse(safeLogLine("shout", `bad event ${SECRETS.code}`, {},
    { ts: "2026-12-26T00:00:00.000Z" }));
  assert.equal(line.level, "info");
  assert.equal(line.event, "invalid_event");
  assert.deepEqual(scanForSecrets(JSON.stringify(line), SECRETS), []);
});

test("safeLogLine fields cannot override pinned ts/level/event", () => {
  const line = JSON.parse(safeLogLine("warn", "real_event",
    { ts: SECRETS.code, level: "error", event: "fake_event" },
    { ts: "2026-12-26T00:00:00.000Z" }));
  assert.equal(line.ts, "2026-12-26T00:00:00.000Z");
  assert.equal(line.level, "warn");
  assert.equal(line.event, "real_event");
});

test("scanForSecrets itself never echoes values, only labels", () => {
  const leaked = scanForSecrets(`oops ${SECRETS.code}`, SECRETS);
  assert.deepEqual(leaked, ["code"]);
  assert.ok(!JSON.stringify(leaked).includes(SECRETS.code));
  assert.deepEqual(scanForSecrets("clean line", SECRETS), []);
});
