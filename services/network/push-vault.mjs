// B37-C push token vault + FCM dispatch adapter (fail-closed).
//
// notifications.mjs documented the blocker: orbit_push_tokens stores
// token HASHES, which no provider can dispatch to. This slice adds:
// - a sealed token vault: provider tokens encrypted at rest with
//   AES-256-GCM (node:crypto, established AEAD; no invented crypto),
//   key injected by the integrator from KMS/secret management and
//   never generated, defaulted, logged or returned here. Each seal
//   binds account+device+provider as AAD, so a ciphertext moved to
//   another row fails authentication. Plaintext tokens exist only
//   inside register() input and the dispatch adapter's provider
//   call; vault reads for any other purpose do not exist.
// - an FCM HTTP v1 dispatch adapter implementing the
//   notifications.mjs provider boundary send({deviceId, provider,
//   kind, dedupKey}) -> {ok:true} | {expired:true} | throw.
//   Wake-up only payload (kind + dedupKey data, no title/body/
//   sender/content; per-kind collapse/TTL from
//   PUSH_WAKEUP_POLICY). Delivery is claimed ONLY on a provider
//   200 with a message name. B87-B classification (see
//   notifications.mjs): UNREGISTERED / invalid-token
//   INVALID_ARGUMENT -> {expired:true} (prune);
//   SENDER_ID_MISMATCH / payload INVALID_ARGUMENT /
//   THIRD_PARTY_AUTH_ERROR / PERMISSION_DENIED ->
//   {permanent:true} (drop, never prune -- a wrong-project
//   credential makes EVERY token mismatch, and pruning the
//   whole registry on an operator config error is exactly
//   the B38-C mass-prune failure);
//   quota/unavailable/internal/auth-refresh/network/malformed
//   throw transient, carrying a bounded retryAfterMs when the
//   provider sent Retry-After. Without project id, access-token
//   provider, vault, or the b37_push_vault gate, construction fails
//   closed `unavailable` — there is no silent no-op sender.
// - mockFcmAdapter(): explicitly labelled synthetic double for lab
//   tests. It returns delivered:false and never claims delivery.
//
// The vault table here is in-memory (lab/synthetic staging slice);
// production is refused until durable storage + KMS key custody are
// owner-provisioned. Key rotation: rewrap() re-seals every entry
// from the old key to a new injected key atomically per entry.
// B41-C: sealPushToken/openPushToken below are the same seal/open
// exported for the durable wiring in push-tokens.mjs
// (orbit_push_vault, migration 037, same transaction as the hash
// row, gated by b37_push_vault + an injected key). The durable
// path changes no crypto and invents no key custody: the key is
// still integrator-injected (KMS is an owner gate) and plaintext
// still exists only inside register() input and the dispatch
// adapter's provider call.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";
import { PUSH_WAKEUP_POLICY, wakeupDedupKeyOk }
  from "./notifications.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const PROVIDERS = ["fcm", "apns", "webpush"];
const KINDS = ["message", "call", "reminder", "meetup"];
// B58-C: an array carrying the fields destructured like a
// plain options/args object and minted the vault/adapter
// (object-store B49-C parity). Only a plain object may wire
// or address the vault; arrays are shapeless.
const plain = (v) => v && typeof v === "object" && !Array.isArray(v);
const idOk = (v) => typeof v === "string" && v.length >= 1 && v.length <= 128;
const tokenOk = (v) => typeof v === "string" && /^[!-~]{16,512}$/.test(v);
// B46-C: `k.length === 32` trusted a Uint8Array subclass getter:
// a 16-byte key lying about length passed, and Buffer.from(k)
// copied padding/garbage past the real bytes as key material.
// Snapshot through the intrinsic TypedArray accessors (object-
// store BC1 parity); anything but exactly 32 real bytes, a
// Proxy, or a throwing getter is no key at all. Exported for
// the durable wiring in push-tokens.mjs (same copy rule).
export function copyPushVaultKey(k) {
  try {
    if (!(k instanceof Uint8Array)) return null;
    const typedArray = Object.getPrototypeOf(Uint8Array).prototype;
      // B53-C: intrinsic call -- the accessor's own .call
      // must not substitute the length/buffer read.
      const intrinsic = (name) =>
        Function.prototype.call.call(
          Object.getOwnPropertyDescriptor(typedArray, name).get, k);
    if (intrinsic("byteLength") !== 32) return null;
    const copy = Buffer.from(new Uint8Array(intrinsic("buffer"),
      intrinsic("byteOffset"), 32));
    return copy.length === 32 ? copy : null;
  } catch { return null; }
}

const aad = (accountId, deviceId, provider) =>
  Buffer.from(JSON.stringify(["adda-push-vault-v1", accountId, deviceId,
    provider]));

export function sealPushToken(key, accountId, deviceId, provider, token) {
  const keyCopy = copyPushVaultKey(key);
  check(keyCopy !== null, "unavailable");
  // B49-C: shapeless ids/token crashed raw in cipher/AAD
  // (toJSON throw, null token) or sealed unbounded plaintext.
  // Same shapes register() enforces, pinned at the boundary.
  check(idOk(accountId) && idOk(deviceId) &&
    PROVIDERS.includes(provider) && tokenOk(token));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyCopy, iv);
  cipher.setAAD(aad(accountId, deviceId, provider));
  const body = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return { v: 1, iv: iv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
    body: body.toString("base64url") };
}
export function openPushToken(key, accountId, deviceId, provider, sealed) {
  const keyCopy = copyPushVaultKey(key);
  check(keyCopy !== null, "unavailable");
  // B49-C: snapshot the sealed row once and bound every field
  // before decoding (12-byte IV / 16-byte tag / <=512-byte
  // token body, canonical base64url charset): flipping or
  // oversized fields previously reached the decipher raw or
  // authenticated different bytes than were checked.
  let snap = null;
  try {
    if (sealed && typeof sealed === "object" && !Array.isArray(sealed))
      snap = { v: sealed.v, iv: sealed.iv, tag: sealed.tag,
        body: sealed.body };
  } catch { snap = null; }
  const b64 = (v, min, max) => typeof v === "string" &&
    v.length >= min && v.length <= max &&
    /^[A-Za-z0-9_-]+$/.test(v);
  check(idOk(accountId) && idOk(deviceId) &&
    PROVIDERS.includes(provider) && snap &&
    (snap.v === undefined || snap.v === 1) &&
    b64(snap.iv, 16, 16) && b64(snap.tag, 22, 22) &&
    b64(snap.body, 22, 683), "unavailable");
  try {
    const decipher = createDecipheriv("aes-256-gcm", keyCopy,
      Buffer.from(snap.iv, "base64url"));
    decipher.setAAD(aad(accountId, deviceId, provider));
    decipher.setAuthTag(Buffer.from(snap.tag, "base64url"));
    return Buffer.concat([decipher.update(
      Buffer.from(snap.body, "base64url")), decipher.final()])
      .toString("utf8");
  } catch { check(false, "unavailable"); }
}

export function pushTokenVault(options = {}) {
  // B46-C: snapshot options once; a throwing getter is the
  // pinned unavailable, not a construction crash (B44-A parity).
  let enabled, mode, key, maxRows;
  try {
    if (!plain(options)) check(false, "unavailable");
    ({ enabled = false, mode, key, maxRows = 10000 } = options);
  }
  catch { check(false, "unavailable"); }
  check(enabled === true, "unavailable");
  check(mode === "lab" || mode === "staging", "unavailable");
  // Copy the key so caller mutation/zeroing of their buffer does not
  // silently change vault behaviour; never hand it back out.
  let currentKey = copyPushVaultKey(key);
  check(currentKey !== null, "unavailable");
  // B88-C: bounded table (sibling maxBlobs parity).
  check(Number.isSafeInteger(maxRows) && maxRows >= 1 &&
    maxRows <= 100000, "unavailable");
  const rows = new Map(); // `${deviceId}\n${provider}` -> row
  const byTokenHash = new Map(); // sha256(token) -> rowKey (move index)
  const tokenHash = (t) => createHash("sha256").update(t).digest("hex");
  const rowKey = (deviceId, provider) => deviceId + "\n" + provider;

  return {
    synthetic: true,
    register(args = {}) {
      let accountId, deviceId, provider, token;
      try {
        if (!plain(args)) check(false);
        ({ accountId, deviceId, provider, token } = args);
      } catch (e) { if (e?.code) throw e; check(false); }
      check(idOk(accountId) && idOk(deviceId) &&
        PROVIDERS.includes(provider) && tokenOk(token));
      // One token belongs to one device+provider: re-registering it
      // elsewhere moves it (push-tokens.mjs C-F9 semantics), decided
      // by opening existing seals only inside the vault.
      // B88-C: move is provider-agnostic (contract: one hash,
      // one device) via hash index -- no decrypting other rows.
      const hash = tokenHash(token);
      const selfKey = rowKey(deviceId, provider);
      const priorKey = byTokenHash.get(hash);
      const priorRow = priorKey ? rows.get(priorKey) : undefined;
      const moving = priorRow && priorKey !== selfKey &&
        openPushToken(currentKey, priorRow.accountId,
          priorRow.deviceId, priorRow.provider,
          priorRow.sealed) === token;
      if (!rows.has(selfKey) && !moving && rows.size >= maxRows)
        check(false, "rate_limited");
      if (moving) rows.delete(priorKey);
      const replaced = rows.get(selfKey);
      if (replaced?.hash && replaced.hash !== hash &&
          byTokenHash.get(replaced.hash) === selfKey)
        byTokenHash.delete(replaced.hash);
      rows.set(selfKey, { accountId, deviceId, provider, hash,
        sealed: sealPushToken(currentKey, accountId, deviceId, provider, token) });
      byTokenHash.set(hash, selfKey);
      return { provider, registered: true };
    },
    unregister(args = {}) {
      let deviceId, provider;
      try {
        if (!plain(args)) check(false);
        ({ deviceId, provider } = args);
      } catch (e) { if (e?.code) throw e; check(false); }
      check(idOk(deviceId) && PROVIDERS.includes(provider));
      const k = rowKey(deviceId, provider);
      const row = rows.get(k);
      if (row?.hash && byTokenHash.get(row.hash) === k)
        byTokenHash.delete(row.hash);
      return { provider,
        registered: false,
        removed: rows.delete(k) };
    },
    // Internal dispatch-only read. Returns the plaintext token to
    // the provider adapter and nothing else; there is no list/export.
    resolveForDispatch(args = {}) {
      let deviceId, provider;
      try {
        if (!plain(args)) check(false);
        ({ deviceId, provider } = args);
      } catch (e) { if (e?.code) throw e; check(false); }
      check(idOk(deviceId) && PROVIDERS.includes(provider));
      const row = rows.get(rowKey(deviceId, provider));
      check(row, "unavailable");
      return openPushToken(currentKey, row.accountId, row.deviceId, row.provider,
        row.sealed);
    },
    has: (args = {}) => {
      try {
        if (!plain(args)) return false;
        const { deviceId, provider } = args;
        return idOk(deviceId) && PROVIDERS.includes(provider) &&
          rows.has(rowKey(deviceId, provider));
      } catch { return false; }
    },
    size: () => rows.size,
    // Rotate to a new KMS-supplied key: every entry is opened with
    // the old key and re-sealed; a single failure aborts before the
    // key swap, leaving the vault on the old key untouched.
    rewrap(newKey) {
      const next = copyPushVaultKey(newKey);
      check(next !== null, "unavailable");
      const resealed = [];
      for (const row of rows.values()) {
        const token = openPushToken(currentKey, row.accountId, row.deviceId,
          row.provider, row.sealed);
        resealed.push([row, sealPushToken(next, row.accountId, row.deviceId,
          row.provider, token)]);
      }
      for (const [row, sealed] of resealed) row.sealed = sealed;
      currentKey = next;
      return { rewrapped: resealed.length };
    },
  };
}

// FCM HTTP v1 adapter. getAccessToken: async () => OAuth2 access
// token string from the integrator's service-account flow (owner
// credentials; never handled/stored here beyond the one request).
// fetchImpl injectable for tests; defaults to global fetch.
export function fcmDispatchAdapter(options = {}) {
  // B46-C: snapshot options + the vault resolver exactly once,
  // bound (sessions B44-C parity): vault.resolveForDispatch was
  // re-read per send, so swapping it after wiring retargeted
  // which token store dispatch reads, and a throwing getter
  // crashed construction instead of failing closed.
  let enabled, vault, projectId, getAccessToken, fetchImpl,
    resolveForDispatch;
  try {
    if (!plain(options)) check(false, "unavailable");
    ({ enabled = false, vault, projectId, getAccessToken,
      fetchImpl = globalThis.fetch } = options);
    // B60-C: an array vault carrying resolveForDispatch
    // wired dispatch (plain-args parity); shapeless vault
    // fails construction closed unavailable.
    resolveForDispatch = plain(vault)
      ? vault.resolveForDispatch : null;
    // B51-C: intrinsic bind (b37-integrator parity): the
    // resolver's own bind must not substitute another token
    // store than the one validated at wiring.
    if (typeof resolveForDispatch === "function")
      resolveForDispatch = Function.prototype.bind.call(
        resolveForDispatch, vault);
  } catch { check(false, "unavailable"); }
  check(enabled === true, "unavailable");
  check(typeof resolveForDispatch === "function", "unavailable");
  check(typeof projectId === "string" &&
    /^[a-z][a-z0-9-]{4,62}$/.test(projectId), "unavailable");
  check(typeof getAccessToken === "function", "unavailable");
  check(typeof fetchImpl === "function", "unavailable");
  const endpoint =
    `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;

  return {
    synthetic: false,
    provider: "fcm",
    async send(message = {}) {
      check(message && typeof message === "object" &&
        !Array.isArray(message));
      // B46-C: snapshot fields+keys once; a throwing getter is
      // invalid_request, never raw.
      let deviceId, provider, kind, dedupKey, keys;
      try {
        ({ deviceId, provider, kind, dedupKey } = message);
        keys = Object.keys(message).sort();
      } catch { check(false); }
      // Wake-up only: exactly the dispatcher boundary fields, no
      // content-bearing extras can ride along.
      check(JSON.stringify(keys) ===
        JSON.stringify(["dedupKey", "deviceId", "kind", "provider"]) &&
        idOk(deviceId) && provider === "fcm" && KINDS.includes(kind) &&
        wakeupDedupKeyOk(dedupKey));
      // B41-C: await -- the durable vault (push-tokens.mjs) reads
      // the sealed row from the DB; the in-memory vault is sync.
      // A refusal (missing/tampered/stale seal) propagates as
      // unavailable before any provider call is made.
      const token = await resolveForDispatch({ deviceId, provider });
      // B49-C: a shapeless vault result was sent to the
      // provider verbatim, and a whitespace/CRLF/oversized
      // access token reached the Authorization header. Both
      // are pinned unavailable before any provider call.
      check(tokenOk(token), "unavailable");
      let accessToken;
      try { accessToken = await getAccessToken(); }
      catch { check(false, "unavailable"); }
      check(typeof accessToken === "string" &&
        /^[!-~]{16,4096}$/.test(accessToken), "unavailable");
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { authorization: `Bearer ${accessToken}`,
            "content-type": "application/json" },
          body: JSON.stringify({ message: {
            token,
            data: { kind, dedupKey },
            // B87-B: collapse/TTL per PUSH_WAKEUP_POLICY -- an
            // offline device keeps only the latest sync wake-up
            // of a kind (calls collapse only with themselves),
            // and a stale wake-up expires instead of waking the
            // client for a sync it no longer needs.
            android: { priority: PUSH_WAKEUP_POLICY[kind].priority,
              ttl: `${PUSH_WAKEUP_POLICY[kind].ttlSeconds}s`,
              collapse_key: PUSH_WAKEUP_POLICY[kind].collapse ===
                  "dedupKey" ? dedupKey : kind },
            apns: { headers: { "apns-priority": "5",
              "apns-push-type": "background",
              // apns-collapse-id is capped at 64 bytes; a longer
              // call dedupKey simply does not collapse on APNs.
              ...((PUSH_WAKEUP_POLICY[kind].collapse === "dedupKey"
                    ? dedupKey : kind).length <= 64
                ? { "apns-collapse-id":
                    PUSH_WAKEUP_POLICY[kind].collapse === "dedupKey"
                      ? dedupKey : kind }
                : {}) },
              payload: { aps: { "content-available": 1 } } },
          } }),
        });
      } catch { check(false, "unavailable"); } // transient: dispatcher retries
      // B46-C: snapshot status/payload fields exactly once; the
      // validated message name is the returned one, and a
      // throwing response getter fails closed unavailable.
      let status, payload = null, retryAfterMs = null;
      try {
        // B60-C: an array response/payload carrying
        // status/name claimed provider acceptance, and an
        // array error/detail mapped to expired (prune).
        // Shapeless provider shapes are unavailable, never
        // delivered and never expired.
        if (!plain(response)) throw new Error("response");
        status = response.status;
        // B56-C: read json exactly once and call it
        // intrinsically -- a flipping getter / substituted
        // call must not parse a different body than the
        // status was read from.
        const json = response.json;
        payload = typeof json === "function"
          ? await Function.prototype.call.call(json, response)
          : null;
        // B87-B: snapshot Retry-After exactly once, intrinsically
        // (B56-C rule). Only delta-seconds counts; HTTP-dates and
        // junk are ignored, and the hint is capped at the
        // dispatcher's 1 h retry ceiling.
        const headers = response.headers;
        const get = headers && typeof headers === "object"
          ? headers.get : null;
        const rawHint = typeof get === "function"
          ? Function.prototype.call.call(get, headers, "retry-after")
          : null;
        if (typeof rawHint === "string" &&
            /^\d{1,6}$/.test(rawHint.trim()))
          retryAfterMs = Math.min(3600_000,
            Number(rawHint.trim()) * 1000);
      } catch { /* handled below */ }
      let name, errStatus, details, errMessage;
      try {
        if (!plain(payload)) payload = null;
        name = payload?.name;
        // B56-C: snapshot payload.error exactly once -- it
        // was re-read per field, so a flipping error getter
        // (benign status, UNREGISTERED details on a later
        // read) pruned a live token from an inconsistent
        // provider payload.
        const rawError = payload?.error;
        const error = plain(rawError) ? rawError : null;
        errStatus = error?.status;
        details = error?.details;
        errMessage = error?.message;
      } catch { check(false, "unavailable"); }
      if (status === 200 && typeof name === "string" &&
          name.length <= 256 &&
          /^[A-Za-z0-9/_-]+$/.test(name) &&
          name.startsWith(`projects/${projectId}/messages/`))
        return { ok: true, delivered: "provider_accepted",
          providerMessageId: name };
      // B39-A adversarial: details?.find?.() threw an uncaught
      // TypeError when details was a non-array with a non-
      // function find; malformed provider payloads must fail
      // closed unavailable like any other config error.
      // B87-B: details may carry several entries (FcmError plus
      // field violations); snapshot each errorCode exactly once
      // (B49-C) and keep the first KNOWN FCM code, so a benign
      // first entry cannot mask UNREGISTERED behind it and an
      // unknown code cannot invent a classification.
      const KNOWN = ["UNREGISTERED", "SENDER_ID_MISMATCH",
        "INVALID_ARGUMENT", "THIRD_PARTY_AUTH_ERROR",
        "QUOTA_EXCEEDED", "UNAVAILABLE", "INTERNAL"];
      let errCode;
      try {
        if (Array.isArray(details))
          for (let di = 0; di < Math.min(details.length, 16); di++) { const d = details[di];
            const candidate = plain(d) ? d.errorCode : null;
            if (typeof candidate === "string" &&
                KNOWN.includes(candidate)) {
              errCode = candidate; break;
            }
          }
      } catch { check(false, "unavailable"); }
      // B38-C adversarial: a bare 404/NOT_FOUND is also what a
      // wrong/unprovisioned project returns; mapping it to
      // expired would prune every live token on a config
      // error. Only an explicit dead-registration detail
      // (UNREGISTERED, or the invalid-token INVALID_ARGUMENT)
      // proves the registration itself is dead.
      if (errCode === "UNREGISTERED" ||
          (status === 400 && errCode === "INVALID_ARGUMENT" &&
            /registration|token/i.test(String(errMessage ?? ""))))
        return { expired: true };
      // B87-B permanent: identical bytes can never succeed --
      // payload INVALID_ARGUMENT (well-formed FcmError detail
      // required; malformed details stay transient-unavailable
      // per B39), sender mismatch, APNs sender-auth config,
      // IAM permission. Drop without pruning: the token is not
      // proven dead (see header). Status must corroborate the
      // detail (FCM pairs SENDER_ID_MISMATCH with 403 and
      // THIRD_PARTY_AUTH_ERROR with 401); an uncorroborated
      // detail on a malformed payload stays transient (B49-C
      // flip pin: 404 + SENDER_ID_MISMATCH is unavailable).
      if ((status === 403 && errCode === "SENDER_ID_MISMATCH") ||
          (status === 401 && errCode === "THIRD_PARTY_AUTH_ERROR") ||
          (status === 400 && errCode === "INVALID_ARGUMENT") ||
          (status === 403 && errStatus === "PERMISSION_DENIED" &&
            errCode === undefined))
        return { permanent: true };
      // Quota/unavailable/internal/auth-refresh (a fresh access
      // token is fetched per send) and unknown/malformed shapes
      // are transient: throw so the dispatcher retries/backoffs
      // and the failure is visible, never report fake delivery.
      // Provider error text (may echo the token) is not
      // propagated; a bounded Retry-After hint rides along.
      const failure = new NetworkFailure(
        status === 429 || status >= 500 ||
          errCode === "QUOTA_EXCEEDED"
          ? "rate_limited" : "unavailable");
      if (retryAfterMs !== null) failure.retryAfterMs = retryAfterMs;
      throw failure;
    },
  };
}

// Labelled synthetic double for lab tests only. Records wake-up
// fields, claims NO delivery (delivered:false on every result).
export function mockFcmAdapter(options = {}) {
  let expiredDevices, permanentDevices, maxLog;
  try {
    if (!plain(options)) check(false);
    ({ expiredDevices = [], permanentDevices = [],
      maxLog = 1000 } = options);
    expiredDevices = Array.isArray(expiredDevices) &&
        expiredDevices.length <= 10000
      ? expiredDevices.slice() : expiredDevices;
    permanentDevices = Array.isArray(permanentDevices) &&
        permanentDevices.length <= 10000
      ? permanentDevices.slice() : permanentDevices;
  } catch { check(false); }
  check(Array.isArray(expiredDevices) && expiredDevices.length <= 10000 &&
    expiredDevices.every(idOk));
  check(Array.isArray(permanentDevices) &&
    permanentDevices.length <= 10000 &&
    permanentDevices.every(idOk));
  // B56-C: cap the log bound itself (syntheticPushProvider
  // B50-C parity; maxLog 1e12 retained unbounded here).
  check(Number.isSafeInteger(maxLog) && maxLog >= 0 &&
    maxLog <= 10000);
  const expired = new Set(expiredDevices);
  const permanent = new Set(permanentDevices);
  const log = [];
  return {
    synthetic: true,
    mock: true,
    provider: "fcm",
    get log() { return log.map((e) => ({ ...e })); },
    async send(message = {}) {
      check(message && typeof message === "object" &&
        !Array.isArray(message));
      // B46-C: snapshot fields+keys once; a throwing getter is
      // invalid_request, never raw.
      let deviceId, provider, kind, dedupKey, keys;
      try {
        ({ deviceId, provider, kind, dedupKey } = message);
        keys = Object.keys(message).sort();
      } catch { check(false); }
      check(JSON.stringify(keys) ===
        JSON.stringify(["dedupKey", "deviceId", "kind", "provider"]) &&
        idOk(deviceId) && provider === "fcm" && KINDS.includes(kind) &&
        wakeupDedupKeyOk(dedupKey));
      log.push({ deviceId, provider, kind, dedupKey });
      if (log.length > maxLog) log.splice(0, log.length - maxLog);
      return expired.has(deviceId)
        ? { expired: true, synthetic: true, delivered: false }
        : permanent.has(deviceId)
          ? { permanent: true, synthetic: true, delivered: false }
          : { ok: true, synthetic: true, delivered: false };
    },
  };
}
