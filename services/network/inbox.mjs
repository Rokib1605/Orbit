// CP03 multi-room inbox summaries. Single coherent statement:
// last visible message metadata, unread counts, member lists,
// cursor pagination ordered by last activity. Historical visibility
// (join floor), deleted messages and blocking are respected;
// envelope stays opaque.
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};

const encodeCursor = (row) => Buffer.from(JSON.stringify({
  at: row.last_at ? new Date(row.last_at).toISOString() : null,
  room: row.room,
})).toString("base64url");

function decodeCursor(cursor) {
  if (cursor === undefined || cursor === null) return null;
  check(typeof cursor === "string" && cursor.length <= 256);
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString());
    check(typeof parsed.room === "string" &&
      (parsed.at === null || Number.isFinite(Date.parse(parsed.at))));
    return parsed;
  } catch (error) {
    if (error instanceof NetworkFailure) throw error;
    throw new NetworkFailure("invalid_request");
  }
}

export function inbox(database, resolve, deliveryApi = null, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
  async function summary(access, data = {}) {
    check(data && typeof data === "object" && !Array.isArray(data));
    const limit = data.limit ?? 20;
    check(Number.isInteger(limit) && limit >= 1 && limit <= 50);
    const cursor = decodeCursor(data.cursor);
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const { rows } = await db.query(
        `WITH mine AS (
           SELECT r.id, r.kind, r.owner, r.revision, r.last_seq,
                  m.joined_after,
                  COALESCE(rc.through, m.joined_after) AS read_through
           FROM orbit_rooms r
           JOIN orbit_members m ON m.room_id=r.id
             AND m.account_id=$1 AND m.active
           LEFT JOIN orbit_receipts rc ON rc.room_id=r.id
             AND rc.account_id=$1
           WHERE NOT r.closed
             AND NOT (r.kind='direct' AND EXISTS (
               SELECT 1 FROM orbit_members other
               JOIN orbit_blocks b ON
                 (b.actor=$1 AND b.target=other.account_id) OR
                 (b.target=$1 AND b.actor=other.account_id)
               WHERE other.room_id=r.id AND other.active
                 AND other.account_id<>$1))
         ),
         last_msg AS (
           SELECT DISTINCT ON (e.room_id) e.room_id, e.id, e.seq,
                  e.sender, e.envelope, e.created_at
           FROM orbit_events e JOIN mine ON mine.id=e.room_id
           WHERE e.kind='message' AND e.seq > mine.joined_after
             AND NOT EXISTS (SELECT 1 FROM orbit_events d
               WHERE d.room_id=e.room_id AND d.kind='delete'
                 AND d.target=e.id)
             AND NOT EXISTS (SELECT 1 FROM orbit_blocks b
               WHERE (b.actor=$1 AND b.target=e.sender)
                  OR (b.target=$1 AND b.actor=e.sender))
           ORDER BY e.room_id, e.seq DESC
         )
         SELECT mine.id AS room, mine.kind, mine.owner,
                mine.revision AS rev, mine.last_seq AS seq,
                mine.joined_after AS floor,
                ARRAY(SELECT member.account_id FROM orbit_members member
                      WHERE member.room_id=mine.id AND member.active
                      ORDER BY member.account_id) AS members,
                (SELECT COUNT(*)::int FROM orbit_events e
                  WHERE e.room_id=mine.id AND e.kind='message'
                    AND e.sender<>$1
                    AND e.seq > GREATEST(mine.joined_after, mine.read_through)
                    AND NOT EXISTS (SELECT 1 FROM orbit_events d
                      WHERE d.room_id=e.room_id AND d.kind='delete'
                        AND d.target=e.id)) AS unread,
                lm.id AS last_id, lm.seq AS last_seq_msg,
                lm.sender AS last_sender, lm.envelope AS last_envelope,
                lm.created_at AS last_at,
                COALESCE(p.pinned,false) AS pinned,
                COALESCE(p.archived,false) AS archived,
                p.mute_until
         FROM mine
         LEFT JOIN last_msg lm ON lm.room_id=mine.id
         LEFT JOIN orbit_chat_prefs p ON p.account_id=$1 AND p.room_id=mine.id
         WHERE ($2::timestamptz IS NULL AND $3::uuid IS NULL)
            OR (lm.created_at, mine.id) < ($2::timestamptz, $3::uuid)
            OR (lm.created_at IS NULL AND $2::timestamptz IS NOT NULL)
            OR (lm.created_at IS NULL AND $2::timestamptz IS NULL
                AND mine.id < $3::uuid)
         ORDER BY lm.created_at DESC NULLS LAST, mine.id DESC
         LIMIT $4`,
        [principal.accountId, cursor?.at ?? null, cursor?.room ?? null,
         limit + 1],
      );
      const page = rows.slice(0, limit);
      return {
        rooms: page.map((row) => ({
          room: row.room,
          kind: row.kind,
          owner: row.owner,
          rev: row.revision ?? row.rev,
          seq: row.seq,
          floor: row.floor,
          members: row.members,
          unread: row.unread,
          pinned: row.pinned,
          archived: row.archived,
          muteUntil: row.mute_until,
          lastMessage: row.last_id ? {
            id: row.last_id,
            seq: row.last_seq_msg,
            sender: row.last_sender,
            envelope: row.last_envelope,
            at: row.last_at,
          } : null,
        })),
        nextCursor: rows.length > limit
          ? encodeCursor(page.at(-1))
          : null,
      };
    });
  }
  // CP2 incremental sync across rooms with bounded long-poll.
  async function syncAll(access, data = {}) {
    check(deliveryApi, "unavailable");
    check(data && typeof data === "object" && !Array.isArray(data));
    const cursors = data.cursors ?? {};
    check(cursors && typeof cursors === "object" && !Array.isArray(cursors) &&
      Object.keys(cursors).length <= 100);
    const limit = data.limit ?? 50;
    check(Number.isInteger(limit) && limit >= 1 && limit <= 100);
    const waitMs = data.waitMs ?? 0;
    check(Number.isInteger(waitMs) && waitMs >= 0 && waitMs <= 25000);
    for (const [room, after] of Object.entries(cursors)) {
      check(/^[a-f0-9-]{36}$/.test(room) &&
        Number.isInteger(after) && after >= 0);
    }
    const deadline = Date.now() + waitMs;
    for (;;) {
      const rooms = {};
      let anyEvents = false;
      for (const [room, after] of Object.entries(cursors)) {
        try {
          const page = await deliveryApi.sync(access, { room, after, limit });
          rooms[room] = page;
          if (page.events.length) anyEvents = true;
        } catch (error) {
          rooms[room] = {
            error: error instanceof NetworkFailure ? error.code : "internal_error",
          };
        }
      }
      if (anyEvents || Date.now() >= deadline) {
        return { rooms, waitedMs: waitMs - Math.max(0, deadline - Date.now()) };
      }
      await sleep(Math.min(500, deadline - Date.now()));
    }
  }
  return { summary, syncAll };
}
