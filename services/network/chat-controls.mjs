// B07 chat controls sync prototype (isolated, synthetic until gates).
// Synced per account: pin, archive, mute-until, read-receipt
// preference, saved-message bookmarks. Drafts are local-only.
// Optimistic versioning prevents multi-device overwrite races.
import { NetworkFailure } from "./delivery.mjs";

const uuid = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const view = (row) => ({
  room: row.room_id,
  pinned: row.pinned,
  archived: row.archived,
  muteUntil: row.mute_until,
  readReceipts: row.read_receipts,
  version: row.version,
});

export function chatControls(database, resolve, clock = Date.now) {
  async function member(db, principal, room) {
    check(uuid(room));
    const row = await one(
      db,
      `SELECT 1 FROM orbit_members m JOIN orbit_rooms r ON r.id=m.room_id
       WHERE m.room_id=$1 AND m.account_id=$2 AND m.active AND NOT r.closed FOR UPDATE OF r`,
      [room, principal.accountId],
    );
    check(row, "unavailable");
  }

  async function set(access, data) {
    check(data && uuid(data.room));
    const fields = {};
    for (const key of ["pinned", "archived", "readReceipts"]) {
      if (data[key] !== undefined) {
        check(typeof data[key] === "boolean");
        fields[key] = data[key];
      }
    }
    if (data.muteUntil !== undefined) {
      if (data.muteUntil === null) fields.muteUntil = null;
      else {
        const at = new Date(data.muteUntil);
        check(Number.isFinite(at.getTime()) && at.getTime() > clock() &&
          at.getTime() <= clock() + 366 * 24 * 3600_000);
        fields.muteUntil = at;
      }
    }
    check(Object.keys(fields).length > 0);
    check(data.expectedVersion === undefined ||
      (Number.isInteger(data.expectedVersion) && data.expectedVersion >= 0));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      await member(db, principal, data.room);
      const existing = await one(
        db,
        "SELECT * FROM orbit_chat_prefs WHERE account_id=$1 AND room_id=$2 FOR UPDATE",
        [principal.accountId, data.room],
      );
      const currentVersion = existing?.version ?? 0;
      if (data.expectedVersion !== undefined &&
          data.expectedVersion !== currentVersion) {
        throw new NetworkFailure("id_conflict");
      }
      const next = {
        pinned: fields.pinned ?? existing?.pinned ?? false,
        archived: fields.archived ?? existing?.archived ?? false,
        muteUntil: "muteUntil" in fields
          ? fields.muteUntil
          : existing?.mute_until ?? null,
        readReceipts: fields.readReceipts ?? existing?.read_receipts ?? true,
      };
      const row = await one(
        db,
        `INSERT INTO orbit_chat_prefs(account_id,room_id,pinned,archived,
           mute_until,read_receipts,version)
         VALUES($1,$2,$3,$4,$5,$6,1)
         ON CONFLICT(account_id,room_id) DO UPDATE SET
           pinned=$3,archived=$4,mute_until=$5,read_receipts=$6,
           version=orbit_chat_prefs.version+1,
           updated_at=clock_timestamp()
         RETURNING *`,
        [principal.accountId, data.room, next.pinned, next.archived,
         next.muteUntil, next.readReceipts],
      );
      return view(row);
    });
  }

  async function list(access) {
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const { rows } = await db.query(
        `SELECT p.* FROM orbit_chat_prefs p
         JOIN orbit_rooms r ON r.id=p.room_id AND NOT r.closed
         JOIN orbit_members m ON m.room_id=p.room_id
           AND m.account_id=p.account_id AND m.active
         WHERE p.account_id=$1 ORDER BY p.pinned DESC, p.updated_at DESC`,
        [principal.accountId],
      );
      return rows.map(view);
    });
  }

  async function save(access, data) {
    check(data && uuid(data.room) && uuid(data.eventId) &&
      typeof data.saved === "boolean");
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      await member(db, principal, data.room);
      if (data.saved) {
        const event = await one(
          db,
          `SELECT 1 FROM orbit_events e JOIN orbit_members m
             ON m.room_id=e.room_id AND m.account_id=$3 AND m.active
           WHERE e.id=$1 AND e.room_id=$2 AND e.seq > m.joined_after AND e.kind='message'
           AND NOT EXISTS (SELECT 1 FROM orbit_events d
             WHERE d.room_id=e.room_id AND d.target=e.id AND d.kind='delete')`,
          [data.eventId, data.room, principal.accountId],
        );
        check(event, "unavailable");
        await db.query(
          `INSERT INTO orbit_saved_messages(account_id,room_id,event_id)
           VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
          [principal.accountId, data.room, data.eventId],
        );
      } else {
        await db.query(
          "DELETE FROM orbit_saved_messages WHERE account_id=$1 AND event_id=$2",
          [principal.accountId, data.eventId],
        );
      }
      return { eventId: data.eventId, saved: data.saved };
    });
  }

  async function savedList(access) {
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const { rows } = await db.query(
        `SELECT s.room_id AS room, s.event_id AS "eventId", s.saved_at AS "savedAt"
         FROM orbit_saved_messages s
         JOIN orbit_members m ON m.room_id=s.room_id
           AND m.account_id=s.account_id AND m.active
         JOIN orbit_rooms r ON r.id=s.room_id AND NOT r.closed
         JOIN orbit_events e ON e.room_id=s.room_id AND e.id=s.event_id
         WHERE s.account_id=$1 AND e.seq > m.joined_after AND e.kind='message'
           AND NOT EXISTS (SELECT 1 FROM orbit_events d
             WHERE d.room_id=e.room_id AND d.target=e.id AND d.kind='delete') ORDER BY s.saved_at DESC LIMIT 200`,
        [principal.accountId],
      );
      return rows;
    });
  }

  return { set, list, save, savedList };
}
