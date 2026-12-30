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
  // B57-C: database.transaction was re-read per op, so
  // swapping it after wiring retargeted every op (verified
  // EVIL; sessions passes a frozen facade, direct
  // construction must pin too -- delivery/invisible-call
  // parity), and shapeless database/resolve crashed raw.
  // Pin transaction (intrinsic bind) + resolve exactly
  // once; shapeless wiring refuses pinned.
  let pinnedTx = null;
  try {
    // B63-C: array/function database pinned its
    // transaction; plain-object database only.
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  const resolveFn = typeof resolve === "function" ? resolve : null;
  const transact = (fn) => {
    check(pinnedTx !== null, "unavailable");
    check(resolveFn !== null, "sign_in");
    return pinnedTx(fn);
  };
  // B57-C: deliveryApi.sync was re-read per room, so
  // swapping it after wiring fabricated sync pages
  // (verified EVIL); pin it (intrinsic bind) exactly once.
  // A throwing / non-function nowFn crashed syncAll raw:
  // normalize to NaN so the finite-clock guard refuses.
  // A non-function sleep refuses when a wait is needed
  // instead of busy-looping.
  let pinnedSync = null;
  try {
    // B63-C: array/function deliveryApi pinned sync.
    const sync = deliveryApi &&
      typeof deliveryApi === "object" &&
      !Array.isArray(deliveryApi)
      ? deliveryApi.sync : null;
    if (typeof sync === "function")
      pinnedSync = Function.prototype.bind.call(sync, deliveryApi);
  } catch { pinnedSync = null; }
  const nowFnFn = () => {
    try { return typeof nowFn === "function" ? nowFn() : NaN; }
    catch { return NaN; }
  };
  const sleepFn = typeof sleep === "function" ? sleep : null;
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
    return transact(async (db) => {
      const principal = await resolveFn(db, access);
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
           WHERE e.kind IN ('message','interactive') AND e.seq > mine.joined_after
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
                  WHERE e.room_id=mine.id AND e.kind IN ('message','interactive')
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
      // B36-C BF2: BA4 bounded syncAll's adapter page, but
      // summary trusted rows verbatim -- more than limit+1
      // rows, an unbounded members list, a huge envelope or
      // a shapeless unread count rode whole to the client,
      // defeating the limit bound. Real rows are the SQL
      // shapes above (rooms <=32 members, envelope <=16384);
      // anything else is a broken adapter, fail visibly.
      const intOk = (v) => Number.isSafeInteger(v) && v >= 0;
      const stampOk = (v) => v === null ||
        (v instanceof Date && Number.isFinite(+v)) ||
        (typeof v === "string" && v.length <= 64);
      const rowOk = (row) => row && typeof row === "object" &&
        !Array.isArray(row) && uuid(row.room) &&
        ["direct", "group"].includes(row.kind) &&
        (row.owner === null || uuid(row.owner)) &&
        intOk(row.rev) && intOk(row.seq) && intOk(row.floor) &&
        Array.isArray(row.members) && row.members.length <= 32 &&
        row.members.every(uuid) && intOk(row.unread) &&
        typeof row.pinned === "boolean" &&
        typeof row.archived === "boolean" && stampOk(row.mute_until) &&
        (row.last_id === null ||
          (uuid(row.last_id) && intOk(row.last_seq_msg) &&
           uuid(row.last_sender) &&
           typeof row.last_envelope === "string" &&
           row.last_envelope.length >= 1 &&
           row.last_envelope.length <= 16384 &&
           stampOk(row.last_at) &&
           (row.last_cursor_at === null ||
            validAt(row.last_cursor_at))));
      check(Array.isArray(rows) && rows.length <= limit + 1 &&
        rows.every(rowOk), "unavailable");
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
    check(pinnedSync !== null, "unavailable");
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
    const start=nowFnFn(), deadline=start+waitMs;
    // B3-B: a non-finite clock made deadline/remaining NaN, so
    // the long-poll loop never exited (sleep(NaN) returns at
    // once: a busy loop holding a poll slot and hammering sync
    // transactions, verified). Fail closed like the other
    // clock guards; a clock that breaks mid-poll also exits.
    check(Number.isFinite(start) && Number.isFinite(deadline),
      "unavailable");
    let pollKey = null;
    try {
    for (;;) {
      // Authenticate regardless of room count. Never return a partial success
      // or cached room data if the session expires/revokes mid-poll.
      const principal = await transact(db=>resolveFn(db,access));
      if (waitMs > 0 && pollKey === null) {
        pollKey = principal.accountId;
        check((activePolls.get(pollKey) ?? 0) < 2, "rate_limited");
        activePolls.set(pollKey, (activePolls.get(pollKey) ?? 0) + 1);
      }
      const rooms = {};
      let ready = entries.length===0;
      for (const [room, after] of entries) {
        try {
          const page = await pinnedSync(access, { room, after, limit });
          // B11-B AG6: the adapter page was trusted verbatim, so
          // a page with more events than the requested limit
          // defeated the entries*limit <= 200 response bound
          // (verified 5,000 events returned at limit 50) and a
          // non-array events value was handed to the client
          // as-is. A malformed page is a per-room internal
          // error (wakes the caller), never a partial success.
          // B22-B AR5: AG6 capped events, but the page object
          // itself was handed to the client verbatim, so a huge
          // extra field or a 5,000-entry receipts list defeated
          // the entries*limit response bound just the same.
          // Receipts are per active member (<=32); only the
          // known page fields are copied through.
          // B31-B BA4: AR5 copied only known page fields, but
          // each event/receipt object and the rev/floor/next
          // scalars still rode verbatim, so one bloated event
          // defeated the response bound just the same. Copy
          // only the known event/receipt fields (delivery's
          // selectEvent + hidden stub; receipts accountId/
          // through), bound their shapes, and validate the
          // scalars; unknown fields drop like AR5's page blob.
          const intOk = (v) => Number.isSafeInteger(v) && v >= 0;
          const strOk = (v, max) => v === null ||
            (typeof v === "string" && v.length <= max);
          const eventOk = (e) => e && typeof e === "object" &&
            !Array.isArray(e) &&
            ["seq", "rev"].every((k) => !(k in e) || intOk(e[k])) &&
            ["id", "room", "sender", "deviceId", "clientId",
              "reply", "target"].every((k) =>
              !(k in e) || strOk(e[k], 128)) &&
            (!("envelope" in e) || strOk(e.envelope, 16384)) &&
            (!("kind" in e) || strOk(e.kind, 32)) &&
            // B40-B F14: reaction fields ride syncAll like sync,
            // bounded the same way (enum names, boolean only).
            (!("reaction" in e) || strOk(e.reaction, 32)) &&
            (!("reactionActive" in e) ||
              typeof e.reactionActive === "boolean") &&
            (!("at" in e) || e.at === null ||
              (typeof e.at === "string" && e.at.length <= 64) ||
              (e.at instanceof Date && Number.isFinite(+e.at)) ||
              Number.isFinite(e.at));
          const pick = (obj, keys) => Object.fromEntries(
            keys.filter((k) => k in obj).map((k) => [k, obj[k]]));
          if (!page || typeof page !== "object" || Array.isArray(page) ||
              !Array.isArray(page.events) ||
              page.events.length > limit ||
              page.events.some((e) => !eventOk(e)) ||
              ["rev", "floor", "next"].some((k) =>
                k in page && !intOk(page[k])) ||
              ("more" in page && typeof page.more !== "boolean") ||
              (page.receipts !== undefined &&
                (!Array.isArray(page.receipts) ||
                 page.receipts.length > 32 ||
                 page.receipts.some((r) => !r ||
                   typeof r !== "object" || Array.isArray(r) ||
                   ("accountId" in r && !strOk(r.accountId, 128)) ||
                   ("through" in r && !intOk(r.through)))))) {
            rooms[room] = { error: "internal_error" };
            ready = true;
            continue;
          }
          rooms[room] = {
            ...pick(page, ["rev", "floor", "next", "more"]),
            events: page.events.map((e) => pick(e,
              ["id", "room", "seq", "rev", "sender", "deviceId",
                "clientId", "envelope", "reply", "kind", "target",
                "reaction", "reactionActive", "at"])),
            ...(page.receipts !== undefined ? {
              receipts: page.receipts.map((r) =>
                pick(r, ["accountId", "through"])),
            } : {}),
          };
          // Keep the AR5 field order/shape for sane pages.
          rooms[room] = Object.fromEntries(
            ["rev", "floor", "events", "next", "receipts", "more"]
              .filter((k) => k in rooms[room])
              .map((k) => [k, rooms[room][k]]));
          if (page.events.length) ready = true;
        } catch (error) {
          if (error instanceof NetworkFailure && error.code==="sign_in") throw error;
          rooms[room] = {
            error: error instanceof NetworkFailure ? error.code : "internal_error",
          };
          ready=true; // removed or invalid rooms should wake a caller promptly
        }
      }
      const remaining=deadline-nowFnFn();
      check(Number.isFinite(remaining), "unavailable");
      // B18-B AN5: a start stamped while the clock was stepped
      // forward, then corrected, made remaining ~the step size,
      // so the poll slept/re-synced in 2 s steps toward a
      // deadline years out, holding its poll slot (Y4 bounded
      // only the NaN arm). Remaining beyond the requested wait
      // (+5 s skew for a small backward step) is a broken
      // clock: fail closed like the NaN arm.
      if (!ready && waitMs > 0 && remaining > 0)
        check(remaining <= waitMs + 5000, "unavailable");
      if (ready || remaining<=0) {
        await transact(db=>resolveFn(db,access));
        return { rooms, waitedMs: Math.max(0,nowFnFn()-start) };
      }
      check(sleepFn !== null, "unavailable");
      await sleepFn(Math.min(2000,remaining));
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
