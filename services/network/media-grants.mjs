// B37-C encrypted media object grant / upload session slice.
//
// Sits between attachments.mjs (manifest + one-time grant metadata)
// and object-store.mjs (digest-bound ciphertext bytes). This module
// adds the missing session layer:
// - an upload session is minted only for a manifest the caller has
//   already authorized (authorize callback re-checked at mint AND at
//   upload), is bound to account+device+blobRef+digest+size, expires
//   in <=5 minutes, and is single-use;
// - a download grant is likewise single-use, device-bound, and the
//   authorizer (room membership + roster revision, attachments.mjs
//   semantics) is re-run at redeem time, so a roster move/removal
//   between mint and redeem revokes it;
// - bytes are client-encrypted ciphertext. The encryption descriptor
//   is declared by the client ({clientEncrypted:true, keyId, nonce}
//   opaque references); the server holds no key and any key material
//   or plaintext marker in the request is refused. Digest and exact
//   declared size are verified by the object store on put and
//   re-verified on get (object-store.mjs contract);
// - session/grant tokens are random 256-bit, stored only as SHA-256
//   hashes, and compared by hash lookup (never echoed back after
//   mint, never logged).
//
// Fail-closed: construction requires enabled===true (integrator
// passes featureFlags().enabled("b37_media_grants")), an object
// store, and an authorize function. The in-memory session table is
// a lab/synthetic-staging slice: production mode is refused outright
// (durable sessions + real object-store provider are owner gates).
// B42-C wires this into sessions() behind the same flag with
// attachments.authorizeMedia (durable manifest) as the authorizer
// and byte-verified attachment_complete; the entrypoint injects
// no store yet, so flag-on there fails complete closed. Still no
// byte RPC op: session.media is internal until a provider +
// transport review land (owner gates).
import { createHash, randomBytes } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const uuidOk = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const blobRefOk = (v) => typeof v === "string" &&
  /^[A-Za-z0-9_-]{8,128}$/.test(v);
const digestOk = (v) => typeof v === "string" &&
  /^[A-Za-z0-9_-]{43}$/.test(v) &&
  Buffer.from(v, "base64url").length === 32 &&
  Buffer.from(v, "base64url").toString("base64url") === v;
const hash = (v) => createHash("sha256").update(v).digest("base64url");
export const MEDIA_SESSION_TTL_MS = 5 * 60_000;
const KINDS = ["image", "voice", "file", "video", "audio", "document"];

// encryption descriptor: client-declared, opaque. keyId references a
// key the client holds (e.g. MLS exporter-derived, never sent);
// nonce is the client AEAD nonce (public). No algorithm is invented
// or negotiated here; `scheme` is a client label the server records
// for the receiving client, bounded and never interpreted.
const encryptionOk = (e) => e && typeof e === "object" &&
  !Array.isArray(e) && e.clientEncrypted === true &&
  typeof e.scheme === "string" && /^[a-z0-9-]{3,32}$/.test(e.scheme) &&
  typeof e.keyId === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(e.keyId) &&
  typeof e.nonce === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(e.nonce) &&
  Object.keys(e).every((k) =>
    ["clientEncrypted", "scheme", "keyId", "nonce"].includes(k));

export function mediaGrants(options = {}) {
  // B44-A: destructuring/store-method reads were unguarded and
  // put/get were re-read on the injected object at every
  // upload/download, so swapping methods after construction
  // retargeted the facade (sessions() already snapshots; the
  // direct facade must too) and a throwing getter crashed
  // construction. Snapshot options + bound store methods
  // exactly once; unreadable wiring fails closed.
  let enabled, mode, objectStore, authorize, clock,
    maxSessionsPerAccount, storePut, storeGet;
  try {
    // B58-C: an array carrying the fields destructured like
    // a plain options object and minted the facade
    // (object-store B49-C parity); arrays are shapeless.
    if (!options || typeof options !== "object" ||
        Array.isArray(options)) check(false, "unavailable");
    ({ enabled = false, mode, objectStore, authorize,
      clock = Date.now, maxSessionsPerAccount = 20 } = options);
    // B59-C: an array objectStore carrying put/get wired
    // the facade (options B58-C parity); arrays are shapeless.
    // B61-A BA61-5: a function objectStore wired it too.
    if (!objectStore || typeof objectStore !== "object" ||
        Array.isArray(objectStore)) check(false, "unavailable");
    storePut = objectStore?.put;
    storeGet = objectStore?.get;
    // B51-C: intrinsic bind (b37-integrator parity).
    if (typeof storePut === "function")
      storePut = Function.prototype.bind.call(storePut, objectStore);
    if (typeof storeGet === "function")
      storeGet = Function.prototype.bind.call(storeGet, objectStore);
  } catch { check(false, "unavailable"); }
  check(enabled === true, "unavailable");
  check(mode === "lab" || mode === "staging", "unavailable");
  check(typeof storePut === "function" &&
    typeof storeGet === "function", "unavailable");
  check(typeof authorize === "function", "unavailable");
  check(typeof clock === "function");
  check(Number.isInteger(maxSessionsPerAccount) &&
    maxSessionsPerAccount >= 1 && maxSessionsPerAccount <= 100);
  const sessions = new Map(); // tokenHash -> session
  const nowMs = () => {
    // B49-C: a throwing clock threw raw out of mint/consume/
    // liveSessions, and a far-future finite clock minted an
    // Invalid Date expiry. Unreadable/stepped clock is the
    // pinned unavailable (TURN minting cap parity).
    let now;
    try { now = clock(); } catch { check(false, "unavailable"); }
    check(Number.isSafeInteger(now) && now >= 0 &&
      now <= Date.UTC(2100, 0, 1), "unavailable");
    return now;
  };
  // B49-C: a throwing authorizer/store propagated raw (the
  // error may embed manifest/provider detail). Pinned store
  // refusals (id_conflict digest, rate_limited cap) still
  // propagate; anything else is unavailable.
  const guarded = async (fn) => {
    try { return await fn(); } catch (e) {
      if (e instanceof NetworkFailure) throw e;
      check(false, "unavailable");
    }
  };
  const sweep = (now) => {
    for (const [k, s] of sessions)
      if (s.expiresAt <= now || s.expiresAt - now > MEDIA_SESSION_TTL_MS + 60_000)
        sessions.delete(k);
  };
  const principalOk = (p) => p && uuidOk(p.accountId) && uuidOk(p.deviceId);

  async function mint(kind, principal, manifest) {
    // B43-A: principalOk read account/device and the snapshot
    // below read them again, so a getter flipping account
    // between reads bound the session to a principal the
    // shape check never saw (upload owner check then failed
    // or, flipped the other way, authorized the wrong
    // account). Snapshot first, validate only the snapshot;
    // a throwing getter/Proxy is invalid_request.
    try {
      // B58-C: array principal/manifest carrying the fields
      // snapshotted like plain objects and minted a session.
      // B60-C: function-shaped principal/manifest spread-
      // laundered like arrays did (B58-C); plain objects only.
      principal = principal && typeof principal === "object" &&
        !Array.isArray(principal) &&
        { accountId: principal.accountId,
          deviceId: principal.deviceId };
      const manifestSnap = manifest &&
        typeof manifest === "object" &&
        !Array.isArray(manifest) && { ...manifest };
      // B59-C: the nested descriptor was spread-snapshotted
      // without the array refusal, so an array carrying
      // the fields laundered into a plain object and
      // minted a session (encryptionOk array check missed).
      // B60-C: manifest.encryption was then re-read three
      // more times, so a flipping getter returned an array
      // to the spread and a plain descriptor to the checks.
      // Snapshot the descriptor from the spread value --
      // exactly one read of the caller's getter.
      const encryption = manifestSnap &&
        manifestSnap.encryption;
      manifest = manifestSnap && { ...manifestSnap,
        encryption: encryption &&
          typeof encryption === "object" &&
          !Array.isArray(encryption)
          ? { ...encryption } : encryption };
    } catch { check(false); }
    check(principalOk(principal));
    // B38-C adversarial: fields were read again after the
    // authorize await, so caller mutation of the manifest /
    // principal objects during that await retargeted the
    // session to a blob/owner/account the authorizer never
    // saw. Snapshot every bound field before any await and
    // authorize + bind only the snapshot.
    check(manifest && uuidOk(manifest.roomId) &&
      uuidOk(manifest.ownerAccountId) && blobRefOk(manifest.blobRef) &&
      digestOk(manifest.sha256) &&
      Number.isSafeInteger(manifest.sizeBytes) &&
      manifest.sizeBytes > 0 && manifest.sizeBytes <= 25 * 1024 * 1024 &&
      KINDS.includes(manifest.kind) && encryptionOk(manifest.encryption));
    // Uploads only by the manifest owner; downloads by anyone the
    // authorizer admits (membership/roster), checked again at redeem.
    if (kind === "upload")
      check(principal.accountId === manifest.ownerAccountId, "unavailable");
    // B39-A adversarial: hand authorize a copy -- the snapshot
    // object itself was passed, so an authorizer mutating it
    // retargeted the session binding below.
    // B42-C: the authorizer also sees the digest/size/kind the
    // session will bind, so a durable-manifest authorizer
    // (attachments.authorizeMedia) can refuse a session whose
    // bytes would not match the pre-committed manifest (blob
    // squatting under the owner's ref). The encryption
    // descriptor is deliberately NOT passed: no durable record
    // verifies it, and passing it would imply otherwise.
    const allowed = await guarded(() => authorize({ kind,
      principal: { ...principal },
      roomId: manifest.roomId, blobRef: manifest.blobRef,
      ownerAccountId: manifest.ownerAccountId,
      sha256: manifest.sha256, sizeBytes: manifest.sizeBytes,
      mediaKind: manifest.kind }));
    check(allowed === true, "unavailable");
    const now = nowMs();
    sweep(now);
    const live = [...sessions.values()]
      .filter((s) => s.accountId === principal.accountId).length;
    check(live < maxSessionsPerAccount, "rate_limited");
    const token = randomBytes(32).toString("base64url");
    const session = {
      kind, accountId: principal.accountId, deviceId: principal.deviceId,
      roomId: manifest.roomId, ownerAccountId: manifest.ownerAccountId,
      blobRef: manifest.blobRef, sha256: manifest.sha256,
      sizeBytes: manifest.sizeBytes, mediaKind: manifest.kind,
      encryption: { ...manifest.encryption },
      expiresAt: now + MEDIA_SESSION_TTL_MS, used: false,
    };
    sessions.set(hash(token), session);
    return { token, expiresAt: new Date(session.expiresAt),
      blobRef: session.blobRef, sizeBytes: session.sizeBytes };
  }

  // Burn-before-work: the session is consumed synchronously on
  // presentation (before any await), so concurrent replays of one
  // token cannot both reach the object store.
  function consume(kind, principal, token) {
    check(principalOk(principal) && typeof token === "string" &&
      /^[A-Za-z0-9_-]{43}$/.test(token));
    const key = hash(token);
    const s = sessions.get(key);
    const now = nowMs();
    check(s && s.kind === kind && !s.used &&
      s.accountId === principal.accountId &&
      s.deviceId === principal.deviceId &&
      s.expiresAt > now &&
      s.expiresAt - now <= MEDIA_SESSION_TTL_MS + 60_000, "unavailable");
    s.used = true;
    sessions.delete(key);
    return s;
  }

  async function reauthorize(kind, principal, s) {
    const allowed = await guarded(() => authorize({ kind,
      principal: { ...principal },
      roomId: s.roomId, blobRef: s.blobRef,
      ownerAccountId: s.ownerAccountId,
      sha256: s.sha256, sizeBytes: s.sizeBytes,
      mediaKind: s.mediaKind }));
    check(allowed === true, "unavailable");
  }
  // B39-A adversarial: redeem passed the caller's live
  // principal object through consume into reauthorize, so
  // caller mutation after presenting the token changed who
  // the re-authorization was evaluated for (the authorizer
  // may read fields after its own await). Snapshot first.
  const snapshotPrincipal = (principal) => {
    // B49-C: throwing principal getters on upload/download
    // crashed raw (mint already pinned them).
    try {
      return principal && typeof principal === "object" &&
        !Array.isArray(principal) &&
        { accountId: principal.accountId,
          deviceId: principal.deviceId };
    } catch { check(false); }
  };

  return {
    synthetic: mode !== "production",
    createUploadSession: (principal, manifest) =>
      mint("upload", principal, manifest),
    createDownloadGrant: (principal, manifest) =>
      mint("download", principal, manifest),

    async upload(principal, token, bytes) {
      principal = snapshotPrincipal(principal);
      const s = consume("upload", principal, token);
      await reauthorize("upload", principal, s);
      // Object store verifies digest + exact declared size and
      // refuses conflicting overwrite; identical re-put is the
      // manifest owner's idempotent retry.
      const stored = await guarded(() => storePut({
        accountId: s.ownerAccountId, blobRef: s.blobRef,
        sha256: s.sha256, sizeBytes: s.sizeBytes, bytes }));
      // B43-A: a shapeless/lying store result (null, a string,
      // sizeBytes 999, duplicate "yes") crashed with TypeError
      // or served the lie to the caller. The bound manifest
      // is the truth; anything else fails closed.
      let storedSnap = null;
      try {
        if (stored && typeof stored === "object" &&
            !Array.isArray(stored))
          storedSnap = { sizeBytes: stored.sizeBytes,
            duplicate: stored.duplicate };
      } catch { storedSnap = null; }
      check(storedSnap && storedSnap.sizeBytes === s.sizeBytes &&
        typeof storedSnap.duplicate === "boolean", "unavailable");
      return { blobRef: s.blobRef, sha256: s.sha256,
        sizeBytes: s.sizeBytes, kind: s.mediaKind,
        encryption: { ...s.encryption },
        duplicate: storedSnap.duplicate };
    },

    async download(principal, token) {
      principal = snapshotPrincipal(principal);
      const s = consume("download", principal, token);
      await reauthorize("download", principal, s);
      const raw = await guarded(() => storeGet({
        accountId: s.ownerAccountId, blobRef: s.blobRef,
        sha256: s.sha256 }));
      // B43-A: length alone trusted the store -- a string of
      // the right length or wrong bytes of the right length
      // were served as this manifest's ciphertext. Re-verify
      // intrinsic length + SHA-256 here (attachments
      // verifyStoredBytes parity) and return a copy.
      check(raw instanceof Uint8Array, "unavailable");
      const typedArray = Object.getPrototypeOf(Uint8Array).prototype;
      // B53-C: intrinsic call -- the accessor's own .call
      // must not substitute the length/buffer read.
      const intrinsic = (name) =>
        Function.prototype.call.call(
          Object.getOwnPropertyDescriptor(typedArray, name).get, raw);
      let bytes;
      try {
        const byteLength = intrinsic("byteLength");
        check(byteLength === s.sizeBytes, "unavailable");
        bytes = Buffer.from(new Uint8Array(intrinsic("buffer"),
          intrinsic("byteOffset"), byteLength));
      } catch (e) {
        if (e?.code) throw e;
        check(false, "unavailable");
      }
      check(bytes.length === s.sizeBytes &&
        hash(bytes) === s.sha256, "unavailable");
      return { blobRef: s.blobRef, sha256: s.sha256,
        sizeBytes: s.sizeBytes, kind: s.mediaKind,
        encryption: { ...s.encryption }, bytes };
    },

    // Revoke every live session/grant for an account+device (device
    // revocation / logout hook). Returns count revoked.
    revokeDevice(accountId, deviceId) {
      check(uuidOk(accountId) && uuidOk(deviceId));
      let revoked = 0;
      for (const [k, s] of sessions)
        if (s.accountId === accountId && s.deviceId === deviceId) {
          sessions.delete(k); revoked++;
        }
      return { revoked };
    },
    liveSessions: () => { sweep(nowMs()); return sessions.size; },
  };
}
