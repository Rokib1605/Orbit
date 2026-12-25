// CP03 multi-room inbox summaries. Single coherent statement:
// last visible message metadata, unread counts, member lists,
// cursor pagination ordered by last activity. Historical visibility
// (join floor), deleted messages and the shared-group block policy are respected;
// envelope stays opaque.
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};

const encodeCursor = (row) => Buffer.from(JSON.stringify({
  at: row.last_cursor_at ?? null,
  room: row.room,
})).toString("base64url");

const uuid = v => typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const fields = (data, allowed) => check(data && typeof data === "object" && !Array.isArray(data) && Object.keys(data).every(k => allowed.includes(k)));
const validAt = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(v) && !v.startsWith("0000") && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,19)===v.slice(0,19);
function decodeCursor(cursor) {
  if (cursor === undefined || cursor === null) return null;
  check(typeof cursor === "string" && cursor.length <= 256 && /^[A-Za-z0-9_-]+$/.test(cursor));
  try {
    const bytes=Buffer.from(cursor,"base64url");
    check(bytes.toString("base64url")===cursor);
    const parsed = JSON.parse(bytes.toString());
    fields(parsed,["at","room"]);
    check(uuid(parsed.room) && (parsed.at === null || validAt(parsed.at)));
    return parsed;
  } catch (error) {
    if (error instanceof NetworkFailure) throw error;
    throw new NetworkFailure("invalid_request");
  }
}

export function inbox(database, resolve, deliveryApi = null,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), nowFn = Date.now) {
  // B-F2: concurrent long-polls per account are capped in-process.
  // With the 2s re-check interval below, one poll costs at most
  // ~13 sync rounds (was ~50 at 500ms) and an account can hold at
  // most 2, bounding sync transactions per device per minute.
  const activePolls = new Map();
  async function summary(access, data = {}) {
    fields(data,["limit","cursor"]);
    const limit = data.limit === undefined ? 20 : data.limit;
    check(Number.isInteger(limit) && limit >= 1 && limit <= 50);
    const cursor = decodeCursor(data.cursor);
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const { rows } = await db.query(
        `WITH mine AS (
           SELECT r.id, r.kind, r.owner, r.revision, r.last_seq,
                  m.joined_after,
                  GREATEST(pr.through,rc.through,m.joined_after) AS read_through
           FROM orbit_rooms r
           JOIN orbit_members m ON m.room_id=r.id
             AND m.account_id=$1 AND m.active
           LEFT JOIN orbit_receipts rc ON rc.room_id=r.id
             AND rc.account_id=$1
           LEFT JOIN orbit_private_reads pr ON pr.room_id=r.id
             AND pr.account_id=$1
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
                  e.sender, COALESCE((SELECT edit.envelope FROM orbit_events edit
                    WHERE edit.room_id=e.room_id AND edit.target=e.id AND edit.kind='edit'
                    ORDER BY edit.seq DESC LIMIT 1),e.envelope) AS envelope, e.created_at
           FROM orbit_events e JOIN mine ON mine.id=e.room_id
           WHERE e.kind='message' AND e.seq > mine.joined_after
             AND NOT EXISTS (SELECT 1 FROM orbit_events d
               WHERE d.room_id=e.room_id AND d.kind='delete'
                 AND d.target=e.id)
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
                to_char(lm.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS last_cursor_at,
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
    fields(data,["cursors","limit","waitMs"]);
    const cursors = data.cursors ?? {};
    check(cursors && typeof cursors === "object" && !Array.isArray(cursors));
    const entries=Object.entries(cursors);
    const limit = data.limit ?? 50;
    // Bound response size and polling work even for an authenticated client.
    check(Number.isInteger(limit) && limit >= 1 && limit <= 100 &&
      entries.length <= 20 && entries.length*limit <= 200);
    const waitMs = data.waitMs ?? 0;
    check(Number.isInteger(waitMs) && waitMs >= 0 && waitMs <= 25000);
    for (const [room, after] of entries)
      check(uuid(room) && Number.isInteger(after) && after >= 0 && after <= 2147483647);
    const start=nowFn(), deadline=start+waitMs;
    let pollKey = null;
    try {
    for (;;) {
      // Authenticate regardless of room count. Never return a partial success
      // or cached room data if the session expires/revokes mid-poll.
      const principal = await database.transaction(db=>resolve(db,access));
      if (waitMs > 0 && pollKey === null) {
        pollKey = principal.accountId;
        check((activePolls.get(pollKey) ?? 0) < 2, "rate_limited");
        activePolls.set(pollKey, (activePolls.get(pollKey) ?? 0) + 1);
      }
      const rooms = {};
      let ready = entries.length===0;
      for (const [room, after] of entries) {
        try {
          const page = await deliveryApi.sync(access, { room, after, limit });
          rooms[room] = page;
          if (page.events.length) ready = true;
        } catch (error) {
          if (error instanceof NetworkFailure && error.code==="sign_in") throw error;
          rooms[room] = {
            error: error instanceof NetworkFailure ? error.code : "internal_error",
          };
          ready=true; // removed or invalid rooms should wake a caller promptly
        }
      }
      const remaining=deadline-nowFn();
      if (ready || remaining<=0) {
        await database.transaction(db=>resolve(db,access));
        return { rooms, waitedMs: Math.max(0,nowFn()-start) };
      }
      await sleep(Math.min(2000,remaining));
    }
    } finally {
      if (pollKey !== null) {
        const n = (activePolls.get(pollKey) ?? 1) - 1;
        if (n <= 0) activePolls.delete(pollKey);
        else activePolls.set(pollKey, n);
      }
    }
  }

  return { summary, syncAll };
}
