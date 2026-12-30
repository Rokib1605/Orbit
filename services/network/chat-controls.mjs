// B07 chat controls sync prototype (isolated, synthetic until gates).
// Synced per account: pin, archive, mute-until, read-receipt
// preference, saved-message bookmarks. Drafts are local-only.
// Optimistic versioning prevents multi-device overwrite races.
import { NetworkFailure } from "./delivery.mjs";
import { MAX_AHEAD_366D_MS, parseIsoInstantMs,
  parseIsoWithOffsetMs } from "./time.mjs";

// muteUntil tri-state (unchanged semantics, INT-next9-A grammar):
//   undefined -> { kind: "absent" }  no change to the stored mute
//   null      -> { kind: "unmute" }  clears the mute (only way to)
//   string    -> { kind: "mute", ms } ISO-8601 with offset only
//                (shared time.mjs grammar), strictly future and
//                <= now + 366 days; a past instant is rejected,
//                never treated as an unmute or stored expired.
// Anything else (epoch number, offset-less/date-only string,
// rollover date, array, boolean, ...) -> null, which the caller
// maps to the existing invalid_request.
export function parseMuteUntil(value, nowMs) {
  if (value === undefined) return { kind: "absent" };
  if (value === null) return { kind: "unmute" };
  const ms = parseIsoWithOffsetMs(value, nowMs, MAX_AHEAD_366D_MS);
  return ms === null ? null : { kind: "mute", ms };
}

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
  // B57-C: a throwing / non-function clock crashed ops
  // raw; normalize to NaN so the existing finite-clock
  // guards fail closed.
  const clockFn = () => {
    try { return typeof clock === "function" ? clock() : NaN; }
    catch { return NaN; }
  };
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
    let muteMs = null;
    const setNow = clockFn();
    if (data.muteUntil !== undefined) {
      // B14-B AJ2: grammar/calendar/offset only here. The
      // future window used to run before the transaction, so
      // an exact lost-response retry arriving after muteUntil
      // failed invalid_request and the AH6 no-op replay below
      // could never run (the AI1 mirror). The window now
      // applies inside, after membership + the no-op check,
      // to a genuinely state-changing mute only. Absent is
      // handled by the guard above; null is unmute.
      if (data.muteUntil === null) fields.muteUntil = null;
      else {
        muteMs = parseIsoInstantMs(data.muteUntil);
        check(muteMs !== null);
        fields.muteUntil = new Date(muteMs);
      }
    }
    check(Object.keys(fields).length > 0);
    check(data.expectedVersion === undefined ||
      (Number.isInteger(data.expectedVersion) && data.expectedVersion >= 0));
    return transact(async (db) => {
      const principal = await resolveFn(db, access);
      await member(db, principal, data.room);
      const existing = await one(
        db,
        "SELECT * FROM orbit_chat_prefs WHERE account_id=$1 AND room_id=$2 FOR UPDATE",
        [principal.accountId, data.room],
      );
      const currentVersion = existing?.version ?? 0;
      const next = {
        pinned: fields.pinned ?? existing?.pinned ?? false,
        archived: fields.archived ?? existing?.archived ?? false,
        muteUntil: "muteUntil" in fields
          ? fields.muteUntil
          : existing?.mute_until ?? null,
        readReceipts: fields.readReceipts ?? existing?.read_receipts ?? true,
      };
      // B12-B AH6: a set that changes nothing still bumped
      // the version, and a lost-response retry carrying the
      // original expectedVersion then failed id_conflict
      // even though the desired state was already stored
      // (verified: set pinned expectedVersion 0 -> v1, exact
      // retry id_conflict, bare no-op set -> v2, breaking
      // every other device's expectedVersion). A no-op set
      // is an idempotent replay: return the stored row
      // unchanged, whatever expectedVersion it carried. A
      // set that would change state still enforces
      // expectedVersion exactly as before.
      // B29-B AY3: AH6's no-op replay required an existing
      // row, so a first set equal to the implicit defaults
      // inserted version 1 -- and the next device's first real
      // change carrying expectedVersion 0 then id_conflicted
      // although nothing had ever changed. A fresh default set
      // is the same no-op: return the default view at
      // version 0 and store nothing.
      if (!existing && !next.pinned && !next.archived &&
          next.muteUntil === null && next.readReceipts)
        return { room: data.room, pinned: false, archived: false,
          muteUntil: null, readReceipts: true, version: 0 };
      if (existing &&
          next.pinned === existing.pinned &&
          next.archived === existing.archived &&
          next.readReceipts === existing.read_receipts &&
          (next.muteUntil === null
            ? existing.mute_until === null
            : existing.mute_until !== null &&
              +next.muteUntil === +existing.mute_until))
        return view(existing);
      // AJ2: a state-changing mute must still be strictly
      // future and within the 366-day horizon, against the
      // single clock read taken above.
      if (muteMs !== null)
        check(muteMs > setNow && muteMs <= setNow + MAX_AHEAD_366D_MS);
      if (data.expectedVersion !== undefined &&
          data.expectedVersion !== currentVersion) {
        throw new NetworkFailure("id_conflict");
      }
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
    return transact(async (db) => {
      const principal = await resolveFn(db, access);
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
    return transact(async (db) => {
      const principal = await resolveFn(db, access);
      // B5-B AA2: unsave must not require current membership.
      // The 1000 cap counts every saved row, but a bookmark in a
      // room the account was removed from (or that closed) was
      // hidden from savedList AND un-unsavable (member check),
      // so inaccessible rows permanently consumed cap slots
      // (verified). Deleting one's own bookmark row needs no
      // room access; it can only lower the count.
      if (!data.saved) {
        await db.query(
          "DELETE FROM orbit_saved_messages WHERE account_id=$1 AND event_id=$2",
          [principal.accountId, data.eventId],
        );
        return { eventId: data.eventId, saved: false };
      }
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
        // B3-B: saved bookmarks were uncapped (verified 1001st
        // save accepted; savedList only ever returns 200, so
        // rows past any cap are pure storage growth at
        // saved_set's 60/min). Cap at 1000 per account, exact
        // under a per-account advisory lock (namespace
        // 246187112, new; taken after the room lock in member(),
        // and no other path takes 112, so no lock cycle).
        // Re-saving an already-saved event stays idempotent
        // at cap.
        await db.query(
          "SELECT pg_advisory_xact_lock(246187112, hashtext($1))",
          [principal.accountId]);
        const already = await one(db,
          `SELECT 1 FROM orbit_saved_messages
           WHERE account_id=$1 AND event_id=$2`,
          [principal.accountId, data.eventId]);
        if (!already) {
          const { n } = await one(db,
            `SELECT count(*)::int AS n FROM orbit_saved_messages
             WHERE account_id=$1`, [principal.accountId]);
          check(n < 1000, "rate_limited");
        }
        await db.query(
          `INSERT INTO orbit_saved_messages(account_id,room_id,event_id)
           VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
          [principal.accountId, data.room, data.eventId],
        );
      }
      return { eventId: data.eventId, saved: true };
    });
  }

  // B28-B AX5: LIMIT was 200 while save() caps at 1000, so
  // saved messages past the newest 200 were unreachable through
  // the API (no cursor). Return up to the save cap; the response
  // stays bounded by that same cap.
  async function savedList(access) {
    return transact(async (db) => {
      const principal = await resolveFn(db, access);
      const { rows } = await db.query(
        `SELECT s.room_id AS room, s.event_id AS "eventId", s.saved_at AS "savedAt"
         FROM orbit_saved_messages s
         JOIN orbit_members m ON m.room_id=s.room_id
           AND m.account_id=s.account_id AND m.active
         JOIN orbit_rooms r ON r.id=s.room_id AND NOT r.closed
         JOIN orbit_events e ON e.room_id=s.room_id AND e.id=s.event_id
         WHERE s.account_id=$1 AND e.seq > m.joined_after AND e.kind='message'
           AND NOT EXISTS (SELECT 1 FROM orbit_events d
             WHERE d.room_id=e.room_id AND d.target=e.id AND d.kind='delete') ORDER BY s.saved_at DESC LIMIT 1000`,
        [principal.accountId],
      );
      return rows;
    });
  }

  return { set, list, save, savedList };
}
