// A07 attachment manifest prototype (isolated, metadata only).
// Quota per account, expiry, room-membership authorization, opaque
// blob refs. No content transfer or encryption in this module.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";
import { ATTACHMENT_MAX_BYTES, MEDIA_CHUNK_MAX_BYTES }
  from "./object-store.mjs";
export { ATTACHMENT_MAX_BYTES };

const uuid = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
// B1-B adversarial: a 43-char base64url string is not necessarily a
// SHA-256 digest encoding -- the last char carries only 2 bits, so
// e.g. "C"*43 can never be digest output. Accepting it created a
// manifest no uploaded bytes could ever match (voice note stuck:
// reserve+complete "ready", byte upload always id_conflict).
// Require the canonical encoding a real digest produces.
const digestOk = (v) => typeof v === "string" &&
  /^[A-Za-z0-9_-]{43}$/.test(v) &&
  Buffer.from(v, "base64url").length === 32 &&
  Buffer.from(v, "base64url").toString("base64url") === v;
export const ATTACHMENT_QUOTA_BYTES = 200 * 1024 * 1024;
const view = (row) => ({
  id: row.id, room: row.room_id, sizeBytes: Number(row.size_bytes),
  kind: row.kind, status: row.status, expiresAt: row.expires_at,
});

// REV-09C redeem response-lost mitigation (opt-in, default OFF).
// Burn-last (REV-07) still has one inherent hole: the burn commits
// but the HTTP response is lost, so the client never learns the
// blobRef and the one-time grant is spent. (A fresh grant() call
// already recovers while membership/roster are unchanged and the
// 20-live-grant cap is not exhausted; replay is idempotency for
// the retry itself, not the only recovery.) With
// redeemReplayMs > 0, re-presenting the SAME grant by the SAME
// account+device within a short window returns the same result
// instead of `unavailable`. Bounds, all re-checked on replay:
//  - window is anchored at redeemed_at and never slides (replay
//    writes nothing, redeemed_at is unchanged), capped at 60 s
//    here regardless of caller, and truncated by the grant's own
//    expires_at (replay never extends the grant's issued life);
//  - resolve() must still pass (live session, device not revoked)
//    and the grant row must match account+device exactly, so a
//    leaked grant token alone, or another device/account, gets
//    the same indistinguishable `unavailable` as before;
//  - attachment must still be ready/unexpired (FOR SHARE) and
//    room membership + roster_revision are re-checked, so a
//    roster move, removal, block-close or delete inside the
//    window revokes replay immediately;
//  - the result is byte-identical information to the first
//    redeem (same blobRef/sha256) plus `replayed: true`; first
//    redeem gains `replayed: false` only when the option is on,
//    so the default-off shape and strict one-time semantics are
//    unchanged. RPC rate limit (30/min/identity) bounds repeats.
// Theft analysis: replay helps only a holder of BOTH the grant
// token AND a live session for the bound account+device, inside
// <=60 s of the legitimate burn. That holder could already have
// redeemed first or requested a fresh grant while a member, so
// the marginal exposure is the narrow post-burn window where the
// session is stolen after redeem but before expiry, plus grant
// token disclosure (e.g. logs) combined with session theft.
// CAVEAT for the future byte endpoint: this is safe only while
// blobRef is an opaque reference, not a capability. If fetching
// bytes ever trusts blobRef (or a signed URL minted from it)
// alone, replay would mint a second fetch; the byte endpoint
// must re-authorize per fetch or bind its own single-use token,
// and this window must be re-reviewed before enabling there.
// No env/flag path enables this; sessions() passes it through
// only when a caller opts in explicitly (server.mjs does not).
export const MAX_REDEEM_REPLAY_MS = 60_000;
export function attachments(database, resolve, clock = Date.now,
  options = {}) {
  // B53-C: options were destructured in the signature, so a
  // throwing media/replay getter crashed construction raw
  // (verified), a non-object options bag silently meant
  // media-off metadata-only, and database.transaction was
  // re-read per op so swapping it after wiring retargeted
  // reserve/complete/list/remove/grant/redeem/authorize
  // (verified; sessions passes a frozen facade, the direct
  // facade must pin too -- media-grants parity). Snapshot
  // each option exactly once and pin transaction (intrinsic
  // bind) + resolve; unreadable wiring fails closed:
  // media enabled-but-no-store (complete unavailable, never
  // metadata-only), strict 0 replay, ops unavailable.
  let redeemReplayMs = 0, mediaEnabled = false,
    mediaObjectStore = null, optionsUnreadable = false;
  try {
    if (!options || typeof options !== "object" ||
        Array.isArray(options)) throw new Error("options");
    const replay = options.redeemReplayMs;
    redeemReplayMs = replay === undefined ? 0 : replay;
    const enabled = options.mediaEnabled;
    mediaEnabled = enabled === undefined ? false : enabled;
    const store = options.mediaObjectStore;
    mediaObjectStore = store === undefined ? null : store;
  } catch { optionsUnreadable = true; }
  if (optionsUnreadable) {
    // Any unreadable options field = media fail-closed
    // (enabled-but-no-store) + strict replay, never raw.
    redeemReplayMs = 0; mediaEnabled = true; mediaObjectStore = null;
  }
  const mediaOn = mediaEnabled === true;
  let pinnedTx = null;
  try {
    // B61-C: array/function database carrying transaction
    // pinned it (B60-C residual); shapeless pins null.
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  const resolveFn = typeof resolve === "function" ? resolve : null;
  const transact = (fn) => {
    check(pinnedTx !== null && resolveFn !== null, "unavailable");
    return pinnedTx(fn);
  };
  // B58-C: the resolved principal was re-read per use, so a
  // flipping accountId/deviceId getter checked membership /
  // deleted a manifest as one account and keyed the byte-
  // store deletion (or grant mint/burn) to another (verified
  // remove() deleting B's bytes for A's manifest); shapeless
  // principals crashed raw. Snapshot once, uuid-checked
  // (teleport/mls parity), pinned sign_in.
  const resolvePrincipal = async (db, access) => {
    const raw = await resolveFn(db, access);
    let accountId, deviceId;
    // B61-C: array/function principal bound membership/deletion.
    try {
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        accountId = raw.accountId; deviceId = raw.deviceId;
      }
    }
    catch { accountId = deviceId = null; }
    check(uuid(accountId) && uuid(deviceId), "sign_in");
    return { accountId, deviceId };
  };
  // Snapshot store methods once (bound): swapping methods on the
  // injected object after wiring must not retarget verification
  // or deletion. A store without get+remove is no store: byte
  // verification without byte deletion would strand ciphertext.
  // B43-A: a throwing store getter crashed construction;
  // an unreadable store is no store (complete fails closed).
  let storeGet = null, storeRemove = null, storeGetStream = null;
  try {
    // B61-C: array media store carrying get/remove wired
    // byte verification/deletion (function was already out).
    storeGet = mediaOn && mediaObjectStore &&
      typeof mediaObjectStore === "object" &&
      !Array.isArray(mediaObjectStore)
      ? mediaObjectStore.get : null;
    storeRemove = mediaOn && mediaObjectStore &&
      typeof mediaObjectStore === "object" &&
      !Array.isArray(mediaObjectStore)
      ? mediaObjectStore.remove : null;
    // B85-A: optional streaming read for byte verification;
    // absent falls back to the whole-buffer get below.
    storeGetStream = mediaOn && mediaObjectStore &&
      typeof mediaObjectStore === "object" &&
      !Array.isArray(mediaObjectStore)
      ? mediaObjectStore.getStream : null;
  } catch { storeGet = storeRemove = storeGetStream = null; }
  // B51-C: bind was outside the guard -- a throwing/evil bind
  // crashed construction or substituted unverified get/remove.
  // Intrinsic bind, validated results; unreadable is no store
  // (complete fails closed when mediaOn, as above).
  let mediaStore = null;
  try {
    if (typeof storeGet === "function" &&
        typeof storeRemove === "function") {
      const bound = Object.freeze({
        get: Function.prototype.bind.call(storeGet, mediaObjectStore),
        remove: Function.prototype.bind.call(
          storeRemove, mediaObjectStore),
        getStream: typeof storeGetStream === "function"
          ? Function.prototype.bind.call(
              storeGetStream, mediaObjectStore) : null });
      if (typeof bound.get === "function" &&
          typeof bound.remove === "function")
        mediaStore = bound;
    }
  } catch { mediaStore = null; }
  if (!Number.isInteger(redeemReplayMs) || redeemReplayMs < 0 ||
      redeemReplayMs > MAX_REDEEM_REPLAY_MS)
    throw new Error("redeemReplayMs must be an integer 0.." +
      MAX_REDEEM_REPLAY_MS + " (0 = strict one-time, default)");
  // B1-B: a non-function clock crashed opaquely; a NaN/Infinity
  // clock made every expiry comparison false (reserve inserted an
  // Invalid Date expiry / grant minted already-dead). Fail closed.
  if (typeof clock !== "function")
    throw new Error("attachments clock must be a function");
  const nowMs = () => {
    // B53-C: a throwing clock threw raw out of every op
    // (media-grants parity: pinned unavailable).
    let now;
    try { now = clock(); } catch { check(false, "unavailable"); }
    check(Number.isFinite(now), "unavailable");
    return now;
  };
  // B9-B AE1: manifest (30 d) and grant (5 min) expiries were
  // minted from the JS clock and only ever tested `expires_at >
  // now`, so both minted while the clock was stepped forward
  // stayed live for years after correction (verified: manifest
  // listed and its 5-minute grant redeemed at +10 y), and the
  // future rows burned quota/pending/ready/grant cap slots the
  // whole time. A remaining life longer than the whole possible
  // lifetime (+60 s skew) is a broken clock, not retention:
  // such rows are expired for every read/count/redeem below
  // (remove() still deletes them; a fresh reserve needs a new
  // blobRef or that remove first).
  const MANIFEST_MS = 30 * 24 * 3600_000, GRANT_MS = 5 * 60000;
  const manifestMax = (now) => new Date(now + MANIFEST_MS + 60_000);
  const grantMax = (now) => new Date(now + GRANT_MS + 60_000);
  async function member(db, principal, room) {
    check(uuid(room));
    const row = await one(db,
      "SELECT revision FROM orbit_rooms WHERE id=$1 AND NOT closed FOR SHARE", [room]);
    check(row && await one(db,
      "SELECT 1 FROM orbit_members WHERE room_id=$1 AND account_id=$2 AND active",
      [room, principal.accountId]), "unavailable");
    return row.revision;
  }

  // B43-A adversarial: ops validated data.* then re-read the
  // same fields inside/after awaits, so a getter flipping id
  // between complete's inspect and commit transactions marked
  // a manifest ready whose bytes were never verified (and
  // remove deleted the flipped-to manifest). Snapshot the
  // named fields exactly once; a throwing getter/Proxy is
  // the pinned invalid_request.
  const snapData = (data, keys, exact = false) => {
    try {
      check(data && typeof data === "object" && !Array.isArray(data));
      if (exact)
        check(Object.keys(data).every((k) => keys.includes(k)));
      return Object.fromEntries(keys.map((k) => [k, data[k]]));
    } catch (e) { if (e?.code) throw e; check(false); }
  };

  async function reserve(access, data) {
    data = snapData(data,
      ["room", "blobRef", "sizeBytes", "kind", "sha256"]);
    check(uuid(data.room) &&
      typeof data.blobRef === "string" &&
      /^[A-Za-z0-9_-]{8,128}$/.test(data.blobRef) &&
      Number.isSafeInteger(data.sizeBytes) &&
      data.sizeBytes > 0 && data.sizeBytes <= ATTACHMENT_MAX_BYTES &&
      ["image", "voice", "file", "video", "audio", "document"].includes(data.kind) &&
      // C3 (REV-03 review): digest is required and immutable at
      // reserve, so complete() verifies against a pre-committed
      // digest instead of accepting any self-asserted value.
      digestOk(data.sha256));
    return transact(async (db) => {
      const principal = await resolvePrincipal(db, access);
      // Serialize reservations even across distinct rooms on this account.
      await db.query("SELECT id FROM orbit_accounts WHERE id=$1 FOR NO KEY UPDATE",
        [principal.accountId]);
      const now = new Date(nowMs());
      // B16-B AL4: reserve was not desired-state -- an exact
      // lost-response retry after a roster move or the 30-day
      // manifest life failed unavailable (membership, revision
      // and expiry checks all ran before/regardless of the
      // stored row), although the manifest was already stored
      // pending/ready, pushing clients to mint a new blobRef
      // and duplicate the manifest against quota. The row is
      // owner-scoped by (account, blobRef) and every field
      // must match exactly, so replaying its stored view (past
      // expiresAt visible, nothing resurrected) leaks nothing
      // new -- the AK4 complete mirror one step earlier. A
      // deleted manifest stays unavailable, different fields
      // stay id_conflict, and a genuinely new reserve keeps
      // the membership check below.
      const existing = await one(db,
        "SELECT * FROM orbit_attachments WHERE account_id=$1 AND blob_ref=$2",
        [principal.accountId, data.blobRef]);
      if (existing) {
        check(existing.room_id === data.room &&
          Number(existing.size_bytes) === data.sizeBytes &&
          existing.kind === data.kind &&
          existing.sha256 === data.sha256, "id_conflict");
        check(["pending", "ready"].includes(existing.status),
          "unavailable");
        return { ...view(existing), duplicate: true };
      }
      const revision = await member(db, principal, data.room);
      // B12-B AH1: a manifest whose roster_revision no longer
      // matches its room (or whose room closed / owner was
      // removed) can never complete, list or grant -- every
      // such path re-checks revision+membership -- yet it
      // burned byte quota and pending/ready cap slots for its
      // whole 30-day life (verified: 8 doomed 25 MiB manifests
      // made every fresh reserve unavailable). Revision only
      // moves forward and closed rooms never reopen, so such
      // rows are deterministically doomed, not retention:
      // count only viable manifests toward quota/caps. The
      // rows themselves stay owner-removable and expire on
      // the existing schedule.
      const viable = `FROM orbit_attachments a
         JOIN orbit_rooms r ON r.id=a.room_id AND NOT r.closed
           AND r.revision=a.roster_revision
         WHERE a.account_id=$1 AND a.expires_at>$2
           AND a.expires_at<=$3
           AND EXISTS (SELECT 1 FROM orbit_members m
             WHERE m.room_id=a.room_id AND m.account_id=a.account_id
               AND m.active)`;
      const usage = await one(db,
        `SELECT COALESCE(SUM(a.size_bytes),0)::bigint AS total
         ${viable} AND a.status IN ('pending','ready')`,
        [principal.accountId, now, manifestMax(+now)]);
      check(Number(usage.total) + data.sizeBytes <= ATTACHMENT_QUOTA_BYTES,
        "unavailable");
      const pending = await one(db,
        `SELECT count(*)::int AS n ${viable} AND a.status='pending'`,
        [principal.accountId, now, manifestMax(+now)]);
      check(pending.n < 50, "rate_limited");
      // C-F10: ready-count cap per account so completing many tiny
      // attachments cannot flood storage/listings unboundedly
      // (byte quota alone is declared-size based until the byte
      // endpoint verifies actual bytes).
      const ready = await one(db,
        `SELECT count(*)::int AS n ${viable} AND a.status='ready'`,
        [principal.accountId, now, manifestMax(+now)]);
      check(ready.n < 500, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_attachments(id,account_id,room_id,blob_ref,
           size_bytes,kind,expires_at,roster_revision,sha256)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [randomUUID(), principal.accountId, data.room, data.blobRef,
         data.sizeBytes, data.kind,
         new Date(+now + 30 * 24 * 3600_000), revision, data.sha256]);
      return { ...view(row), duplicate: false };
    });
  }

  // B42-C: re-hash whatever the store returns; never trust a
  // provider's word that the bytes match. A throw, a non-bytes
  // result, a length mismatch or a digest mismatch is the same
  // fail-closed `unavailable`, and the bytes are neither retained
  // nor logged. The copy goes through the intrinsic TypedArray
  // accessors (object-store.mjs BC1): a Uint8Array subclass with a
  // lying length getter must not pass a short buffer as full-size.
  async function verifyStoredBytes(snapshot) {
    // B85-A: prefer streaming verification -- incremental
    // digest, exact-size cap enforced as chunks arrive, no
    // whole-blob copy retained. A lying/throwing stream is
    // the same fail-closed unavailable as a lying get().
    if (mediaStore.getStream) {
      let stream;
      try {
        stream = await mediaStore.getStream({
          accountId: snapshot.accountId, blobRef: snapshot.blobRef,
          sha256: snapshot.sha256 });
      } catch { check(false, "unavailable"); }
      check(stream && typeof stream[Symbol.asyncIterator] ===
        "function", "unavailable");
      const digest = createHash("sha256");
      let seen = 0;
      try {
        for await (const chunk of stream) {
          check(chunk instanceof Uint8Array, "unavailable");
          const typedArray =
            Object.getPrototypeOf(Uint8Array).prototype;
          const intrinsic = (name) =>
            Function.prototype.call.call(
              Object.getOwnPropertyDescriptor(typedArray, name).get,
              chunk);
          const byteLength = intrinsic("byteLength");
          check(byteLength > 0 &&
            byteLength <= MEDIA_CHUNK_MAX_BYTES, "unavailable");
          seen += byteLength;
          check(seen <= snapshot.sizeBytes, "unavailable");
          digest.update(Buffer.from(new Uint8Array(
            intrinsic("buffer"), intrinsic("byteOffset"),
            byteLength)));
        }
      } catch (e) {
        if (e?.code) throw e;
        check(false, "unavailable");
      }
      check(seen === snapshot.sizeBytes &&
        digest.digest("base64url") === snapshot.sha256,
        "unavailable");
      return;
    }
    let bytes;
    try {
      bytes = await mediaStore.get({ accountId: snapshot.accountId,
        blobRef: snapshot.blobRef, sha256: snapshot.sha256 });
    } catch { check(false, "unavailable"); }
    check(bytes instanceof Uint8Array, "unavailable");
    const typedArray = Object.getPrototypeOf(Uint8Array).prototype;
      // B53-C: intrinsic call -- the accessor's own .call
      // must not substitute the length/buffer read.
      const intrinsic = (name) =>
        Function.prototype.call.call(
          Object.getOwnPropertyDescriptor(typedArray, name).get, bytes);
    let copy;
    try {
      const byteLength = intrinsic("byteLength");
      check(byteLength === snapshot.sizeBytes, "unavailable");
      copy = Buffer.from(new Uint8Array(intrinsic("buffer"),
        intrinsic("byteOffset"), byteLength));
    } catch (e) {
      if (e?.code) throw e;
      check(false, "unavailable");
    }
    check(copy.length === snapshot.sizeBytes &&
      createHash("sha256").update(copy).digest("base64url") ===
        snapshot.sha256, "unavailable");
  }

  async function complete(access, data) {
    // Flag off (default): completion checks only that the caller
    // repeats the digest pre-committed at reserve. The server has
    // seen NO bytes: "ready" means manifest finalized, not
    // uploaded (B0 F04). B42-C flag on: the pending->ready
    // transition additionally requires the object store to return
    // ciphertext matching the manifest length+digest (verified
    // between two transactions below, so no DB lock is held
    // during provider I/O; the commit transaction re-runs every
    // check, so a remove/roster move in between still fails
    // closed). Flag on without a valid store fails pending
    // completion closed with zero writes. An already-ready row's
    // replay stays desired-state in every mode: it marks nothing
    // new ready and leaks nothing beyond the owner-scoped view.
    data = snapData(data, ["id", "sha256"]);
    check(uuid(data.id) && digestOk(data.sha256));
    if (mediaOn && !mediaStore) {
      return transact(async (db) => {
        const principal = await resolvePrincipal(db, access);
        const row = await one(db,
          "SELECT * FROM orbit_attachments WHERE id=$1 AND account_id=$2 FOR UPDATE",
          [data.id, principal.accountId]);
        check(row, "unavailable");
        check(row.sha256 === data.sha256, "id_conflict");
        check(row.status === "ready", "unavailable");
        return view(row);
      });
    }
    if (mediaOn) {
      const inspected = await completeTransaction(access, data, true);
      if (inspected.view) return inspected.view;
      await verifyStoredBytes(inspected.snapshot);
      return (await completeTransaction(access, data, false)).view;
    }
    return (await completeTransaction(access, data, false)).view;
  }

  // inspectOnly: validate exactly as the commit path does, then
  // return the manifest snapshot for byte verification instead of
  // updating. Manifest fields are immutable after reserve, and
  // the commit call re-validates status/expiry/roster/membership
  // under the row lock, so the snapshot cannot go stale in a way
  // that marks a changed manifest ready.
  async function completeTransaction(access, data, inspectOnly) {
    return transact(async (db) => {
      const principal = await resolvePrincipal(db, access);
      // Lock the row so a concurrent duplicate complete() cannot
      // race the pending->ready transition; completion is
      // idempotent for the same pre-committed digest (client retry
      // after a lost response must not fail), while a different
      // digest is always id_conflict, even once ready.
      const pending = await one(db,
        "SELECT * FROM orbit_attachments WHERE id=$1 AND account_id=$2 FOR UPDATE",
        [data.id, principal.accountId]);
      check(pending, "unavailable");
      check(pending.sha256 === data.sha256, "id_conflict");
      // B15-B AK4: the ready return sat below the membership,
      // expiry and roster-revision checks, so an exact
      // lost-response retry arriving after the manifest
      // expired or the roster moved failed unavailable
      // although completion was already stored. The row is
      // owner-scoped and the digest must match exactly, so
      // replaying the stored ready view leaks nothing new;
      // a still-pending manifest keeps every check below.
      if (pending.status === "ready") return { view: view(pending) };
      const revision = await member(db, principal, pending.room_id);
      const completeNow = nowMs();
      check(pending.expires_at > new Date(completeNow) &&
        pending.expires_at <= manifestMax(completeNow) &&
        pending.roster_revision === revision, "unavailable");
      check(pending.status === "pending", "unavailable");
      if (inspectOnly) return { snapshot: {
        accountId: principal.accountId, blobRef: pending.blob_ref,
        sha256: pending.sha256,
        sizeBytes: Number(pending.size_bytes) } };
      const row = await one(db,
        `UPDATE orbit_attachments SET status='ready',sha256=$5
         WHERE id=$1 AND account_id=$2 AND status='pending'
           AND expires_at > $3 AND expires_at <= $6
           AND roster_revision=$4 RETURNING *`,
        [data.id, principal.accountId, new Date(nowMs()), revision, data.sha256,
         manifestMax(nowMs())]);
      check(row, "unavailable");
      return { view: view(row) };
    });
  }

  // B42-C media-grants authorizer (internal; no RPC op). Returns
  // exactly true only when the durable manifest authorizes this
  // session kind for this principal right now; every denial is
  // false (media-grants converts it to `unavailable`). Bound to
  // the stored row, not the caller's manifest claim: owner, room,
  // blobRef, sha256, sizeBytes and kind must all match, the
  // manifest must be unexpired at the current roster revision
  // with the principal an active member of the open room, and
  // the principal device must belong to the account and not be
  // revoked. Uploads are owner-only against a pending (or ready,
  // for idempotent byte repair) manifest; downloads require
  // ready. Flag off / no store authorizes nothing.
  async function authorizeMedia(args) {
    if (!mediaOn || !mediaStore) return false;
    // B43-A: every denial is false, incl. throwing Proxy args
    // (destructuring/getters threw raw instead of denying).
    let kind, roomId, blobRef, ownerAccountId, sha256,
      sizeBytes, mediaKind, accountId, deviceId;
    try {
      // B61-C: array/function args/principal authorized media.
      if (!args || typeof args !== "object" || Array.isArray(args))
        return false;
      ({ kind, roomId, blobRef, ownerAccountId,
        sha256, sizeBytes, mediaKind } = args);
      const principal = args.principal;
      if (principal && typeof principal === "object" &&
          !Array.isArray(principal)) {
        accountId = principal.accountId;
        deviceId = principal.deviceId;
      }
    } catch { return false; }
    if (!["upload", "download"].includes(kind) ||
        !uuid(accountId) || !uuid(deviceId) || !uuid(roomId) ||
        !uuid(ownerAccountId) ||
        typeof blobRef !== "string" ||
        !/^[A-Za-z0-9_-]{8,128}$/.test(blobRef) ||
        !digestOk(sha256) || !Number.isSafeInteger(sizeBytes) ||
        sizeBytes <= 0 || sizeBytes > ATTACHMENT_MAX_BYTES ||
        !["image", "voice", "file", "video", "audio", "document"]
          .includes(mediaKind))
      return false;
    if (kind === "upload" && accountId !== ownerAccountId)
      return false;
    // Snapshot before any await (caller mutation must not
    // retarget the authorization mid-check).
    const snap = { kind, accountId, deviceId, roomId, blobRef,
      ownerAccountId, sha256, sizeBytes, mediaKind };
    if (pinnedTx === null) return false;
    try {
    return await transact(async (db) => {
      const device = await one(db,
        `SELECT 1 FROM orbit_devices
         WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL`,
        [snap.deviceId, snap.accountId]);
      if (!device) return false;
      const att = await one(db,
        `SELECT * FROM orbit_attachments
         WHERE account_id=$1 AND blob_ref=$2 FOR SHARE`,
        [snap.ownerAccountId, snap.blobRef]);
      const now = nowMs();
      if (!att || att.room_id !== snap.roomId ||
          att.sha256 !== snap.sha256 ||
          Number(att.size_bytes) !== snap.sizeBytes ||
          att.kind !== snap.mediaKind ||
          !(att.expires_at > new Date(now)) ||
          !(att.expires_at <= manifestMax(now)) ||
          (snap.kind === "upload"
            ? !["pending", "ready"].includes(att.status)
            : att.status !== "ready"))
        return false;
      let revision;
      try {
        revision = await member(db,
          { accountId: snap.accountId }, snap.roomId);
      } catch (e) {
        if (e?.code === "unavailable") return false;
        throw e;
      }
      return revision === att.roster_revision;
    });
    } catch (e) {
      if (e?.code === "unavailable") return false;
      throw e;
    }
  }

  async function list(access, data) {
    data = snapData(data, ["room", "afterId"], true);
    check(uuid(data.room) &&
      (data.afterId === undefined || uuid(data.afterId)));
    return transact(async (db) => {
      const principal = await resolvePrincipal(db, access);
      const revision = await member(db, principal, data.room);
      // B1-B adversarial: the cursor subquery was unscoped -- an
      // afterId from ANOTHER room (caller not a member) silently
      // truncated this room's list at that attachment's position,
      // a created_at ordering oracle for foreign attachments; a
      // nonexistent cursor returned [] like an empty room. The
      // cursor must be a formerly-listable row of THIS room at the
      // CURRENT roster revision (deleted/expired since paging is
      // fine, pending/foreign/retired/nonexistent is the same
      // indistinguishable unavailable; restart pagination).
      if (data.afterId !== undefined) {
        const cursor = await one(db,
          `SELECT 1 FROM orbit_attachments WHERE id=$1 AND room_id=$2
             AND roster_revision=$3 AND status<>'pending'`,
          [data.afterId, data.room, revision]);
        check(cursor, "unavailable");
      }
      // C-F10: cursor pagination by (created_at,id); afterId is
      // the last id of the previous page. Oldest-first order kept.
      const { rows } = await db.query(
        `SELECT * FROM orbit_attachments WHERE room_id=$1
           AND status='ready' AND expires_at > $2 AND expires_at <= $5
           AND roster_revision=$3
           AND ($4::uuid IS NULL OR (created_at,id) >
             (SELECT created_at,id FROM orbit_attachments
               WHERE id=$4 AND room_id=$1 AND roster_revision=$3))
         ORDER BY created_at,id LIMIT 100`,
        [data.room, new Date(nowMs()), revision, data.afterId ?? null,
         manifestMax(nowMs())]);
      return rows.map(view);
    });
  }

  async function remove(access, data) {
    data = snapData(data, ["id"]);
    check(uuid(data.id));
    const removed = await transact(async (db) => {
      const principal = await resolvePrincipal(db, access);
      let row = await one(db,
        `UPDATE orbit_attachments SET status='deleted'
         WHERE id=$1 AND account_id=$2 AND status<>'deleted' RETURNING *`,
        [data.id, principal.accountId]);
      // B14-B AJ4: remove was not desired-state -- an exact
      // lost-response retry failed unavailable, indistinguishable
      // from a foreign/nonexistent id, pushing clients to treat
      // a completed delete as failed. An own already-deleted
      // row returns its deleted view (owner-scoped select, so
      // foreign ids stay indistinguishable unavailable); the
      // grant revocation below re-runs harmlessly.
      if (!row) row = await one(db,
        `SELECT * FROM orbit_attachments
         WHERE id=$1 AND account_id=$2 AND status='deleted'`,
        [data.id, principal.accountId]);
      check(row, "unavailable");
      // B1-B: remove revokes live unredeemed grants in the same
      // transaction (explicit revocation + frees the 20-grant cap
      // slot immediately instead of at grant expiry). Redeemed
      // rows stay for the replay/audit window; redeem re-checks
      // status='ready', so replay after delete still fails.
      await db.query(
        `DELETE FROM orbit_attachment_grants
         WHERE attachment_id=$1 AND redeemed_at IS NULL`, [data.id]);
      return { view: view(row), accountId: principal.accountId,
        blobRef: row.blob_ref };
    });
    // B42-C: flag on + store, delete the ciphertext after the
    // manifest delete commits (blobRefs are never reusable --
    // the deleted row blocks reserve -- so this cannot delete a
    // successor manifest's bytes). A store failure surfaces
    // `unavailable` with the manifest already deleted; the
    // desired-state retry above re-attempts the byte deletion.
    // Flag on without a store, or flag off, never blocks deletion.
    // B85-A: an upload authorized before this delete is now
    // denied at its next chunk / post-put re-authorization
    // (media-grants), staged bytes for this blob are killed
    // by store.remove, and authorizeMedia refuses downloads
    // for deleted manifests. Residual: this module cannot
    // revoke live media sessions directly (no wiring here;
    // sessions() integrator may call media.revokeBlob), and
    // a store without remove cannot clean a post-put orphan
    // -- provider lifecycle reaping stays an owner gate.
    if (mediaStore) {
      try {
        await mediaStore.remove({ accountId: removed.accountId,
          blobRef: removed.blobRef });
      } catch { check(false, "unavailable"); }
    }
    return removed.view;
  }

  async function grant(access, data) {
    data = snapData(data, ["id"]);
    check(uuid(data.id));
    return transact(async (db) => {
      const principal = await resolvePrincipal(db, access);
      // B1-B adversarial: this select took no row lock, so a
      // concurrent remove() could commit between the ready check
      // and the grant INSERT -- minting a live grant for a deleted
      // voice note (redeem would fail, but the grant burned a cap
      // slot and contradicted delete-revokes). FOR SHARE (same as
      // redeem) makes remove wait; the re-check before INSERT
      // below closes the window even if locking is bypassed.
      // Lock order att -> room -> account matches redeem/complete.
      const row = await one(db,
        "SELECT room_id,roster_revision FROM orbit_attachments WHERE id=$1 AND status='ready' AND expires_at>$2 AND expires_at<=$3 FOR SHARE",
        [data.id, new Date(nowMs()), manifestMax(nowMs())]);
      check(row, "unavailable");
      const revision = await member(db, principal, row.room_id);
      check(revision === row.roster_revision, "unavailable");
      // REV-03: serialize grant issuance per account (same lock as
      // reserve) so concurrent grants cannot both read the live
      // count below the cap and exceed it.
      await db.query("SELECT id FROM orbit_accounts WHERE id=$1 FOR NO KEY UPDATE",
        [principal.accountId]);
      // REV-02 grant cap + hygiene: at most 20 live unredeemed
      // grants per device; expired/redeemed rows are pruned here so
      // the grants table cannot grow without bound.
      await db.query(
        `DELETE FROM orbit_attachment_grants WHERE device_id=$1
           AND (expires_at <= $2 OR expires_at > $3
             OR redeemed_at < $2 - interval '1 day')`,
        [principal.deviceId, new Date(nowMs()), grantMax(nowMs())]);
      const live = await one(db,
        `SELECT count(*)::int AS n FROM orbit_attachment_grants
         WHERE device_id=$1 AND redeemed_at IS NULL AND expires_at>$2
           AND expires_at<=$3`,
        [principal.deviceId, new Date(nowMs()), grantMax(nowMs())]);
      check(live.n < 20, "rate_limited");
      // B1-B re-check (see FOR SHARE note above): still ready,
      // unexpired and at the same roster revision at insert time.
      const still = await one(db,
        `SELECT 1 FROM orbit_attachments WHERE id=$1
           AND status='ready' AND expires_at>$2 AND expires_at<=$4
           AND roster_revision=$3
         FOR SHARE`,
        [data.id, new Date(nowMs()), revision, manifestMax(nowMs())]);
      check(still, "unavailable");
      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(nowMs() + 5 * 60000);
      await db.query(
        `INSERT INTO orbit_attachment_grants(grant_hash,attachment_id,account_id,device_id,expires_at)
         VALUES($1,$2,$3,$4,$5)`,
        [createHash("sha256").update(token).digest("base64url"),
         data.id, principal.accountId, principal.deviceId, expiresAt]);
      return { grant: token, expiresAt };
    });
  }

  async function redeemGrant(access, data) {
    data = snapData(data, ["grant"]);
    check(typeof data.grant === "string" &&
      /^[A-Za-z0-9_-]{43}$/.test(data.grant));
    return transact(async (db) => {
      const principal = await resolvePrincipal(db, access);
      const grantHash =
        createHash("sha256").update(data.grant).digest("base64url");
      // REV-07 F17 burn-order fix: validate EVERY check before
      // consuming the grant, and burn atomically last. Previously
      // the redeeming UPDATE ran first and the ready/roster/member
      // checks after it; that ordering was fragile (any future
      // commit-between-checks or non-transactional caller would
      // burn the grant on a failed redeem) and it returned a
      // blobRef for an attachment deleted concurrently after the
      // burn. Now: lock the grant row (serializes concurrent
      // redeems of the same grant; the loser re-reads the locked
      // row under READ COMMITTED and sees redeemed_at set), run
      // all checks, then a guarded UPDATE ... WHERE redeemed_at
      // IS NULL as the single atomic burn. A failed redeem leaves
      // redeemed_at NULL, so the same grant can be retried once
      // the failing condition clears (e.g. roster restored).
      const grant = await one(db,
        `SELECT attachment_id,redeemed_at,expires_at
         FROM orbit_attachment_grants
         WHERE grant_hash=$1 AND account_id=$2 AND device_id=$3
         FOR UPDATE`,
        [grantHash, principal.accountId, principal.deviceId]);
      const now = nowMs();
      // REV-09C: a burned grant is replayable only inside the
      // anchored window (see header). Negative delta (clock moved
      // backwards past the burn) fails closed, never extends.
      const replay = redeemReplayMs > 0 && grant?.redeemed_at != null &&
        now - +grant.redeemed_at >= 0 &&
        now - +grant.redeemed_at <= redeemReplayMs;
      check(grant && (grant.redeemed_at === null || replay) &&
        grant.expires_at > new Date(now) &&
        grant.expires_at <= grantMax(now), "unavailable");
      // FOR SHARE: a concurrent remove()/complete() cannot flip
      // the attachment out of 'ready' between this check and the
      // burn; it waits for this transaction to commit.
      const att = await one(db,
        `SELECT * FROM orbit_attachments WHERE id=$1 AND status='ready'
           AND expires_at>$2 AND expires_at<=$3 FOR SHARE`,
        [grant.attachment_id, new Date(nowMs()), manifestMax(nowMs())]);
      check(att, "unavailable");
      const revision = await member(db, principal, att.room_id);
      check(revision === att.roster_revision, "unavailable");
      if (replay) {
        // Idempotent replay: no write at all, so redeemed_at (and
        // therefore the window end) cannot move. Attachment,
        // membership and roster were re-checked above under the
        // same locks as a first redeem.
        return { ...view(att), sha256: att.sha256,
          blobRef: att.blob_ref, replayed: true };
      }
      // Atomic burn, last. Expiry is re-checked against a fresh
      // clock read; the redeemed_at guard makes a race loser (or
      // any path that bypassed the row lock) fail unavailable
      // instead of double-redeeming. With replay enabled a race
      // loser instead re-reads the burned row (FOR UPDATE above)
      // and takes the replay path: concurrent duplicate redeems
      // converge on the same result, which is the point.
      const burned = await one(db,
        `UPDATE orbit_attachment_grants SET redeemed_at=$2
         WHERE grant_hash=$1 AND account_id=$3 AND device_id=$4
           AND redeemed_at IS NULL AND expires_at>$2 AND expires_at<=$5
         RETURNING attachment_id`,
        [grantHash, new Date(nowMs()),
         principal.accountId, principal.deviceId, grantMax(nowMs())]);
      check(burned, "unavailable");
      // Download path: redeem returns the opaque blob reference so
      // the (future) object-store adapter can fetch ciphertext.
      // There is still no byte endpoint and no plaintext key here;
      // the grant is one-time, device-bound and roster-checked.
      return { ...view(att), sha256: att.sha256, blobRef: att.blob_ref,
        ...(redeemReplayMs > 0 ? { replayed: false } : {}) };
    });
  }

  return { reserve, complete, list, remove, grant, redeemGrant,
    authorizeMedia };
}
