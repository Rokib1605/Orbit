// A07 attachment manifest prototype (isolated, metadata only).
// Quota per account, expiry, room-membership authorization, opaque
// blob refs. No content transfer or encryption in this module.
import { randomUUID } from "node:crypto";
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
      ["image", "voice", "file"].includes(data.kind));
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
          existing.kind === data.kind, "id_conflict");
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
      const row = await one(db,
        `INSERT INTO orbit_attachments(id,account_id,room_id,blob_ref,
           size_bytes,kind,expires_at,roster_revision)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [randomUUID(), principal.accountId, data.room, data.blobRef,
         data.sizeBytes, data.kind,
         new Date(+now + 30 * 24 * 3600_000), revision]);
      return { ...view(row), duplicate: false };
    });
  }

  async function complete(access, data) {
    check(data && uuid(data.id));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const pending = await one(db,
        "SELECT room_id FROM orbit_attachments WHERE id=$1 AND account_id=$2",
        [data.id, principal.accountId]);
      check(pending, "unavailable");
      const revision = await member(db, principal, pending.room_id);
      const row = await one(db,
        `UPDATE orbit_attachments SET status='ready'
         WHERE id=$1 AND account_id=$2 AND status='pending'
           AND expires_at > $3 AND roster_revision=$4 RETURNING *`,
        [data.id, principal.accountId, new Date(clock()), revision]);
      check(row, "unavailable");
      return view(row);
    });
  }

  async function list(access, data) {
    check(data && uuid(data.room));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const revision = await member(db, principal, data.room);
      const { rows } = await db.query(
        `SELECT * FROM orbit_attachments WHERE room_id=$1
           AND status='ready' AND expires_at > $2 AND roster_revision=$3
         ORDER BY created_at`,
        [data.room, new Date(clock()), revision]);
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

  return { reserve, complete, list, remove };
}
