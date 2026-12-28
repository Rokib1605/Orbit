// A07 attachment manifest prototype (isolated, metadata only).
// Quota per account, expiry, room-membership authorization, opaque
// blob refs. No content transfer or encryption in this module.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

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
  { redeemReplayMs = 0 } = {}) {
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
    const now = clock();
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

  async function reserve(access, data) {
    check(data && uuid(data.room) &&
      typeof data.blobRef === "string" &&
      /^[A-Za-z0-9_-]{8,128}$/.test(data.blobRef) &&
      Number.isSafeInteger(data.sizeBytes) &&
      data.sizeBytes > 0 && data.sizeBytes <= 25 * 1024 * 1024 &&
      ["image", "voice", "file", "video", "audio", "document"].includes(data.kind) &&
      // C3 (REV-03 review): digest is required and immutable at
      // reserve, so complete() verifies against a pre-committed
      // digest instead of accepting any self-asserted value.
      digestOk(data.sha256));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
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

  async function complete(access, data) {
    // Completion checks only that the caller repeats the digest
    // pre-committed at reserve. The server has seen NO bytes:
    // "ready" means manifest finalized, not uploaded (B0 F04).
    // Byte-verified completion is P04 work; when the byte endpoint
    // is promoted this op must not mark ready without it.
    check(data && uuid(data.id) && digestOk(data.sha256));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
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
      if (pending.status === "ready") return view(pending);
      const revision = await member(db, principal, pending.room_id);
      const completeNow = nowMs();
      check(pending.expires_at > new Date(completeNow) &&
        pending.expires_at <= manifestMax(completeNow) &&
        pending.roster_revision === revision, "unavailable");
      check(pending.status === "pending", "unavailable");
      const row = await one(db,
        `UPDATE orbit_attachments SET status='ready',sha256=$5
         WHERE id=$1 AND account_id=$2 AND status='pending'
           AND expires_at > $3 AND expires_at <= $6
           AND roster_revision=$4 RETURNING *`,
        [data.id, principal.accountId, new Date(nowMs()), revision, data.sha256,
         manifestMax(nowMs())]);
      check(row, "unavailable");
      return view(row);
    });
  }

  async function list(access, data) {
    check(data && uuid(data.room) &&
      (data.afterId === undefined || uuid(data.afterId)) &&
      Object.keys(data).every(k => ["room","afterId"].includes(k)));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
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
    check(data && uuid(data.id));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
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
      return view(row);
    });
  }

  async function grant(access, data) {
    check(data && uuid(data.id));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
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
    check(data && typeof data.grant === "string" &&
      /^[A-Za-z0-9_-]{43}$/.test(data.grant));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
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

  return { reserve, complete, list, remove, grant, redeemGrant };
}
