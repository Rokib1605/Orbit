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
      `SELECT 1 FROM orbit_members m JOIN orbit_rooms r ON r.id=m.room_id
       WHERE m.room_id=$1 AND m.account_id=$2 AND m.active AND NOT r.closed`,
      [room, principal.accountId]);
    check(row, "unavailable");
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
      await member(db, principal, data.room);
      const usage = await one(db,
        `SELECT COALESCE(SUM(size_bytes),0)::bigint AS total
         FROM orbit_attachments WHERE account_id=$1
           AND status IN ('pending','ready') AND expires_at > clock_timestamp()`,
        [principal.accountId]);
      check(Number(usage.total) + data.sizeBytes <= ATTACHMENT_QUOTA_BYTES,
        "unavailable");
      const row = await one(db,
        `INSERT INTO orbit_attachments(id,account_id,room_id,blob_ref,
           size_bytes,kind,expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT(account_id,blob_ref) DO NOTHING RETURNING *`,
        [randomUUID(), principal.accountId, data.room, data.blobRef,
         data.sizeBytes, data.kind,
         new Date(clock() + 30 * 24 * 3600_000)]);
      if (!row) {
        const existing = await one(db,
          "SELECT * FROM orbit_attachments WHERE account_id=$1 AND blob_ref=$2",
          [principal.accountId, data.blobRef]);
        check(existing && existing.room_id === data.room &&
          Number(existing.size_bytes) === data.sizeBytes &&
          existing.kind === data.kind, "id_conflict");
        return { ...view(existing), duplicate: true };
      }
      return { ...view(row), duplicate: false };
    });
  }

  async function complete(access, data) {
    check(data && uuid(data.id));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const row = await one(db,
        `UPDATE orbit_attachments SET status='ready'
         WHERE id=$1 AND account_id=$2 AND status='pending'
           AND expires_at > clock_timestamp() RETURNING *`,
        [data.id, principal.accountId]);
      check(row, "unavailable");
      return view(row);
    });
  }

  async function list(access, data) {
    check(data && uuid(data.room));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      await member(db, principal, data.room);
      const { rows } = await db.query(
        `SELECT * FROM orbit_attachments WHERE room_id=$1
           AND status='ready' AND expires_at > clock_timestamp()
         ORDER BY created_at`,
        [data.room]);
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
