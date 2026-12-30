// P01 log redaction (synthetic hardening; wired as defence in
// depth in config.mjs logLine + http.mjs error logging). Checklist requirement: structured logs must never contain
// handle, challenge, authorization code, callback URL query,
// tokens, client secret, or `sub`; proven by a synthetic log-scan
// test (test/log-redaction.test.mjs), suitable for CI.
//
// Relationship to the overlay: config.mjs logLine() is already an
// allowlist (fixed field names, safe-shaped values) and stays the
// first line of defence -- keep using it for server logs. This
// module is defence in depth for the places an allowlist cannot
// reach: error objects, upstream/IdP failures, header dumps, and
// any future structured field. redactForLog() deep-copies a value
// with sensitive keys and secret-shaped strings removed;
// safeLogLine() emits one JSON line through it. scanForSecrets()
// is the CI/test scanner: given known synthetic secret values it
// reports WHICH labels leaked, never the values.
//
// Deliberate strictness (rename fields rather than weaken this):
// - key `code` is always redacted: in ceremony context it is the
//   authorization code. Log error codes as `error_code` (safe
//   shape enforced) instead. Same for `state` (OIDC state, not
//   breaker state -- log `breaker_state`) and `refresh`.
// - `sub`/`subject` always redacted, even short: (iss, sub) is
//   the account identity and the allowlist is PII config.
// - Free-text scrubbing is pattern-based and therefore a backstop,
//   not a proof: the proof is key redaction + not logging bodies,
//   headers, or callback URLs in the first place. Callers that
//   know the live secret values should pass them as `secrets` so
//   exact occurrences are scrubbed wherever they appear.

const REDACTED = "[redacted]";

// Key names compared after lower-casing and stripping non-
// alphanumerics, so client_secret / clientSecret / Client-Secret
// all match. Suffix rule below catches *token/*secret variants.
const SENSITIVE_KEYS = new Set([
  "handle", "challenge", "code", "authcode", "authorizationcode",
  "token", "accesstoken", "refreshtoken", "idtoken", "sessiontoken",
  "refresh", "session", "authorization", "bearer", "cookie",
  "setcookie", "secret", "clientsecret", "password", "passwd",
  "verifier", "codeverifier", "nonce", "state", "sub", "subject",
  "subjectid", "spki", "devicekey", "privatekey", "publickey",
  "allowlist", "callbackurl", "redirecturi", "authurl",
  // B7-B AC6: credential/content-bearing field names of this
  // codebase were missing, so short or low-entropy values
  // leaked verbatim (verified grant/envelope/apiKey/
  // credential/welcome/otp all emitted); only long opaque
  // shapes were caught by the string scrubber. Content and
  // credential fields are redacted by key, whatever the value.
  "grant", "envelope", "welcome", "commit", "package",
  "payload", "credential", "credentials", "apikey", "otp",
  "pin", "thumbprint", "blobref", "alias", "title",
  "location", "email", "phone",
  // B22-B AR6: the remaining content-bearing field names of
  // this codebase (poll question/options, message
  // body/text/answer, call SDP/candidate, device label/name)
  // leaked verbatim when short.
  "question", "options", "message", "body", "text", "answer",
  "sdp", "candidate", "label", "name",
  // B32-B BB1: compound credential names leaked short values
  // verbatim (passcode/otpCode/verificationCode/sessionId/
  // authHeader/cookieValue verified); the set had only the
  // bare code/otp/session/cookie forms.
  "passcode", "otpcode", "verificationcode", "resetcode",
  "devicecode", "pincode", "sessionid", "authheader",
  "cookievalue",
]);
// Fields allowed through only in a safe shape (mirrors logLine):
// error_code/status/op/ms/count are the observability surface.
const SAFE_SHAPE_KEYS = new Set(["errorcode", "errcode", "op", "event", "breakerstate"]);

const normalizeKey = (key) => String(key).toLowerCase().replace(/[^a-z0-9]/g, "");
function isSensitiveKey(key) {
  const k = normalizeKey(key);
  // BB1: suffix compounds (userPassword, clientCredential,
  // refreshSessionId) likewise; error_code is not a *code
  // suffix match here and stays observable via SAFE_SHAPE_KEYS.
  // B35-C BE2: *code/*key compounds (recoveryCode, inviteCode,
  // signingKey, masterKey) leaked short values verbatim; BB1's
  // specific list could not cover the family. error_code /
  // err_code stay observable via SAFE_SHAPE_KEYS.
  return SENSITIVE_KEYS.has(k) || k.endsWith("token") ||
    k.endsWith("secret") || k.endsWith("password") ||
    k.endsWith("passwd") || k.endsWith("credential") ||
    k.endsWith("sessionid") || k.endsWith("key") ||
    (k.endsWith("code") && k !== "errorcode" && k !== "errcode");
}

// B24-B AT1: AR6 taught the object-key set the content/PII
// field names, but the free-text scrubbers never learned them,
// so "title: ...", "phone: ..." and "?title=..." leaked short
// values verbatim. Mirror the key set in both patterns.
const QUERY_SECRET =
  /([?&#](?:code|state|nonce|token|access_token|refresh_token|id_token|accessToken|refreshToken|idToken|sessionToken|authorization|deviceKey|privateKey|publicKey|subjectId|subject|handle|challenge|client_secret|clientSecret|sub|grant|otp|api_key|apiKey|title|location|email|phone|name|options|alias|label|question|message|body|text|answer|sdp|candidate|envelope|welcome|credential|credentials|blobRef|thumbprint|pin|payload|package|commit|callback_url|callbackUrl|redirect_uri|redirectUri|auth_url|authUrl|sessionId|authHeader|cookieValue|passcode|verificationCode|[A-Za-z][A-Za-z0-9_]*?(?:Code|Key|_code|_key))=)[^&\s\"'#]+/gi;
// B19-B AO2: the key may be quoted (JSON-shaped free text, e.g.
// an upstream error body embedded in a message). The closing
// quote after the key previously broke the key[:=] match, so
// short secrets in JSON text leaked verbatim (only >=32-char
// opaque shapes were caught by the backstop below).
const KV_SECRET =
  /(["']?)(handle|challenge|code|state|nonce|subjectId|subject|sub|client_secret|clientSecret|access_token|refresh_token|id_token|accessToken|refreshToken|idToken|sessionToken|deviceKey|privateKey|publicKey|token|refresh|verifier|password|passwd|secret|grant|envelope|welcome|credential|credentials|api_key|apiKey|otp|blobRef|question|options|message|body|text|answer|sdp|candidate|label|name|title|location|email|phone|alias|thumbprint|pin|payload|package|commit|callback_url|callbackUrl|redirect_uri|redirectUri|auth_url|authUrl|allowlist|cookie|bearer|sessionId|authHeader|cookieValue|passcode|verificationCode|session|[A-Za-z][A-Za-z0-9_]*?(?:Code|Key|_code|_key))\1(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}&"']+)/gi;
// B27-B AW2: AT1 mirrored the content/PII keys into free text,
// but plain/camelCase credential keys (token, authorization,
// accessToken, deviceKey, ...) were missing, so short values
// leaked verbatim; and an unquoted "authorization: Basic <cred>"
// is scheme + credential, which the single-token KV value left
// half behind. Mirror the credential key set; consume the
// scheme pair whole (quoted values already match whole above).
const AUTH_SCHEME =
  /(\bauthorization["']?\s*[:=]\s*["']?)(?:(Basic|Bearer|Digest)\s+)?[^\s,;}&"']+/gi;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
// JWT shape: three base64url segments (header.payload.signature).
const JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
// Opaque-token backstop: >=32 base64url chars mixing digits and
// letters with upper-case or _/- (handles, challenges, session
// tokens). Pure lower-case hex (git SHAs) is spared deliberately;
// a hex-only secret in free text is covered only via `secrets`.
const OPAQUE = /[A-Za-z0-9_-]{32,}/g;

export function scrubString(text, secrets = []) {
  // B59-C: a throwing toString / secret-element getter
  // crashed the logger raw (verified); unreadable text is
  // [redacted] and unreadable secrets degrade to pattern
  // scrubbing only, never a raw throw.
  let out;
  try { out = String(text); } catch { return REDACTED; }
  // B4-B Z2: a non-array secrets argument (string/object) used
  // to iterate characters or throw; the logger must not throw.
  try {
    secrets = Array.isArray(secrets) ? [...secrets] : [];
  } catch { secrets = []; }
  for (const secret of secrets)
    if (typeof secret === "string" && secret.length >= 4)
      out = out.split(secret).join(REDACTED);
  return out
    .replace(AUTH_SCHEME, (m, prefix, scheme) =>
      prefix + (scheme ? scheme + " " : "") + REDACTED)
    .replace(QUERY_SECRET, `$1${REDACTED}`)
    .replace(KV_SECRET, `$1$2$1$3${REDACTED}`)
    .replace(BEARER, `Bearer ${REDACTED}`)
    .replace(JWT, REDACTED)
    .replace(EMAIL, REDACTED)
    .replace(UUID, REDACTED)
    .replace(OPAQUE, (m) =>
      /\d/.test(m) && /[A-Za-z]/.test(m) && /[A-Z_-]/.test(m) ? REDACTED : m);
}

const MAX_DEPTH = 6;
const MAX_ITEMS = 50;
const MAX_STRING = 512;

export function redactForLog(value, options = {}, depth = 0, seen = new WeakSet()) {
  // B4-B Z2 hardening (all reproduced pre-fix):
  // - object KEYS were emitted verbatim, so a secret/email used
  //   as a key leaked whole; keys are scrubbed + truncated now,
  //   and __proto__ is defined as data, never a prototype write;
  // - Buffer/TypedArray values expanded to {0:83,1:51,...} byte
  //   maps, trivially reconstructing the secret; any non-plain
  //   object (Buffer, Date, Map, Set, class instance) is now
  //   redacted outright;
  // - strings were sliced to 512 BEFORE scrubbing, so a secret
  //   crossing the boundary leaked its first bytes; scrubbing
  //   now runs on a wider window and truncation is last;
  // - a throwing getter (or proxy) crashed the logger with the
  //   secret in its own error message; every property read is
  //   guarded and degrades to [redacted];
  // - null/non-object options destructured-threw.
  // B59-C: options.secrets was read twice (Array.isArray +
  // value) outside the guard, so a flipping/throwing getter
  // crashed the logger raw (verified). Read exactly once,
  // guarded; array/shapeless options carry no secrets.
  let secrets = [];
  try {
    // Secrets are honoured from any object shape: scrubbing
    // more is the fail-closed direction for a logger.
    const opt = options && typeof options === "object"
      ? options.secrets : undefined;
    if (Array.isArray(opt)) secrets = [...opt];
  } catch { secrets = []; }
  try {
    if (typeof value === "string")
      return scrubString(value.slice(0, 8192), secrets).slice(0, MAX_STRING);
    if (typeof value === "number" || typeof value === "boolean" || value === null)
      return value;
    if (value === undefined) return undefined;
    if (typeof value !== "object") return REDACTED; // function/symbol/bigint
    if (seen.has(value)) return "[circular]";
    if (depth >= MAX_DEPTH) return "[truncated]";
    seen.add(value);
    try {
      if (value instanceof Error) {
        // Name + safe-shaped code + scrubbed message only; never the
        // stack (paths/args) or arbitrary attached properties.
        const read = (key) => { try { return value[key]; } catch { return undefined; } };
        const out = { name: scrubString(String(read("name") ?? "Error").slice(0, 8192), secrets).slice(0, 128) };
        const code = read("code");
        if (typeof code === "string" && /^[a-z0-9_]{1,64}$/.test(code))
          out.error_code = code;
        out.message = scrubString(String(read("message") ?? "").slice(0, 8192), secrets).slice(0, MAX_STRING);
        return out;
      }
      if (Array.isArray(value))
        return value.slice(0, MAX_ITEMS).map((item) => {
          try { return redactForLog(item, { secrets }, depth + 1, seen); }
          catch { return REDACTED; }
        });
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) return REDACTED;
      const out = {};
      const set = (key, v) => {
        if (key === "__proto__")
          Object.defineProperty(out, key, { value: v, enumerable: true,
            writable: true, configurable: true });
        else out[key] = v;
      };
      for (const key of Object.keys(value).slice(0, MAX_ITEMS)) {
        // Field names are short identifiers; anything else
        // (email, token-shaped, over-long) is not a field name
        // and is replaced rather than emitted. A short secret
        // used as a key is indistinguishable from a field name
        // by shape alone -- pass it in `secrets` (scrubbed here).
        const safeKey = /^[A-Za-z0-9_.-]{1,32}$/.test(key)
          ? scrubString(key, secrets) : REDACTED;
        if (isSensitiveKey(key)) { set(safeKey, REDACTED); continue; }
        let v;
        try { v = value[key]; } catch { set(safeKey, REDACTED); continue; }
        const k = normalizeKey(key);
        if (SAFE_SHAPE_KEYS.has(k) && typeof v === "string" &&
            !/^[a-z0-9_:-]{1,64}$/.test(v)) { set(safeKey, REDACTED); continue; }
        const redacted = redactForLog(v, { secrets }, depth + 1, seen);
        if (redacted !== undefined) set(safeKey, redacted);
      }
      return out;
    } finally {
      seen.delete(value);
    }
  } catch {
    return REDACTED;
  }
}

// One structured JSON log line. level/event are pinned to safe
// shapes (anything else becomes "invalid"), fields pass through
// redactForLog. ts is caller-supplied in tests for determinism.
export function safeLogLine(level, event, fields = {}, options = {}) {
  // B59-C: options were destructured unguarded (throwing
  // getter crashed raw, verified) and an array carrying
  // secrets/ts was honoured like plain options. Snapshot
  // once, guarded; shapeless options carry neither.
  let secrets = [], ts;
  try {
    if (options && typeof options === "object") {
      const s = options.secrets;
      if (Array.isArray(s)) secrets = [...s];
      // ts is honoured only from plain options (array
      // options carrying ts are shapeless wiring).
      if (!Array.isArray(options)) ts = options.ts;
    }
  } catch { secrets = []; ts = undefined; }
  const safeLevel = ["debug", "info", "warn", "error"].includes(level) ? level : "info";
  const safeEvent = typeof event === "string" && /^[a-z0-9_]{1,64}$/.test(event)
    ? event : "invalid_event";
  // Redacted fields first: a caller-supplied ts/level/event field
  // must never override the pinned ones.
  return JSON.stringify({
    ...redactForLog(fields && typeof fields === "object" ? fields : {}, { secrets }),
    // B4-B Z2: a caller-supplied ts was emitted verbatim (a
    // secret in ts leaked); only an ISO-shaped ts passes.
    ts: typeof ts === "string" &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(ts)
      ? ts : new Date().toISOString(),
    level: safeLevel,
    event: safeEvent,
  });
}

// CI/test scanner: `labelled` is {label: secretValue}. Returns the
// labels whose value appears verbatim in `text` (empty = clean).
// Labels only in the result, so a failing scan does not itself
// print the secret into CI logs.
export function scanForSecrets(text, labelled) {
  // B59-C: unreadable text/labelled values threw raw out of
  // the scanner (verified). A scanner that cannot read its
  // input cannot prove it clean: report the label(s).
  let haystack = null;
  try { haystack = String(text); } catch { haystack = null; }
  let keys = [];
  try {
    keys = labelled && typeof labelled === "object"
      ? Object.keys(labelled) : [];
  } catch { keys = []; }
  const leaked = [];
  for (const label of keys) {
    let v;
    try { v = labelled[label]; } catch { leaked.push(label); continue; }
    if (typeof v !== "string" || v.length < 4) continue;
    if (haystack === null || haystack.includes(v))
      leaked.push(label);
  }
  return leaked;
}
