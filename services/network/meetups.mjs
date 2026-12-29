// MB18 meetups: create/list/RSVP/cancel for group rooms.
// Location privacy: only active room members can read a meetup,
// so location never leaks to non-members.
import { randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";
import { MAX_AHEAD_366D_MS, parseIsoInstantMs } from "./time.mjs";
import { syncMeetupReminders } from "./reminders.mjs";
import { recordDigestChange } from "./since-left.mjs";

const uuid = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
// B26-B AV6: only the trimmed length was bounded, so a title of
// one character plus 100k spaces passed the 120/200 caps and
// reached the transaction. Bound the raw string too (small
// padding allowance; the stored value is trimmed as before).
const text = (v, max) => v === undefined || v === null ||
  (typeof v === "string" && v.isWellFormed() &&
   !/[\u0000-\u001f\u007f\p{Cf}]/u.test(v) &&
   [...v].length <= max + 32 &&
   [...v.trim()].length >= 1 && [...v.trim()].length <= max);

// B1-A: remindersEnabled is exact-true only (sessions passes the
// f26_reminders && b05 flag result; default off). When on, create /
// RSVP / cancel sync reminder jobs inside the same transaction.
export function meetups(database, resolve, clock = Date.now,
  options = {}) {
  // B57-C: options were destructured in the signature,
  // so a throwing getter / null crashed construction
  // raw. Snapshot each field exactly once; unreadable
  // or shapeless options keep every feature off.
  let remindersEnabled = false;
  let digestEnabled = false;
  let coverEnabled = false;
  try {
    if (options && typeof options === "object" &&
        !Array.isArray(options)) {
      remindersEnabled = options.remindersEnabled === true;
      digestEnabled = options.digestEnabled === true;
      coverEnabled = options.coverEnabled === true;
    }
  } catch {
    remindersEnabled = false;
    digestEnabled = false;
    coverEnabled = false;
  }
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
  // B10-B AF2: startsAt is capped at create to now+366 d, but a
  // meetup created while the clock was stepped forward stayed
  // listed / RSVP-able (and burned an upcoming-cap slot, and
  // enqueued reminder jobs) for years after correction
  // (verified +10 y). Remaining life beyond the whole cap
  // (+60 s skew) is a broken clock: unlisted, un-RSVP-able and
  // excluded from the cap. Cancel stays available to the
  // creator/owner as the cleanup path.
  const MAX_AHEAD_MS = MAX_AHEAD_366D_MS + 60_000;
  const boundDate = () => {
    const now = clockFn();
    check(Number.isFinite(now), "unavailable");
    return new Date(now + MAX_AHEAD_MS);
  };
  const syncReminders = async (db, meetupId) => {
    if (remindersEnabled === true)
      await syncMeetupReminders(db, meetupId, clockFn());
  };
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
  // B29-B AY1: list() computes going/myRsvp with subqueries,
  // but the create-replay and cancel paths returned view() of
  // a bare meetup row, where those columns do not exist -- so
  // the defaults fabricated going:0 / myRsvp:null even with
  // stored RSVPs (verified replay/cancel after two RSVPs).
  // Enrich existing-row views with the same counts list uses.
  const viewOf = async (db, row, accountId) => {
    const counts = await one(db,
      `SELECT
         (SELECT count(*) FROM orbit_meetup_rsvps r
           JOIN orbit_members am ON am.room_id=$2
             AND am.account_id=r.account_id AND am.active
           WHERE r.meetup_id=$1 AND r.going) AS going,
         (SELECT going FROM orbit_meetup_rsvps r
           WHERE r.meetup_id=$1 AND r.account_id=$3) AS my_rsvp`,
      [row.id, row.room_id, accountId]);
    return view({ ...row, going: counts.going, my_rsvp: counts.my_rsvp });
  };

  async function create(access, data) {
    check(data && uuid(data.room) && text(data.title, 120) &&
      text(data.location, 200) &&
      (data.clientId === undefined || uuid(data.clientId)) &&
      Object.keys(data).every(k =>
        ["room","startsAt","title","location","clientId"].includes(k)));
    // Shared house grammar (time.mjs, INT-next9-A), same
    // pre-transaction position / invalid_request / window as the
    // former inline B-F4 checks, one clock() read. Two deliberate
    // deltas vs the old inline regex: fractional digits widen
    // 1-3 -> 1-6 (Dart microseconds, truncate to ms) and
    // nonexistent offsets (|offset| > 14:00) now reject instead
    // of parsing to a definite but non-real-world instant.
    // B13-B AI1: grammar only here (see scheduled.mjs); the
    // future window is enforced after the clientId replay
    // lookup below, so an exact retry after startsAt returns
    // the existing meetup instead of invalid_request.
    const startsAtMs = parseIsoInstantMs(data.startsAt);
    check(startsAtMs !== null);
    const startsAt = new Date(startsAtMs);
    return transact(async (db) => {
      const principal = await resolveFn(db, access);
      const room = await member(db, principal, data.room);
      check(room.kind === "group", "unavailable");
      // AUTONOMOUS-NEXT2-A adversarial: the clientId existence
      // check and the per-room cap count below were not
      // serialized (room FOR SHARE does not block other
      // creators), so concurrent creates both saw 49/50 and
      // inserted past the cap, and concurrent same-clientId
      // retries hit the unique index as a raw 23505 instead of
      // the idempotent replay (polls got this lock in REV-07A;
      // meetups missed it). Serialize creators per creator
      // (clientId uniqueness is per creator, across rooms) then
      // per room (cap), always in that order. Namespace
      // 246187111 is new (101-109 in use, 110 cleanup).
      // Lock order: resolve -> room FOR SHARE -> 111 creator
      // -> 111 room. RSVP/cancel take meetup FOR UPDATE then
      // room FOR SHARE and never take 111, and create inserts a
      // brand-new row, so no cycle forms.
      await db.query(
        "SELECT pg_advisory_xact_lock(246187111, hashtext($1))",
        [principal.accountId]);
      await db.query(
        "SELECT pg_advisory_xact_lock(246187111, hashtext($1))",
        [data.room]);
      // B-F4: idempotent create on clientId; per-room upcoming cap.
      if (data.clientId) {
        const existing = await one(db,
          `SELECT * FROM orbit_meetups
           WHERE created_by=$1 AND client_id=$2`,
          [principal.accountId, data.clientId]);
        if (existing) {
          // B30-B AZ1: title/location were not NFC-normalized
          // (poll options were), so a canonically-equivalent
          // retry id_conflicted. Compare normalized both sides
          // so pre-fix stored rows replay too.
          const norm = (v) => v?.trim().normalize("NFC") ?? null;
          check(existing.room_id === data.room &&
            +existing.starts_at === startsAt.getTime() &&
            norm(existing.title) === norm(data.title) &&
            norm(existing.location) === norm(data.location),
            "id_conflict");
          // Idempotent replay also re-syncs (revives nothing for a
          // cancelled meetup; dedupes for a live one).
          await syncReminders(db, existing.id);
          return viewOf(db, existing, principal.accountId);
        }
      }
      check(startsAtMs > clockFn() &&
        startsAtMs <= clockFn() + MAX_AHEAD_366D_MS);
      // B2-B W3: current-revision only (see polls.mjs) --
      // retired upcoming meetups are unlistable/un-RSVP-able and
      // counting them blocked creation until they started
      // (up to 366 days).
      const { n } = await one(db,
        `SELECT count(*)::int AS n FROM orbit_meetups
         WHERE room_id=$1 AND revision=$3
           AND cancelled_at IS NULL AND starts_at>$2
           AND starts_at<=$4`,
        [data.room, new Date(clockFn()), room.revision, boundDate()]);
      check(n < 50, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_meetups(id,room_id,starts_at,created_by,title,location,revision,client_id)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [randomUUID(), data.room, startsAt, principal.accountId,
         data.title?.trim().normalize("NFC") ?? null,
         data.location?.trim().normalize("NFC") ?? null,
         room.revision, data.clientId ?? null]);
      await syncReminders(db, row.id);
      // B44-B F30: confirmed change, same transaction, only
      // on a genuinely new meetup (replay above writes none).
      if (digestEnabled === true)
        await recordDigestChange(db, { room: row.room_id,
          actor: principal.accountId, subject: row.id,
          kind: "meetup_created", revision: row.revision });
      return view(row);
    });
  }

  async function list(access, data) {
    check(data && uuid(data.room));
    return transact(async (db) => {
      const principal = await resolveFn(db, access);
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
           AND m.starts_at <= $5
         ORDER BY m.starts_at LIMIT 100`,
        [data.room, principal.accountId, new Date(clockFn()), room.revision,
         boundDate()]);
      return rows.map(view);
    });
  }

  async function rsvp(access, data) {
    check(data && uuid(data.id) && typeof data.going === "boolean");
    return transact(async (db) => {
      const principal = await resolveFn(db, access);
      // B17-B AM3: rsvp/cancel never checked the clock was
      // finite (list/create already fail closed via
      // boundDate/window) -- with a NaN clock every comparison
      // below was false, so a late/cancelled RSVP inserted and
      // cancel stamped an Invalid Date. Fail closed like polls
      // AB6, before any mutation.
      check(Number.isFinite(clockFn()), "unavailable");
      const meetup = await one(db,
        "SELECT room_id,cancelled_at,starts_at,revision FROM orbit_meetups WHERE id=$1 FOR UPDATE",
        [data.id]);
      check(meetup, "unavailable");
      const room = await member(db, principal, meetup.room_id);
      check(meetup.revision === room.revision, "unavailable");
      // B15-B AK2: RSVP was not desired-state -- an exact
      // lost-response retry arriving after the meetup started
      // (or after a cancel) failed unavailable although that
      // RSVP was already stored. Repeating the stored value
      // returns it unchanged (no reminder re-sync: nothing
      // changed); changing it, or a first RSVP late, still
      // fails unavailable. Future-dated meetups (AF2 broken
      // clock) never replay.
      const rsvpNow = clockFn();
      if (meetup.cancelled_at || +meetup.starts_at <= rsvpNow ||
          +meetup.starts_at - rsvpNow > MAX_AHEAD_MS) {
        if (+meetup.starts_at - rsvpNow <= MAX_AHEAD_MS) {
          const mine = await one(db,
            "SELECT going FROM orbit_meetup_rsvps WHERE meetup_id=$1 AND account_id=$2",
            [data.id, principal.accountId]);
          if (mine && mine.going === data.going)
            return { id: data.id, going: data.going };
        }
        check(false, "unavailable");
      }
      await db.query(
        `INSERT INTO orbit_meetup_rsvps(meetup_id,account_id,going)
         VALUES($1,$2,$3) ON CONFLICT(meetup_id,account_id)
         DO UPDATE SET going=$3,updated_at=clock_timestamp()`,
        [data.id, principal.accountId, data.going]);
      // going=true enqueues 30/10m jobs; going=false invalidates.
      await syncReminders(db, data.id);
      return { id: data.id, going: data.going };
    });
  }

  async function cancel(access, data) {
    check(data && uuid(data.id));
    return transact(async (db) => {
      const principal = await resolveFn(db, access);
      check(Number.isFinite(clockFn()), "unavailable"); // AM3
      const meetup = await one(db,
        "SELECT * FROM orbit_meetups WHERE id=$1 FOR UPDATE",
        [data.id]);
      check(meetup, "unavailable");
      const room = await member(db, principal, meetup.room_id);
      // B5-B AA1: cancel was the one meetup op without the
      // roster-revision check list/rsvp enforce, so a member who
      // joined (and became owner) after creation could cancel a
      // retired meetup and read its plaintext title/location in
      // the returned view -- exactly what revision retirement
      // exists to hide from later joiners (verified). Retired
      // meetups need no cancel: the cap counts current-revision
      // only and reminder validation skips retired revisions.
      // B17-B AM5: but an exact lost-response retry by the
      // CREATOR of an already-cancelled meetup also died at
      // that check after a roster move, indistinguishable from
      // a refused cancel. Already-cancelled + creator is the
      // desired state: return the stored view unchanged (no
      // reminder re-sync, nothing changed). A non-creator
      // (incl. a later owner) and a never-cancelled retired
      // meetup keep the AA1 unavailable exactly.
      if (meetup.revision !== room.revision) {
        check(meetup.cancelled_at &&
          meetup.created_by === principal.accountId, "unavailable");
        return viewOf(db, meetup, principal.accountId);
      }
      // B45-B F32: an active, unexpired cover for THIS meetup
      // grants its coverer the cancel right for this meetup
      // only (exact-true wiring; flag off = no such right).
      // No room-owner/member/history rights come with cover.
      let coverRight = false;
      if (coverEnabled === true &&
          meetup.created_by !== principal.accountId &&
          room.owner !== principal.accountId)
        // B46-A BA46-2: a block either way between coverer
        // and cover owner after accept left the scoped cancel
        // right live; block ends the right (unblock restores).
        coverRight = !!(await one(db,
          `SELECT 1 FROM orbit_covers c
           WHERE c.meetup_id=$1 AND c.coverer=$2 AND c.state='active'
             AND c.revision=$3 AND c.expires_at > $4
             AND NOT EXISTS (SELECT 1 FROM orbit_blocks bl
               WHERE (bl.actor=c.owner AND bl.target=$2)
                  OR (bl.actor=$2 AND bl.target=c.owner))`,
          [data.id, principal.accountId, room.revision,
           new Date(clockFn())]));
      check(meetup.created_by === principal.accountId ||
        room.owner === principal.accountId || coverRight,
        "unavailable");
      const wasCancelled = meetup.cancelled_at !== null;
      const row = await one(db,
        `UPDATE orbit_meetups SET cancelled_at=COALESCE(cancelled_at,$2)
         WHERE id=$1 RETURNING *`, [data.id, new Date(clockFn())]);
      // B44-B F30: only the live->cancelled transition logs.
      if (digestEnabled === true && !wasCancelled)
        await recordDigestChange(db, { room: row.room_id,
          actor: principal.accountId, subject: row.id,
          kind: "meetup_cancelled", revision: row.revision });
      // Cancel invalidates pending+claimed jobs (reschedule is
      // cancel + create new, whose RSVP enqueues fresh jobs).
      await syncReminders(db, data.id);
      return viewOf(db, row, principal.accountId);
    });
  }

  return { create, list, rsvp, cancel };
}
