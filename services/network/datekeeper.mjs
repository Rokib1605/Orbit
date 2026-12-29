// B43-B F44 Date Keeper: owner-owned birthdays/anniversaries/
// custom dates, behind flag f44_date_keeper (default OFF in
// every mode incl. lab, staging synthetic-ack opt-in only,
// production/unknown forced off in flags.mjs + startup-refused
// in config.mjs). Contract: b5-c-contracts F44. 0/56 promoted.
//
// Nobody can set a date FOR another account: no target/account
// field exists in any shape, the owner is the session account.
// Visibility is per-date opt-in (default private); friends =
// current friends, rooms = active members of listed rooms the
// owner still belongs to; a block either way hides both ways.
// Year is optional and returned only to the owner; age is
// never computed or shown. Feb 29 is observed Feb 28 in
// non-leap years. Dates are server-readable plaintext metadata
// until P01 + P06 promotion -- never present as E2EE.
//
// Reminders: visibility is not reminder consent. A viewer
// (incl. the owner) opts in per date (date_remind_set); one
// content-free job per (date, viewer, occurrence year, lead
// days) at 09:00 in the viewer's timezone (Asia/Dhaka default,
// explicit per-account override, never inferred), quiet-hours
// deferral parity with F26 when a durable quiet window exists.
// Edit/delete/visibility-shrink invalidate pending jobs and
// prune opt-ins in the same transaction. No dispatch is wired
// (push provider absent, #7): jobs are durable intent only,
// and any future dispatcher must revalidate visibility/block
// at send time like validateReminderJob does for meetups.
import { randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";
import { deferForQuietHours } from "./reminders.mjs";

const uuid = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
// B44-A adversarial: validation read each field and the
// snapshot read it again, so a getter/Proxy returning a valid
// value first and a control-char label / out-of-enum lead /
// duplicate room / invalid timezone second bypassed validation
// (raw DB CHECK/PK errors, or a stored invalid timezone that
// poisoned every later list/schedule with a raw Intl error).
// Read every field exactly once into a plain snapshot, then
// validate only the snapshot (fairmeet B43-A parity); a
// throwing getter/Proxy is the pinned invalid_request.
const snap = (read) => {
  try { return read(); }
  catch (e) { if (e?.code) throw e; check(false); }
};
const exactKeys = (data, keys) => {
  check(data && typeof data === "object" && !Array.isArray(data));
  check(Object.keys(data).every((k) => keys.includes(k)));
};
const labelOk = (v) => typeof v === "string" && v.isWellFormed() &&
  !/[\u0000-\u001f\u007f\p{Cf}]/u.test(v) &&
  [...v].length <= 80 + 32 &&
  [...v.trim()].length >= 1 && [...v.trim()].length <= 80;
export const DATE_CAP = 100;
export const DATE_ROOM_CAP = 20;
export const DEFAULT_TIMEZONE = "Asia/Dhaka";
const KINDS = ["birthday", "anniversary", "custom"];
const LEADS = [0, 1, 3, 7];
const leap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

// Feb 29 -> Feb 28 in non-leap years; every other day is itself.
export function observedDay(month, day, year) {
  return month === 2 && day === 29 && !leap(year) ? 28 : day;
}
const parts = (tz, ms) => Object.fromEntries(
  new Intl.DateTimeFormat("en-GB", { timeZone: tz,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23" }).formatToParts(new Date(ms))
    .filter((p) => p.type !== "literal")
    .map((p) => [p.type, Number(p.value)]));
// UTC instant for a wall-clock time in tz (DST-correct via
// offset iteration; 09:00 is never inside a DST gap).
export function zonedTimeToUtc(tz, year, month, day, hour, minute) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const offset = (ms) => {
    const p = parts(tz, ms);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute,
      p.second) - Math.floor(ms / 1000) * 1000;
  };
  return guess - offset(guess - offset(guess));
}
const timezoneOk = (v) => typeof v === "string" && v.length <= 64 &&
  Intl.supportedValuesOf("timeZone").includes(v);

// Next observed occurrence on/after the viewer's local today.
function nextOccurrence(month, day, tz, now) {
  const today = parts(tz, now);
  for (const year of [today.year, today.year + 1]) {
    const occ = { year, month, day: observedDay(month, day, year) };
    if (year > today.year || occ.month > today.month ||
        (occ.month === today.month && occ.day >= today.day))
      return occ;
  }
}

export function dateKeeperService(database, resolve, clock = Date.now) {
  // B64-B: database.transaction was re-read per op, so
  // swapping it after wiring -- or a getter/proxy flip
  // after the first read -- retargeted every op to a
  // substitute transaction, and shapeless/unreadable
  // wiring pinned it or crashed raw (B63-C residual).
  // Snapshot + pin it exactly once (intrinsic bind,
  // polls parity); plain-object database only, shapeless
  // wiring refuses unavailable, shapeless resolve
  // sign_in, before any query.
  let pinnedTx = null;
  try {
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  const resolveFn = typeof resolve === "function"
    ? resolve : null;
  const transact = (fn) => {
    check(pinnedTx !== null, "unavailable");
    check(resolveFn !== null, "sign_in");
    return pinnedTx(fn);
  };
  const nowMs = () => {
    // B65-A BA65-2: shapeless/throwing clock wiring
    // crashed raw; broken clock is NaN -> unavailable
    // (parity with the other B64-B services).
    let now;
    try { now = clock(); } catch { now = NaN; }
    check(Number.isFinite(now), "unavailable");
    return now;
  };
  const timezoneOf = async (db, accountId) => {
    const stored = (await one(db,
      "SELECT timezone FROM orbit_date_timezones WHERE account_id=$1",
      [accountId]))?.timezone;
    // B44-A: a stored zone that is not a real IANA name (the
    // pre-fix getter flip could store one) must not poison
    // list/schedule with a raw Intl RangeError; fall back to
    // the documented default until the owner sets a valid zone.
    return timezoneOk(stored) ? stored : DEFAULT_TIMEZONE;
  };
  // Live visibility for a viewer who is not the owner. Block
  // either way hides; friends/rooms evaluated at fetch time.
  async function canSee(db, viewer, row) {
    if (row.owner === viewer) return true;
    const hit = await one(db, `
      SELECT 1 AS ok WHERE
        NOT EXISTS (SELECT 1 FROM orbit_blocks
          WHERE (actor=$1 AND target=$2)
             OR (actor=$2 AND target=$1))
        AND (($3='friends' AND EXISTS (
                SELECT 1 FROM orbit_friends
                WHERE (a=$1 AND b=$2) OR (a=$2 AND b=$1)))
          OR ($3='rooms' AND EXISTS (
                SELECT 1 FROM orbit_date_rooms dr
                JOIN orbit_rooms r ON r.id=dr.room_id AND NOT r.closed
                JOIN orbit_members m ON m.room_id=dr.room_id
                  AND m.account_id=$1 AND m.active
                JOIN orbit_members om ON om.room_id=dr.room_id
                  AND om.account_id=$2 AND om.active
                WHERE dr.date_id=$4)))`,
      [viewer, row.owner, row.visibility, row.id]);
    return !!hit;
  }
  async function roomsOf(db, id) {
    const { rows } = await db.query(
      "SELECT room_id FROM orbit_date_rooms WHERE date_id=$1 ORDER BY room_id",
      [id]);
    return rows.map((r) => r.room_id);
  }
  function view(row, viewer, tz, now, rooms, remindOn) {
    const base = {
      id: row.id, owner: row.owner, kind: row.kind,
      label: row.label, month: row.month, day: row.day,
      remindDaysBefore: row.remind_days_before,
      remindOn: !!remindOn,
      nextOccurrence: nextOccurrence(row.month, row.day, tz, now),
    };
    // Year + scope are owner-only; viewers never see either.
    if (row.owner !== viewer) return base;
    return { ...base, year: row.year, visibility: row.visibility,
      rooms, version: row.version };
  }
  // Schedule the next occurrence's job for one opted-in viewer.
  // Dedup by unique key: a retry/reinstall never duplicates, and
  // a sent job for the occurrence is never resurrected.
  async function schedule(db, row, viewer, now) {
    const tz = await timezoneOf(db, viewer);
    const occ = nextOccurrence(row.month, row.day, tz, now);
    const leadDate = new Date(Date.UTC(occ.year, occ.month - 1,
      occ.day - row.remind_days_before));
    let at = zonedTimeToUtc(tz, leadDate.getUTCFullYear(),
      leadDate.getUTCMonth() + 1, leadDate.getUTCDate(), 9, 0);
    // Opting in after the lead instant but before the day ends
    // still reminds (once), rather than silently skipping a year.
    if (at <= now) at = now + 60_000;
    const quiet = await one(db,
      `SELECT quiet_start, quiet_end FROM orbit_availability
       WHERE account_id=$1`, [viewer]);
    if (quiet?.quiet_start != null) {
      const occStart = zonedTimeToUtc(tz, occ.year, occ.month,
        occ.day, 0, 0) + 24 * 3600_000;
      at = deferForQuietHours(at, occStart,
        quiet.quiet_start, quiet.quiet_end) ?? at;
    }
    await db.query(
      `INSERT INTO orbit_date_reminder_jobs
         (id, date_id, account_id, occurrence_year,
          remind_days_before, at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (date_id, account_id, occurrence_year,
         remind_days_before) DO NOTHING`,
      [randomUUID(), row.id, viewer, occ.year,
       row.remind_days_before, new Date(at)]);
    const job = await one(db,
      `SELECT at FROM orbit_date_reminder_jobs
       WHERE date_id=$1 AND account_id=$2 AND occurrence_year=$3
         AND remind_days_before=$4 AND status='pending'`,
      [row.id, viewer, occ.year, row.remind_days_before]);
    return job ? job.at : null;
  }
  // After edit/timezone change: drop pending jobs, prune opt-ins
  // whose viewer can no longer see the date, reschedule the rest.
  async function resync(db, row, now) {
    await db.query(
      `DELETE FROM orbit_date_reminder_jobs
       WHERE date_id=$1 AND status='pending'`, [row.id]);
    const { rows: optins } = await db.query(
      "SELECT account_id FROM orbit_date_remind_optins WHERE date_id=$1",
      [row.id]);
    for (const { account_id: viewer } of optins) {
      if (!(await canSee(db, viewer, row))) {
        await db.query(
          `DELETE FROM orbit_date_remind_optins
           WHERE date_id=$1 AND account_id=$2`, [row.id, viewer]);
        continue;
      }
      await schedule(db, row, viewer, now);
    }
  }

  // {id?, kind, label? (custom only), month, day, year?,
  //  visibility? (default private), rooms? (iff rooms),
  //  remindDaysBefore? (default 1), clientId}
  // No id = create (idempotent by clientId); id = edit own.
  async function set(access, data) {
    const raw = snap(() => {
      exactKeys(data, ["id", "kind", "label", "month", "day",
        "year", "visibility", "rooms", "remindDaysBefore",
        "clientId"]);
      const rooms = data.rooms;
      return { id: data.id, kind: data.kind, label: data.label,
        month: data.month, day: data.day, year: data.year,
        visibility: data.visibility,
        rooms: Array.isArray(rooms) ? [...rooms] : rooms,
        remindDaysBefore: data.remindDaysBefore,
        clientId: data.clientId };
    });
    check((raw.id === undefined || uuid(raw.id)) &&
      KINDS.includes(raw.kind) &&
      Number.isInteger(raw.month) && raw.month >= 1 &&
      raw.month <= 12 &&
      Number.isInteger(raw.day) && raw.day >= 1 &&
      raw.day <= DAYS[raw.month - 1] &&
      (raw.year === undefined || raw.year === null ||
        (Number.isInteger(raw.year) && raw.year >= 1900 &&
         raw.year <= 2100 &&
         !(raw.month === 2 && raw.day === 29 &&
           !leap(raw.year)))) &&
      (raw.kind === "custom" ? labelOk(raw.label)
        : raw.label === undefined || raw.label === null) &&
      (raw.visibility === undefined ||
        ["private", "friends", "rooms"].includes(raw.visibility)) &&
      (raw.remindDaysBefore === undefined ||
        LEADS.includes(raw.remindDaysBefore)) &&
      uuid(raw.clientId));
    const visibility = raw.visibility ?? "private";
    check(visibility === "rooms"
      ? Array.isArray(raw.rooms) && raw.rooms.length >= 1 &&
        raw.rooms.length <= DATE_ROOM_CAP &&
        raw.rooms.every(uuid) &&
        new Set(raw.rooms).size === raw.rooms.length
      : raw.rooms === undefined);
    const label = raw.kind === "custom"
      ? raw.label.trim().normalize("NFC") : null;
    // B44-A: NFC can expand (U+0344 -> two code points), so a
    // raw 41-char label normalized past the 80 cap and hit the
    // DB CHECK as a raw 500. Bound the normalized label.
    check(label === null || ([...label].length >= 1 &&
      [...label].length <= 80 &&
      !/[\u0000-\u001f\u007f\p{Cf}]/u.test(label)));
    const input = {
      id: raw.id ?? null, kind: raw.kind, label,
      month: raw.month, day: raw.day, year: raw.year ?? null,
      visibility, rooms: visibility === "rooms"
        ? [...raw.rooms].sort() : [],
      remindDaysBefore: raw.remindDaysBefore ?? 1,
      clientId: raw.clientId,
    };
    const same = (row, rooms) => row.kind === input.kind &&
      row.label === input.label && row.month === input.month &&
      row.day === input.day && row.year === input.year &&
      row.visibility === input.visibility &&
      row.remind_days_before === input.remindDaysBefore &&
      rooms.length === input.rooms.length &&
      rooms.every((r, i) => r === input.rooms[i]);
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const me = principal.accountId;
      // Serialize this owner's date mutations (cap + clientId);
      // namespace 246187116 (110-115 in use).
      await db.query(
        "SELECT pg_advisory_xact_lock(246187116, hashtext($1))", [me]);
      // Rooms visibility only to rooms the owner actively
      // belongs to; foreign/closed/unknown room = unavailable.
      for (const room of input.rooms) {
        const hit = await one(db,
          `SELECT 1 FROM orbit_members m
           JOIN orbit_rooms r ON r.id=m.room_id AND NOT r.closed
           WHERE m.room_id=$1 AND m.account_id=$2 AND m.active`,
          [room, me]);
        check(hit, "unavailable");
      }
      const tz = await timezoneOf(db, me);
      const finish = async (row, duplicate) => ({
        date: view(row, me, tz, now, await roomsOf(db, row.id),
          await one(db,
            `SELECT 1 FROM orbit_date_remind_optins
             WHERE date_id=$1 AND account_id=$2`, [row.id, me])),
        duplicate,
      });
      if (input.id) {
        const row = await one(db,
          "SELECT * FROM orbit_dates WHERE id=$1 FOR UPDATE",
          [input.id]);
        check(row && row.owner === me, "unavailable");
        if (same(row, await roomsOf(db, row.id)))
          return finish(row, true);
        const updated = await one(db,
          `UPDATE orbit_dates SET kind=$2, label=$3, month=$4,
             day=$5, year=$6, visibility=$7, remind_days_before=$8,
             version=version+1, updated_at=clock_timestamp()
           WHERE id=$1 RETURNING *`,
          [row.id, input.kind, input.label, input.month, input.day,
           input.year, input.visibility, input.remindDaysBefore]);
        await db.query(
          "DELETE FROM orbit_date_rooms WHERE date_id=$1", [row.id]);
        for (const room of input.rooms)
          await db.query(
            "INSERT INTO orbit_date_rooms(date_id, room_id) VALUES($1,$2)",
            [row.id, room]);
        await resync(db, updated, now);
        return finish(updated, false);
      }
      const existing = await one(db,
        `SELECT * FROM orbit_dates
         WHERE owner=$1 AND client_id=$2`, [me, input.clientId]);
      if (existing) {
        check(same(existing, await roomsOf(db, existing.id)),
          "id_conflict");
        return finish(existing, true);
      }
      check(!(await one(db,
        `SELECT 1 FROM orbit_date_tombstones
         WHERE owner=$1 AND client_id=$2`, [me, input.clientId])),
        "unavailable");
      const { n } = await one(db,
        "SELECT count(*)::int AS n FROM orbit_dates WHERE owner=$1",
        [me]);
      check(n < DATE_CAP, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_dates
           (id, owner, client_id, kind, label, month, day, year,
            visibility, remind_days_before)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [randomUUID(), me, input.clientId, input.kind, input.label,
         input.month, input.day, input.year, input.visibility,
         input.remindDaysBefore]);
      for (const room of input.rooms)
        await db.query(
          "INSERT INTO orbit_date_rooms(date_id, room_id) VALUES($1,$2)",
          [row.id, room]);
      return finish(row, false);
    });
  }

  // Own + visible-to-me, server-filtered, soonest occurrence
  // first in the viewer's timezone.
  async function list(access) {
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const me = principal.accountId;
      const tz = await timezoneOf(db, me);
      const today = parts(tz, now);
      // B44-A: ORDER BY month,day LIMIT 600 truncated by
      // calendar order, so with >600 visible dates an imminent
      // December date was dropped for next January's. Order by
      // the next observed occurrence (Feb 29 -> Feb 28 in
      // non-leap years, nextOccurrence parity) before the cap.
      const observed = (y) => `CASE WHEN d.month=2 AND d.day=29
        AND NOT ((${y} % 4 = 0 AND ${y} % 100 <> 0)
          OR ${y} % 400 = 0) THEN 28 ELSE d.day END`;
      const { rows } = await db.query(`
        SELECT d.*,
          EXISTS (SELECT 1 FROM orbit_date_remind_optins o
            WHERE o.date_id=d.id AND o.account_id=$1) AS remind_on,
          COALESCE((SELECT array_agg(dr.room_id ORDER BY dr.room_id)
            FROM orbit_date_rooms dr WHERE dr.date_id=d.id),
            '{}') AS rooms
        FROM orbit_dates d
        WHERE d.owner=$1 OR (
          NOT EXISTS (SELECT 1 FROM orbit_blocks bl
            WHERE (bl.actor=$1 AND bl.target=d.owner)
               OR (bl.actor=d.owner AND bl.target=$1))
          AND ((d.visibility='friends' AND EXISTS (
                  SELECT 1 FROM orbit_friends fr
                  WHERE (fr.a=$1 AND fr.b=d.owner)
                     OR (fr.b=$1 AND fr.a=d.owner)))
            OR (d.visibility='rooms' AND EXISTS (
                  SELECT 1 FROM orbit_date_rooms dr
                  JOIN orbit_rooms r ON r.id=dr.room_id AND NOT r.closed
                  JOIN orbit_members m ON m.room_id=dr.room_id
                    AND m.account_id=$1 AND m.active
                  JOIN orbit_members om ON om.room_id=dr.room_id
                    AND om.account_id=d.owner AND om.active
                  WHERE dr.date_id=d.id))))
        ORDER BY CASE
            WHEN make_date($2, d.month, ${observed("$2")}) >= $3::date
            THEN make_date($2, d.month, ${observed("$2")})
            ELSE make_date($2 + 1, d.month, ${observed("($2 + 1)")})
          END, d.id LIMIT 600`,
        [me, today.year,
         `${today.year}-${today.month}-${today.day}`]);
      const dates = rows.map((row) =>
        view(row, me, tz, now, row.rooms, row.remind_on));
      const key = (d) => d.nextOccurrence.year * 10000 +
        d.nextOccurrence.month * 100 + d.nextOccurrence.day;
      dates.sort((x, y) => key(x) - key(y) ||
        x.id.localeCompare(y.id));
      return { dates, myTimezone: tz, asOf: new Date(now) };
    });
  }

  // Owner-only hard delete; tombstone makes retry idempotent.
  async function remove(access, data) {
    const id = snap(() => {
      exactKeys(data, ["id"]); return data.id; });
    check(uuid(id));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      nowMs();
      const me = principal.accountId;
      await db.query(
        "SELECT pg_advisory_xact_lock(246187116, hashtext($1))", [me]);
      const row = await one(db,
        "SELECT * FROM orbit_dates WHERE id=$1 FOR UPDATE", [id]);
      if (!row) {
        const tomb = await one(db,
          "SELECT 1 FROM orbit_date_tombstones WHERE id=$1 AND owner=$2",
          [id, me]);
        check(tomb, "unavailable");
        return { id, deleted: true };
      }
      check(row.owner === me, "unavailable");
      await db.query(
        `INSERT INTO orbit_date_tombstones(id, owner, client_id)
         VALUES($1,$2,$3) ON CONFLICT (id) DO NOTHING`,
        [row.id, me, row.client_id]);
      // Cascade removes rooms/opt-ins/jobs in this transaction.
      await db.query("DELETE FROM orbit_dates WHERE id=$1", [id]);
      return { id, deleted: true };
    });
  }

  // Viewer-side reminder opt-in, separate from visibility.
  async function remindSet(access, data) {
    const { id, on } = snap(() => {
      exactKeys(data, ["id", "on"]);
      return { id: data.id, on: data.on }; });
    check(uuid(id) && typeof on === "boolean");
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const me = principal.accountId;
      const row = await one(db,
        "SELECT * FROM orbit_dates WHERE id=$1 FOR UPDATE", [id]);
      check(row, "unavailable");
      if (!on) {
        const had = await one(db,
          `DELETE FROM orbit_date_remind_optins
           WHERE date_id=$1 AND account_id=$2 RETURNING account_id`,
          [id, me]);
        await db.query(
          `DELETE FROM orbit_date_reminder_jobs
           WHERE date_id=$1 AND account_id=$2 AND status='pending'`,
          [id, me]);
        check(had || (await canSee(db, me, row)), "unavailable");
        return { id, remindOn: false, nextReminderAt: null };
      }
      check(await canSee(db, me, row), "unavailable");
      await db.query(
        `INSERT INTO orbit_date_remind_optins(date_id, account_id)
         VALUES($1,$2) ON CONFLICT DO NOTHING`, [id, me]);
      const nextReminderAt = await schedule(db, row, me, now);
      return { id, remindOn: true, nextReminderAt };
    });
  }

  // Explicit per-account timezone override (never inferred);
  // reschedules the caller's pending jobs in the new zone.
  async function timezoneSet(access, data) {
    const timezone = snap(() => {
      exactKeys(data, ["timezone"]); return data.timezone; });
    check(timezoneOk(timezone));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const me = principal.accountId;
      await db.query(
        `INSERT INTO orbit_date_timezones(account_id, timezone)
         VALUES($1,$2) ON CONFLICT (account_id)
         DO UPDATE SET timezone=$2, updated_at=clock_timestamp()`,
        [me, timezone]);
      await db.query(
        `DELETE FROM orbit_date_reminder_jobs
         WHERE account_id=$1 AND status='pending'`, [me]);
      const { rows } = await db.query(
        `SELECT d.* FROM orbit_dates d
         JOIN orbit_date_remind_optins o ON o.date_id=d.id
         WHERE o.account_id=$1`, [me]);
      let rescheduled = 0;
      for (const row of rows) {
        if (!(await canSee(db, me, row))) {
          await db.query(
            `DELETE FROM orbit_date_remind_optins
             WHERE date_id=$1 AND account_id=$2`, [row.id, me]);
          continue;
        }
        if (await schedule(db, row, me, now)) rescheduled++;
      }
      return { timezone, rescheduled };
    });
  }

  return { set, list, delete: remove, remindSet, timezoneSet };
}
