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
import { ATTACHMENT_MAX_BYTES, MEDIA_CHUNK_MAX_BYTES }
  from "./object-store.mjs";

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
  // B85-A optional transport methods, snapshotted/bound like
  // put/get. Absent = that transport fails closed unavailable
  // (never a silent whole-buffer fallback for streaming).
  const optionalStore = {};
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
    for (const name of ["remove", "putStream", "getStream",
        "beginUpload", "writeUploadChunk", "completeUpload",
        "abortUpload", "uploadStatus", "sweepOrphans"]) {
      const fn = objectStore?.[name];
      optionalStore[name] = typeof fn === "function"
        ? Function.prototype.bind.call(fn, objectStore) : null;
    }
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
  // B85-A in-flight stream registry: consume() deletes the
  // session before work starts, so revocation needs its own
  // handle on live streams. revokeDevice/revokeAccount/
  // revokeBlob flag matching ops; stream loops check the flag
  // (and the caller's AbortSignal) between chunks.
  const inflight = new Set();
  const pendingAborts = new Set();
  const trackAbort = (uploadId) => {
    if (!uploadId || !optionalStore.abortUpload) return;
    const job = Promise.resolve()
      .then(() => optionalStore.abortUpload({ uploadId }))
      .catch(() => {}).finally(() => pendingAborts.delete(job));
    pendingAborts.add(job);
  };
  const revokeMatching = (match) => {
    let revoked = 0;
    for (const [k, sess] of sessions)
      if (match(sess)) {
        sessions.delete(k); revoked++;
        trackAbort(sess.uploadId);
      }
    for (const op of inflight)
      if (match(op) && !op.revoked) { op.revoked = true; revoked++; }
    return revoked;
  };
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
    let removed = 0;
    for (const [k, s] of sessions)
      if (s.expiresAt <= now || s.expiresAt - now > MEDIA_SESSION_TTL_MS + 60_000) {
        sessions.delete(k); removed++;
        // B85-A: expired resumable session's staged bytes are
        // orphans; abort them (flushed by cleanupOrphans()).
        trackAbort(s.uploadId);
      }
    return removed;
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
      manifest.sizeBytes > 0 && manifest.sizeBytes <= ATTACHMENT_MAX_BYTES &&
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
  // B85-A peek (resumable chunks): validate without burning.
  // The token stays single-purpose: complete/abort burn it,
  // expiry/revocation/authorization-loss delete it, and every
  // chunk re-authorizes, so a leaked token alone still needs
  // the bound account+device principal on every call.
  function peek(kind, principal, token) {
    check(principalOk(principal) && typeof token === "string" &&
      /^[A-Za-z0-9_-]{43}$/.test(token));
    const key = hash(token);
    const sess = sessions.get(key);
    const now = nowMs();
    check(sess && sess.kind === kind && !sess.used &&
      sess.accountId === principal.accountId &&
      sess.deviceId === principal.deviceId &&
      sess.expiresAt > now &&
      sess.expiresAt - now <= MEDIA_SESSION_TTL_MS + 60_000,
      "unavailable");
    return [key, sess];
  }
  const REAUTH_EVERY_BYTES = 256 * 1024;
  const signalAborted = (signal) => {
    try { return signal?.aborted === true; } catch { return true; }
  };
  const checkSignal = (signal) => {
    check(signal === undefined || (signal &&
      typeof signal === "object" &&
      typeof signal.aborted === "boolean"));
    check(!signalAborted(signal), "unavailable");
  };
  const snapStored = (stored, sizeBytes) => {
    let snap = null;
    try {
      if (stored && typeof stored === "object" &&
          !Array.isArray(stored))
        snap = { sizeBytes: stored.sizeBytes,
          duplicate: stored.duplicate };
    } catch { snap = null; }
    check(snap && snap.sizeBytes === sizeBytes &&
      typeof snap.duplicate === "boolean", "unavailable");
    return snap;
  };
  // B85-A post-put re-authorization: authorization checked
  // before the put cannot see a manifest delete / roster move
  // that lands during it (the orphan-ciphertext residual in
  // attachments.remove). Re-check after; on loss, delete the
  // just-stored bytes and fail closed. A store without remove
  // cannot clean up -- the failure still surfaces unavailable
  // and provider lifecycle reaping remains the residual.
  async function postPutAuthorize(principal, sess) {
    try {
      await reauthorize("upload", principal, sess);
    } catch (e) {
      if (optionalStore.remove)
        await guarded(() => optionalStore.remove({
          accountId: sess.ownerAccountId, blobRef: sess.blobRef }))
          .catch(() => {});
      throw e;
    }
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
      const storedSnap = snapStored(stored, s.sizeBytes);
      // B85-A: revocation during the put must not leave
      // orphan ciphertext behind (see postPutAuthorize).
      await postPutAuthorize(principal, s);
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

    // B85-A streaming upload: single-use token burned before
    // work (replay denied), re-authorized at start, during
    // (every 256 KiB), and after the put; revocation/signal
    // checked between chunks. Store verifies digest+exact
    // size incrementally and stores nothing on failure.
    async uploadStream(principal, token, source, options = {}) {
      principal = snapshotPrincipal(principal);
      let signal;
      try {
        check(options && typeof options === "object" &&
          !Array.isArray(options));
        signal = options.signal;
      } catch (e) { if (e?.code) throw e; check(false); }
      checkSignal(signal);
      check(source && (typeof source[Symbol.asyncIterator] ===
        "function" || typeof source[Symbol.iterator] === "function"));
      check(optionalStore.putStream, "unavailable");
      const s = consume("upload", principal, token);
      await reauthorize("upload", principal, s);
      const op = { accountId: s.accountId, deviceId: s.deviceId,
        ownerAccountId: s.ownerAccountId, blobRef: s.blobRef,
        revoked: false };
      inflight.add(op);
      try {
        let seen = 0, sinceAuth = 0;
        const guardedSource = (async function* () {
          for await (const chunk of source) {
            check(!op.revoked && !signalAborted(signal),
              "unavailable");
            const len = chunk instanceof Uint8Array
              ? chunk.byteLength : 0;
            seen += len; sinceAuth += len;
            check(seen <= s.sizeBytes);
            if (sinceAuth >= REAUTH_EVERY_BYTES) {
              sinceAuth = 0;
              await reauthorize("upload", principal, s);
            }
            yield chunk;
          }
        })();
        const stored = await guarded(() => optionalStore.putStream({
          accountId: s.ownerAccountId, blobRef: s.blobRef,
          sha256: s.sha256, sizeBytes: s.sizeBytes,
          source: guardedSource, signal }));
        const storedSnap = snapStored(stored, s.sizeBytes);
        await postPutAuthorize(principal, s);
        return { blobRef: s.blobRef, sha256: s.sha256,
          sizeBytes: s.sizeBytes, kind: s.mediaKind,
          encryption: { ...s.encryption },
          duplicate: storedSnap.duplicate };
      } finally { inflight.delete(op); }
    },

    // B85-A streaming download: token burned + re-authorized
    // before any byte; chunks verified incrementally (length
    // + SHA-256 at end -- partial bytes must be discarded if
    // iteration throws); revocation/signal between chunks and
    // re-authorization every 256 KiB stop a stream whose
    // roster/device standing is lost mid-download.
    async downloadStream(principal, token, options = {}) {
      principal = snapshotPrincipal(principal);
      let signal;
      try {
        check(options && typeof options === "object" &&
          !Array.isArray(options));
        signal = options.signal;
      } catch (e) { if (e?.code) throw e; check(false); }
      checkSignal(signal);
      check(optionalStore.getStream, "unavailable");
      const s = consume("download", principal, token);
      await reauthorize("download", principal, s);
      const raw = await guarded(() => optionalStore.getStream({
        accountId: s.ownerAccountId, blobRef: s.blobRef,
        sha256: s.sha256, signal }));
      check(raw && typeof raw[Symbol.asyncIterator] === "function",
        "unavailable");
      const op = { accountId: s.accountId, deviceId: s.deviceId,
        ownerAccountId: s.ownerAccountId, blobRef: s.blobRef,
        revoked: false };
      inflight.add(op);
      const stream = (async function* () {
        const digest = createHash("sha256");
        let seen = 0, sinceAuth = 0;
        try {
          for await (const chunk of raw) {
            check(!op.revoked && !signalAborted(signal),
              "unavailable");
            check(chunk instanceof Uint8Array &&
              chunk.byteLength > 0 &&
              chunk.byteLength <= MEDIA_CHUNK_MAX_BYTES,
              "unavailable");
            const copy = Buffer.from(chunk);
            seen += copy.length; sinceAuth += copy.length;
            check(seen <= s.sizeBytes, "unavailable");
            digest.update(copy);
            if (sinceAuth >= REAUTH_EVERY_BYTES) {
              sinceAuth = 0;
              await reauthorize("download", principal, s);
            }
            yield copy;
          }
          check(seen === s.sizeBytes &&
            digest.digest("base64url") === s.sha256, "unavailable");
        } finally { inflight.delete(op); }
      })();
      return { blobRef: s.blobRef, sha256: s.sha256,
        sizeBytes: s.sizeBytes, kind: s.mediaKind,
        encryption: { ...s.encryption }, stream };
    },

    // B85-A resumable chunked upload over the same single-
    // purpose session: chunks append at exact offsets (lost-
    // ack retry idempotent at the store), every chunk
    // re-authorizes, complete/abort burn the token. The
    // session TTL (5 min) bounds the resume window; staged
    // bytes are private and orphan-cleaned on expiry/abort/
    // revocation/authorization loss.
    async uploadChunk(principal, token, offset, chunk) {
      principal = snapshotPrincipal(principal);
      check(optionalStore.beginUpload &&
        optionalStore.writeUploadChunk, "unavailable");
      const [key, s] = peek("upload", principal, token);
      try {
        await reauthorize("upload", principal, s);
      } catch (e) {
        sessions.delete(key); trackAbort(s.uploadId); throw e;
      }
      if (!s.uploadId) {
        const begun = await guarded(() => optionalStore.beginUpload({
          accountId: s.ownerAccountId, blobRef: s.blobRef,
          sha256: s.sha256, sizeBytes: s.sizeBytes }));
        let uploadId = null;
        try {
          if (begun && typeof begun === "object" &&
              !Array.isArray(begun)) uploadId = begun.uploadId;
        } catch { uploadId = null; }
        check(typeof uploadId === "string" &&
          /^[A-Za-z0-9_-]{43}$/.test(uploadId), "unavailable");
        s.uploadId = uploadId;
      }
      const written = await guarded(() =>
        optionalStore.writeUploadChunk(
          { uploadId: s.uploadId, offset, chunk }));
      let snap = null;
      try {
        if (written && typeof written === "object" &&
            !Array.isArray(written))
          snap = { receivedBytes: written.receivedBytes,
            duplicate: written.duplicate };
      } catch { snap = null; }
      check(snap && Number.isSafeInteger(snap.receivedBytes) &&
        snap.receivedBytes >= 0 &&
        snap.receivedBytes <= s.sizeBytes &&
        typeof snap.duplicate === "boolean", "unavailable");
      return { receivedBytes: snap.receivedBytes,
        sizeBytes: s.sizeBytes, duplicate: snap.duplicate,
        expiresAt: new Date(s.expiresAt) };
    },
    async uploadStatus(principal, token) {
      principal = snapshotPrincipal(principal);
      const [, s] = peek("upload", principal, token);
      if (!s.uploadId)
        return { receivedBytes: 0, sizeBytes: s.sizeBytes,
          expiresAt: new Date(s.expiresAt) };
      check(optionalStore.uploadStatus, "unavailable");
      const status = await guarded(() =>
        optionalStore.uploadStatus({ uploadId: s.uploadId }));
      let received = null;
      try {
        if (status && typeof status === "object" &&
            !Array.isArray(status)) received = status.receivedBytes;
      } catch { received = null; }
      check(Number.isSafeInteger(received) && received >= 0 &&
        received <= s.sizeBytes, "unavailable");
      return { receivedBytes: received, sizeBytes: s.sizeBytes,
        expiresAt: new Date(s.expiresAt) };
    },
    async completeUpload(principal, token) {
      principal = snapshotPrincipal(principal);
      check(optionalStore.completeUpload, "unavailable");
      const s = consume("upload", principal, token);
      try {
        await reauthorize("upload", principal, s);
      } catch (e) { trackAbort(s.uploadId); throw e; }
      check(s.uploadId, "unavailable");
      let stored;
      try {
        stored = await guarded(() =>
          optionalStore.completeUpload({ uploadId: s.uploadId }));
      } catch (e) { trackAbort(s.uploadId); throw e; }
      const storedSnap = snapStored(stored, s.sizeBytes);
      await postPutAuthorize(principal, s);
      return { blobRef: s.blobRef, sha256: s.sha256,
        sizeBytes: s.sizeBytes, kind: s.mediaKind,
        encryption: { ...s.encryption },
        duplicate: storedSnap.duplicate };
    },
    async abortUpload(principal, token) {
      principal = snapshotPrincipal(principal);
      const s = consume("upload", principal, token);
      if (s.uploadId && optionalStore.abortUpload)
        await guarded(() => optionalStore.abortUpload(
          { uploadId: s.uploadId })).catch(() => {});
      return { aborted: true };
    },

    // Revoke every live session/grant for an account+device (device
    // revocation / logout hook). Returns count revoked.
    revokeDevice(accountId, deviceId) {
      check(uuidOk(accountId) && uuidOk(deviceId));
      return { revoked: revokeMatching((s) =>
        s.accountId === accountId && s.deviceId === deviceId) };
    },
    // B85-A account-wide and per-blob revocation (manifest
    // delete / account disable hooks): live sessions denied,
    // in-flight streams flagged, staged bytes aborted.
    revokeAccount(accountId) {
      check(uuidOk(accountId));
      return { revoked: revokeMatching((s) =>
        s.accountId === accountId) };
    },
    revokeBlob(ownerAccountId, blobRef) {
      check(uuidOk(ownerAccountId) && blobRefOk(blobRef));
      return { revoked: revokeMatching((s) =>
        s.ownerAccountId === ownerAccountId &&
        s.blobRef === blobRef) };
    },
    // B85-A orphan cleanup: expire sessions (aborting their
    // staged bytes), flush pending staged aborts, and ask the
    // store to sweep its own expired staged uploads.
    async cleanupOrphans() {
      const sessionsRemoved = sweep(nowMs());
      await Promise.all([...pendingAborts]);
      let storeRemoved = 0, bytesFreed = 0;
      if (optionalStore.sweepOrphans) {
        const swept = await guarded(() =>
          optionalStore.sweepOrphans()).catch(() => null);
        try {
          if (swept && typeof swept === "object" &&
              !Array.isArray(swept)) {
            storeRemoved = swept.removed ?? 0;
            bytesFreed = swept.bytesFreed ?? 0;
          }
        } catch { storeRemoved = 0; bytesFreed = 0; }
      }
      return { sessionsRemoved, storeRemoved, bytesFreed };
    },
    liveSessions: () => { sweep(nowMs()); return sessions.size; },
  };
}
