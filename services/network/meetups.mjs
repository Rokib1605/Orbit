// MB18 meetups: create/list/RSVP/cancel for group rooms.
// Location privacy: only active room members can read a meetup,
// so location never leaks to non-members.
import { randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const uuid = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const text = (v, max) => v === undefined || v === null ||
  (typeof v === "string" && v.isWellFormed() &&
   !/[\u0000-\u001f\u007f\p{Cf}]/u.test(v) &&
   [...v.trim()].length >= 1 && [...v.trim()].length <= max);

export function meetups(database, resolve, clock = Date.now) {
  async function member(db, principal, room) {
    check(uuid(room));
    const row = await one(db,
      "SELECT kind,owner,revision FROM orbit_rooms WHERE id=$1 AND NOT closed FOR SHARE",
      [room]);
    check(row && await one(db,
      "SELECT 1 FROM orbit_members WHERE room_id=$1 AND account_id=$2 AND active",
      [room, principal.accountId]), "unavailable");
    return row;
  }
  const view = (row) => ({
    id: row.id, room: row.room_id, title: row.title,
    location: row.location, startsAt: row.starts_at,
    createdBy: row.created_by, cancelledAt: row.cancelled_at,
    going: Number(row.going ?? 0), myRsvp: row.my_rsvp ?? null,
  });

  async function create(access, data) {
    check(data && uuid(data.room) && text(data.title, 120) &&
      text(data.location, 200) &&
      (data.clientId === undefined || uuid(data.clientId)) &&
      Object.keys(data).every(k =>
        ["room","startsAt","title","location","clientId"].includes(k)));
    check(typeof data.startsAt === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(data.startsAt));
    const startsAt = new Date(data.startsAt);
    // B-F4: round-trip the calendar date so 2026-02-31 cannot roll
    // over to March silently. Compare in the stated offset by
    // shifting to UTC components.
    const m = data.startsAt.match(
      /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
    const probe = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3],
      +m[4], +m[5], +(m[6] ?? 0)));
    check(probe.getUTCFullYear() === +m[1] &&
      probe.getUTCMonth() === +m[2] - 1 && probe.getUTCDate() === +m[3] &&
      probe.getUTCHours() === +m[4] && probe.getUTCMinutes() === +m[5]);
    check(Number.isFinite(startsAt.getTime()) &&
      startsAt.getTime() > clock() &&
      startsAt.getTime() <= clock() + 366 * 86400_000);
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const room = await member(db, principal, data.room);
      check(room.kind === "group", "unavailable");
      // B-F4: idempotent create on clientId; per-room upcoming cap.
      if (data.clientId) {
        const existing = await one(db,
          `SELECT * FROM orbit_meetups
           WHERE created_by=$1 AND client_id=$2`,
          [principal.accountId, data.clientId]);
        if (existing) {
          check(existing.room_id === data.room &&
            +existing.starts_at === startsAt.getTime() &&
            (existing.title ?? null) === (data.title?.trim() ?? null) &&
            (existing.location ?? null) === (data.location?.trim() ?? null),
            "id_conflict");
          return view(existing);
        }
      }
      const { n } = await one(db,
        `SELECT count(*)::int AS n FROM orbit_meetups
         WHERE room_id=$1 AND cancelled_at IS NULL AND starts_at>$2`,
        [data.room, new Date(clock())]);
      check(n < 50, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_meetups(id,room_id,starts_at,created_by,title,location,revision,client_id)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [randomUUID(), data.room, startsAt, principal.accountId,
         data.title?.trim() ?? null, data.location?.trim() ?? null,
         room.revision, data.clientId ?? null]);
      return view(row);
    });
  }

  async function list(access, data) {
    check(data && uuid(data.room));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const room = await member(db, principal, data.room);
      // B-F4: revision-scoped like polls. A meetup created under an
      // older roster (plaintext title/location) retires when the
      // roster changes, so later joiners never see it. Going count
      // joins active members only (removed RSVPs do not count).
      const { rows } = await db.query(
        `SELECT m.*,
           (SELECT count(*) FROM orbit_meetup_rsvps r
             JOIN orbit_members am ON am.room_id=m.room_id
               AND am.account_id=r.account_id AND am.active
             WHERE r.meetup_id=m.id AND r.going) AS going,
           (SELECT going FROM orbit_meetup_rsvps r
             WHERE r.meetup_id=m.id AND r.account_id=$2) AS my_rsvp
         FROM orbit_meetups m WHERE m.room_id=$1 AND m.revision=$4
           AND m.cancelled_at IS NULL AND m.starts_at > $3
         ORDER BY m.starts_at LIMIT 100`,
        [data.room, principal.accountId, new Date(clock()), room.revision]);
      return rows.map(view);
    });
  }

  async function rsvp(access, data) {
    check(data && uuid(data.id) && typeof data.going === "boolean");
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const meetup = await one(db,
        "SELECT room_id,cancelled_at,starts_at,revision FROM orbit_meetups WHERE id=$1 FOR UPDATE",
        [data.id]);
      check(meetup, "unavailable");
      const room = await member(db, principal, meetup.room_id);
      check(meetup.revision === room.revision, "unavailable");
      check(!meetup.cancelled_at && +meetup.starts_at > clock(), "unavailable");
      await db.query(
        `INSERT INTO orbit_meetup_rsvps(meetup_id,account_id,going)
         VALUES($1,$2,$3) ON CONFLICT(meetup_id,account_id)
         DO UPDATE SET going=$3,updated_at=clock_timestamp()`,
        [data.id, principal.accountId, data.going]);
      return { id: data.id, going: data.going };
    });
  }

  async function cancel(access, data) {
    check(data && uuid(data.id));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const meetup = await one(db,
        "SELECT room_id,created_by FROM orbit_meetups WHERE id=$1 FOR UPDATE",
        [data.id]);
      check(meetup, "unavailable");
      const room = await member(db, principal, meetup.room_id);
      check(meetup.created_by === principal.accountId ||
        room.owner === principal.accountId, "unavailable");
      const row = await one(db,
        `UPDATE orbit_meetups SET cancelled_at=COALESCE(cancelled_at,$2)
         WHERE id=$1 RETURNING *`, [data.id, new Date(clock())]);
      return view(row);
    });
  }

  return { create, list, rsvp, cancel };
}
