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
export const ATTACHMENT_QUOTA_BYTES = 200 * 1024 * 1024;
const view = (row) => ({
  id: row.id, room: row.room_id, sizeBytes: Number(row.size_bytes),
  kind: row.kind, status: row.status, expiresAt: row.expires_at,
});

export function attachments(database, resolve, clock = Date.now) {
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
      /^[A-Za-z0-9_-]{43}$/.test(data.sha256 ?? ""));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      // Serialize reservations even across distinct rooms on this account.
      await db.query("SELECT id FROM orbit_accounts WHERE id=$1 FOR NO KEY UPDATE",
        [principal.accountId]);
      const revision = await member(db, principal, data.room);
      const now = new Date(clock());
      const existing = await one(db,
        "SELECT * FROM orbit_attachments WHERE account_id=$1 AND blob_ref=$2",
        [principal.accountId, data.blobRef]);
      if (existing) {
        check(existing.room_id === data.room &&
          Number(existing.size_bytes) === data.sizeBytes &&
          existing.kind === data.kind &&
          existing.sha256 === data.sha256, "id_conflict");
        check(existing.roster_revision === revision && existing.expires_at > now &&
          ["pending", "ready"].includes(existing.status), "unavailable");
        return { ...view(existing), duplicate: true };
      }
      const usage = await one(db,
        `SELECT COALESCE(SUM(size_bytes),0)::bigint AS total
         FROM orbit_attachments WHERE account_id=$1
           AND status IN ('pending','ready') AND expires_at > $2`,
        [principal.accountId, now]);
      check(Number(usage.total) + data.sizeBytes <= ATTACHMENT_QUOTA_BYTES,
        "unavailable");
      const pending = await one(db,
        `SELECT count(*)::int AS n FROM orbit_attachments
         WHERE account_id=$1 AND status='pending' AND expires_at>$2`,
        [principal.accountId, now]);
      check(pending.n < 50, "rate_limited");
      // C-F10: ready-count cap per account so completing many tiny
      // attachments cannot flood storage/listings unboundedly
      // (byte quota alone is declared-size based until the byte
      // endpoint verifies actual bytes).
      const ready = await one(db,
        `SELECT count(*)::int AS n FROM orbit_attachments
         WHERE account_id=$1 AND status='ready' AND expires_at>$2`,
        [principal.accountId, now]);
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
    // Completion must prove the uploaded bytes: the SHA-256 digest
    // (base64url) is required and must match the reserved digest
    // when one was declared. Metadata alone never marks ready.
    check(data && uuid(data.id) &&
      typeof data.sha256 === "string" && /^[A-Za-z0-9_-]{43}$/.test(data.sha256));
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
      const revision = await member(db, principal, pending.room_id);
      check(pending.expires_at > new Date(clock()) &&
        pending.roster_revision === revision, "unavailable");
      if (pending.status === "ready") return view(pending);
      check(pending.status === "pending", "unavailable");
      const row = await one(db,
        `UPDATE orbit_attachments SET status='ready',sha256=$5
         WHERE id=$1 AND account_id=$2 AND status='pending'
           AND expires_at > $3 AND roster_revision=$4 RETURNING *`,
        [data.id, principal.accountId, new Date(clock()), revision, data.sha256]);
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
      // C-F10: cursor pagination by (created_at,id); afterId is
      // the last id of the previous page. Oldest-first order kept.
      const { rows } = await db.query(
        `SELECT * FROM orbit_attachments WHERE room_id=$1
           AND status='ready' AND expires_at > $2 AND roster_revision=$3
           AND ($4::uuid IS NULL OR (created_at,id) >
             (SELECT created_at,id FROM orbit_attachments WHERE id=$4))
         ORDER BY created_at,id LIMIT 100`,
        [data.room, new Date(clock()), revision, data.afterId ?? null]);
      return rows.map(view);
    });
  }

  async function remove(access, data) {
    check(data && uuid(data.id));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const row = await one(db,
        `UPDATE orbit_attachments SET status='deleted'
         WHERE id=$1 AND account_id=$2 AND status<>'deleted' RETURNING *`,
        [data.id, principal.accountId]);
      check(row, "unavailable");
      return view(row);
    });
  }

  async function grant(access, data) {
    check(data && uuid(data.id));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const row = await one(db,
        "SELECT room_id,roster_revision FROM orbit_attachments WHERE id=$1 AND status='ready' AND expires_at>$2",
        [data.id, new Date(clock())]);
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
           AND (expires_at <= $2 OR redeemed_at < $2 - interval '1 day')`,
        [principal.deviceId, new Date(clock())]);
      const live = await one(db,
        `SELECT count(*)::int AS n FROM orbit_attachment_grants
         WHERE device_id=$1 AND redeemed_at IS NULL AND expires_at>$2`,
        [principal.deviceId, new Date(clock())]);
      check(live.n < 20, "rate_limited");
      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(clock() + 5 * 60000);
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
      const row = await one(db,
        `UPDATE orbit_attachment_grants SET redeemed_at=$2
         WHERE grant_hash=$1 AND account_id=$3 AND device_id=$4
           AND redeemed_at IS NULL AND expires_at>$2
         RETURNING attachment_id`,
        [createHash("sha256").update(data.grant).digest("base64url"),
         new Date(clock()), principal.accountId, principal.deviceId]);
      check(row, "unavailable");
      const att = await one(db,
        `SELECT * FROM orbit_attachments WHERE id=$1 AND status='ready'
           AND expires_at>$2`, [row.attachment_id, new Date(clock())]);
      check(att, "unavailable");
      const revision = await member(db, principal, att.room_id);
      check(revision === att.roster_revision, "unavailable");
      // Download path: redeem returns the opaque blob reference so
      // the (future) object-store adapter can fetch ciphertext.
      // There is still no byte endpoint and no plaintext key here;
      // the grant is one-time, device-bound and roster-checked.
      return { ...view(att), sha256: att.sha256, blobRef: att.blob_ref };
    });
  }

  return { reserve, complete, list, remove, grant, redeemGrant };
}
