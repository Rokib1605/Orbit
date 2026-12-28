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
//   sender/content). Delivery is claimed ONLY on a provider 200
//   with a message name; UNREGISTERED/invalid-token responses map
//   to {expired:true} (dispatcher prunes via removeTarget); 429/5xx/
//   network errors throw transient. Without project id, access-token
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
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const PROVIDERS = ["fcm", "apns", "webpush"];
const KINDS = ["message", "call", "reminder", "meetup"];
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
    const intrinsic = (name) =>
      Object.getOwnPropertyDescriptor(typedArray, name).get.call(k);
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
  try {
    const decipher = createDecipheriv("aes-256-gcm", keyCopy,
      Buffer.from(sealed.iv, "base64url"));
    decipher.setAAD(aad(accountId, deviceId, provider));
    decipher.setAuthTag(Buffer.from(sealed.tag, "base64url"));
    return Buffer.concat([decipher.update(
      Buffer.from(sealed.body, "base64url")), decipher.final()])
      .toString("utf8");
  } catch { check(false, "unavailable"); }
}

export function pushTokenVault(options = {}) {
  // B46-C: snapshot options once; a throwing getter is the
  // pinned unavailable, not a construction crash (B44-A parity).
  let enabled, mode, key;
  try { ({ enabled = false, mode, key } = options ?? {}); }
  catch { check(false, "unavailable"); }
  check(enabled === true, "unavailable");
  check(mode === "lab" || mode === "staging", "unavailable");
  // Copy the key so caller mutation/zeroing of their buffer does not
  // silently change vault behaviour; never hand it back out.
  let currentKey = copyPushVaultKey(key);
  check(currentKey !== null, "unavailable");
  const rows = new Map(); // `${deviceId}\n${provider}` -> row
  const rowKey = (deviceId, provider) => deviceId + "\n" + provider;

  return {
    synthetic: true,
    register(args = {}) {
      let accountId, deviceId, provider, token;
      try { ({ accountId, deviceId, provider, token } = args ?? {}); }
      catch { check(false); }
      check(idOk(accountId) && idOk(deviceId) &&
        PROVIDERS.includes(provider) && tokenOk(token));
      // One token belongs to one device+provider: re-registering it
      // elsewhere moves it (push-tokens.mjs C-F9 semantics), decided
      // by opening existing seals only inside the vault.
      for (const [k, row] of rows) {
        if (k === rowKey(deviceId, provider)) continue;
        if (row.provider === provider &&
            openPushToken(currentKey, row.accountId, row.deviceId, row.provider,
              row.sealed) === token)
          rows.delete(k);
      }
      rows.set(rowKey(deviceId, provider), { accountId, deviceId, provider,
        sealed: sealPushToken(currentKey, accountId, deviceId, provider, token) });
      return { provider, registered: true };
    },
    unregister(args = {}) {
      let deviceId, provider;
      try { ({ deviceId, provider } = args ?? {}); }
      catch { check(false); }
      check(idOk(deviceId) && PROVIDERS.includes(provider));
      return { provider,
        registered: false,
        removed: rows.delete(rowKey(deviceId, provider)) };
    },
    // Internal dispatch-only read. Returns the plaintext token to
    // the provider adapter and nothing else; there is no list/export.
    resolveForDispatch(args = {}) {
      let deviceId, provider;
      try { ({ deviceId, provider } = args ?? {}); }
      catch { check(false); }
      check(idOk(deviceId) && PROVIDERS.includes(provider));
      const row = rows.get(rowKey(deviceId, provider));
      check(row, "unavailable");
      return openPushToken(currentKey, row.accountId, row.deviceId, row.provider,
        row.sealed);
    },
    has: (args = {}) => {
      try {
        const { deviceId, provider } = args ?? {};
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
    ({ enabled = false, vault, projectId, getAccessToken,
      fetchImpl = globalThis.fetch } = options ?? {});
    resolveForDispatch = vault?.resolveForDispatch;
    if (typeof resolveForDispatch === "function")
      resolveForDispatch = resolveForDispatch.bind(vault);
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
        typeof dedupKey === "string" && dedupKey.length >= 1 &&
        dedupKey.length <= 128);
      // B41-C: await -- the durable vault (push-tokens.mjs) reads
      // the sealed row from the DB; the in-memory vault is sync.
      // A refusal (missing/tampered/stale seal) propagates as
      // unavailable before any provider call is made.
      const token = await resolveForDispatch({ deviceId, provider });
      let accessToken;
      try { accessToken = await getAccessToken(); }
      catch { check(false, "unavailable"); }
      check(typeof accessToken === "string" && accessToken.length >= 16,
        "unavailable");
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { authorization: `Bearer ${accessToken}`,
            "content-type": "application/json" },
          body: JSON.stringify({ message: {
            token,
            data: { kind, dedupKey },
            android: { priority: kind === "call" ? "HIGH" : "NORMAL",
              ttl: "60s" },
            apns: { headers: { "apns-priority": "5",
              "apns-push-type": "background" },
              payload: { aps: { "content-available": 1 } } },
          } }),
        });
      } catch { check(false, "unavailable"); } // transient: dispatcher retries
      // B46-C: snapshot status/payload fields exactly once; the
      // validated message name is the returned one, and a
      // throwing response getter fails closed unavailable.
      let status, payload = null;
      try {
        status = response?.status;
        payload = await response.json();
      } catch { /* handled below */ }
      let name, errStatus, details, errMessage;
      try {
        name = payload?.name;
        errStatus = payload?.error?.status;
        details = payload?.error?.details;
        errMessage = payload?.error?.message;
      } catch { check(false, "unavailable"); }
      if (status === 200 && typeof name === "string" &&
          name.startsWith(`projects/${projectId}/messages/`))
        return { ok: true, delivered: "provider_accepted",
          providerMessageId: name };
      // B39-A adversarial: details?.find?.() threw an uncaught
      // TypeError when details was a non-array with a non-
      // function find; malformed provider payloads must fail
      // closed unavailable like any other config error.
      let errCode;
      try {
        errCode = Array.isArray(details)
          ? details.find(
              (d) => typeof d?.errorCode === "string")?.errorCode
          : undefined;
      } catch { check(false, "unavailable"); }
      // B38-C adversarial: a bare 404/NOT_FOUND is also what a
      // wrong/unprovisioned project returns; mapping it to
      // expired would prune every live token on a config
      // error. Only an explicit UNREGISTERED detail (or the
      // invalid-token INVALID_ARGUMENT below) proves the
      // registration itself is dead.
      if (errCode === "UNREGISTERED" ||
          (status === 400 && errCode === "INVALID_ARGUMENT" &&
            /registration|token/i.test(String(errMessage ?? ""))))
        return { expired: true };
      // 429/5xx/auth/config errors are transient-or-operator
      // failures: throw so the dispatcher retries/backoffs and the
      // failure is visible, never report fake delivery. Provider
      // error text (may echo the token) is not propagated.
      check(false, status === 429 || status >= 500
        ? "rate_limited" : "unavailable");
    },
  };
}

// Labelled synthetic double for lab tests only. Records wake-up
// fields, claims NO delivery (delivered:false on every result).
export function mockFcmAdapter(options = {}) {
  let expiredDevices, maxLog;
  try {
    ({ expiredDevices = [], maxLog = 1000 } = options ?? {});
    expiredDevices = Array.isArray(expiredDevices)
      ? [...expiredDevices] : expiredDevices;
  } catch { check(false); }
  check(Array.isArray(expiredDevices) && expiredDevices.length <= 10000 &&
    expiredDevices.every(idOk));
  check(Number.isSafeInteger(maxLog) && maxLog >= 0);
  const expired = new Set(expiredDevices);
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
        typeof dedupKey === "string" && dedupKey.length >= 1 &&
        dedupKey.length <= 128);
      log.push({ deviceId, provider, kind, dedupKey });
      if (log.length > maxLog) log.splice(0, log.length - maxLog);
      return expired.has(deviceId)
        ? { expired: true, synthetic: true, delivered: false }
        : { ok: true, synthetic: true, delivered: false };
    },
  };
}
