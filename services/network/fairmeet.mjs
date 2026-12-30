// B42-B F31 Fair Meet: candidate places for a group meetup
// with self-reported travel minutes, behind the existing
// p3_fair_meet flag (default OFF in every mode incl. lab,
// staging synthetic-ack opt-in only, production/unknown
// forced off in flags.mjs + startup-refused in config.mjs).
// Contract: b5-c-contracts F31. 0/56 promoted.
//
// No GPS, no coordinates, no address book, no zone label in
// v1: a candidate is a free-text label the group typed and
// minutes are typed by each member for themselves only (no
// account field exists in any shape, so reporting for another
// account is impossible by construction). Abstention is
// "not shared" -- never estimated or inferred from past
// meetups, and a missing report is never treated as 0.
// Labels + minutes are server-readable plaintext metadata
// (meetup/poll parity) until P01 + P06 promotion; room-member
// visible only, revision-bound so a roster change retires the
// comparison before later joiners can read it. F31 only
// informs: no fairness score, no server-declared winner --
// the group confirms via the existing poll/meetup flow.
import { randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const uuid = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
// Meetups text() parity: bound the raw string too, reject
// controls/format chars, store trimmed NFC.
const label = (v) => typeof v === "string" && v.isWellFormed() &&
  !/[\u0000-\u001f\u007f\p{Cf}]/u.test(v) &&
  [...v].length <= 80 + 32 &&
  [...v.trim()].length >= 1 && [...v.trim()].length <= 80;
const norm = (v) => v.trim().normalize("NFC");
// B43-A adversarial: validation read each field and the
// snapshot read it again, so a getter/Proxy returning a valid
// value first and a control-char label / direct room /
// out-of-range minutes second bypassed validation (or hit a
// raw DB CHECK). Read every field exactly once into a plain
// snapshot, then validate only the snapshot; a throwing
// getter/Proxy is the pinned invalid_request, never TypeError.
const snap = (read) => {
  try { return read(); }
  catch (e) { if (e?.code) throw e; check(false); }
};
const exactKeys = (data, keys) => {
  check(data && typeof data === "object" && !Array.isArray(data));
  check(Object.keys(data).every((k) => keys.includes(k)));
};
export const FAIRMEET_TTL_MS = 180 * 24 * 3600 * 1000;
export const FAIRMEET_ROOM_CAP = 50;

export function fairMeetService(database, resolve, clock = Date.now) {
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
  async function member(db, principal, room) {
    const row = await one(db,
      `SELECT kind, owner, revision FROM orbit_rooms
       WHERE id=$1 AND NOT closed FOR SHARE`, [room]);
    check(row && await one(db,
      `SELECT 1 FROM orbit_members
       WHERE room_id=$1 AND account_id=$2 AND active`,
      [room, principal.accountId]), "unavailable");
    return row;
  }
  // Ranked honest view. Candidates sort: complete (every
  // active member reported) first, then worst journey (max)
  // ascending, then median ascending, then original position.
  // An incomplete candidate never outranks a complete one,
  // however small its known worst is. Reports from members
  // who left/were removed do not count (meetup going parity).
  async function view(db, row, accountId, now) {
    const { rows: cands } = await db.query(
      `SELECT id, position, label FROM orbit_fairmeet_candidates
       WHERE fairmeet_id=$1 ORDER BY position`, [row.id]);
    const { rows: reports } = await db.query(
      `SELECT r.candidate_id, r.account_id, r.minutes
       FROM orbit_fairmeet_reports r
       JOIN orbit_members m ON m.room_id=$2
         AND m.account_id=r.account_id AND m.active
       WHERE r.fairmeet_id=$1`, [row.id, row.room_id]);
    const { n: memberCount } = await one(db,
      `SELECT count(*)::int AS n FROM orbit_members
       WHERE room_id=$1 AND active`, [row.room_id]);
    const byCandidate = new Map(cands.map((c) => [c.id, []]));
    let mine = new Map();
    for (const r of reports) {
      byCandidate.get(r.candidate_id)?.push(r.minutes);
      if (r.account_id === accountId)
        mine.set(r.candidate_id, r.minutes);
    }
    const candidates = cands.map((c) => {
      const values = byCandidate.get(c.id)
        .slice().sort((x, y) => x - y);
      const mid = values.length >> 1;
      return {
        candidate: c.id, position: c.position, label: c.label,
        worstMinutes: values.length ? values[values.length - 1] : null,
        medianMinutes: values.length
          ? (values.length % 2 ? values[mid]
            : (values[mid - 1] + values[mid]) / 2)
          : null,
        reportedCount: values.length, memberCount,
        complete: memberCount > 0 && values.length >= memberCount,
        myMinutes: mine.get(c.id) ?? null,
      };
    }).sort((x, y) =>
      (y.complete - x.complete) ||
      ((x.worstMinutes ?? Infinity) - (y.worstMinutes ?? Infinity)) ||
      ((x.medianMinutes ?? Infinity) -
        (y.medianMinutes ?? Infinity)) ||
      (x.position - y.position));
    return {
      id: row.id, room: row.room_id, createdBy: row.created_by,
      rev: row.revision, at: row.created_at,
      expiresAt: new Date(+row.created_at + FAIRMEET_TTL_MS),
      asOf: new Date(now), candidates,
    };
  }
  // B43-A: a comparison created while the clock was stepped
  // forward stayed live for years after correction (meetup/
  // attachment parity). Remaining life beyond the whole TTL
  // (+60 s skew) is a broken clock: not live for get/report/
  // list/replay/cap; creator cancel stays the deletion path.
  const live = (row, room, now) => row && !row.cancelled_at &&
    row.revision === room.revision &&
    +row.created_at <= now + 60_000 &&
    +row.created_at + FAIRMEET_TTL_MS > now;

  // {room, clientId, candidates:[{label}] (2-8)} -> {fairMeet,
  // duplicate}. Group rooms only. Candidate labels are fixed
  // at create: there is no edit op, so bait-and-switch after
  // reports exist is impossible (create a new comparison).
  async function create(access, data) {
    const input = snap(() => {
      exactKeys(data, ["room", "clientId", "candidates"]);
      const room = data.room, clientId = data.clientId;
      const candidates = data.candidates;
      check(Array.isArray(candidates) &&
        candidates.length >= 2 && candidates.length <= 8);
      const rawLabels = candidates.map((c) => {
        check(c && typeof c === "object" && !Array.isArray(c) &&
          Object.keys(c).length === 1 &&
          Object.keys(c)[0] === "label");
        return c.label;
      });
      return { room, clientId, rawLabels };
    });
    check(uuid(input.room) && uuid(input.clientId) &&
      input.rawLabels.every(label));
    const roomId = input.room, clientId = input.clientId;
    const labels = input.rawLabels.map(norm);
    // B43-A: NFC can expand (U+0344 -> two code points, no
    // recomposition), so a raw 41-char label normalized past
    // the 80 cap and hit the DB CHECK as a raw 500. The
    // normalized label is what is stored; bound that.
    check(labels.every((l) => [...l].length >= 1 &&
      [...l].length <= 80 &&
      !/[\u0000-\u001f\u007f\p{Cf}]/u.test(l)));
    check(new Set(labels).size === labels.length);
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const room = await member(db, principal, roomId);
      check(room.kind === "group", "unavailable");
      // Serialize creators per creator (clientId uniqueness)
      // then per room (cap), meetups 111 pattern, namespace
      // 246187115 (110-114 in use). Lock order: resolve ->
      // room FOR SHARE -> 115 creator -> 115 room.
      await db.query(
        "SELECT pg_advisory_xact_lock(246187115, hashtext($1))",
        [principal.accountId]);
      await db.query(
        "SELECT pg_advisory_xact_lock(246187115, hashtext($1))",
        [roomId]);
      const existing = await one(db,
        `SELECT * FROM orbit_fairmeets
         WHERE created_by=$1 AND client_id=$2 FOR SHARE`,
        [principal.accountId, clientId]);
      if (existing) {
        // Cancelled/expired/retired replay cannot return the
        // view (labels deleted or retired); create anew.
        check(existing.room_id === roomId &&
          live(existing, room, now), "unavailable");
        const { rows } = await db.query(
          `SELECT label FROM orbit_fairmeet_candidates
           WHERE fairmeet_id=$1 ORDER BY position`, [existing.id]);
        check(rows.length === labels.length &&
          rows.every((r, i) => r.label === labels[i]),
          "id_conflict");
        return { fairMeet: await view(db, existing,
          principal.accountId, now), duplicate: true };
      }
      const { n } = await one(db,
        `SELECT count(*)::int AS n FROM orbit_fairmeets
         WHERE room_id=$1 AND revision=$2 AND cancelled_at IS NULL
           AND created_at > $3 AND created_at <= $4`,
        [roomId, room.revision, new Date(now - FAIRMEET_TTL_MS),
         new Date(now + 60_000)]);
      check(n < FAIRMEET_ROOM_CAP, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_fairmeets
           (id, room_id, created_by, client_id, revision, created_at)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [randomUUID(), roomId, principal.accountId, clientId,
         room.revision, new Date(now)]);
      for (const [position, text] of labels.entries())
        await db.query(
          `INSERT INTO orbit_fairmeet_candidates
             (id, fairmeet_id, position, label)
           VALUES ($1,$2,$3,$4)`,
          [randomUUID(), row.id, position, text]);
      return { fairMeet: await view(db, row,
        principal.accountId, now), duplicate: false };
    });
  }

  // {room} -> {fairMeets:[{id,room,createdBy,rev,at,expiresAt,
  // labels}]} newest first, live current-revision only.
  async function list(access, data) {
    const roomId = snap(() => {
      exactKeys(data, ["room"]); return data.room; });
    check(uuid(roomId));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const room = await member(db, principal, roomId);
      const { rows } = await db.query(
        `SELECT f.*, COALESCE(array_agg(c.label
             ORDER BY c.position) FILTER (WHERE c.id IS NOT NULL),
           '{}') AS labels
         FROM orbit_fairmeets f
         LEFT JOIN orbit_fairmeet_candidates c
           ON c.fairmeet_id=f.id
         WHERE f.room_id=$1 AND f.revision=$2
           AND f.cancelled_at IS NULL AND f.created_at > $3
           AND f.created_at <= $4
         GROUP BY f.id
         ORDER BY f.created_at DESC, f.id DESC LIMIT 50`,
        [roomId, room.revision, new Date(now - FAIRMEET_TTL_MS),
         new Date(now + 60_000)]);
      return { fairMeets: rows.map((row) => ({
        id: row.id, room: row.room_id, createdBy: row.created_by,
        rev: row.revision, at: row.created_at,
        expiresAt: new Date(+row.created_at + FAIRMEET_TTL_MS),
        labels: row.labels,
      })) };
    });
  }

  async function loadLive(db, principal, id, now, lock) {
    // B43-A: get took no row lock, so a concurrent cancel
    // could delete candidates between loadLive and view()
    // and the reader got an empty-candidate comparison
    // instead of unavailable. FOR SHARE (report/cancel take
    // FOR UPDATE) makes cancel wait for the view.
    const row = await one(db,
      `SELECT * FROM orbit_fairmeets WHERE id=$1` +
        (lock ? " FOR UPDATE" : " FOR SHARE"), [id]);
    check(row, "unavailable");
    const room = await member(db, principal, row.room_id);
    check(live(row, room, now), "unavailable");
    return row;
  }

  // {id} -> {fairMeet} ranked view (see view()).
  async function get(access, data) {
    const id = snap(() => {
      exactKeys(data, ["id"]); return data.id; });
    check(uuid(id));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const row = await loadLive(db, principal, id, now, false);
      return { fairMeet: await view(db, row,
        principal.accountId, now) };
    });
  }

  // {id, reports:[{candidate, minutes?}]} -> {fairMeet}.
  // minutes integer 0-600 replaces own report (idempotent);
  // minutes null/absent withdraws it (abstain = not shared).
  async function report(access, data) {
    const input = snap(() => {
      exactKeys(data, ["id", "reports"]);
      const id = data.id, raw = data.reports;
      check(Array.isArray(raw) && raw.length >= 1 && raw.length <= 8);
      const reports = raw.map((r) => {
        check(r && typeof r === "object" && !Array.isArray(r) &&
          Object.keys(r).every((k) =>
            ["candidate", "minutes"].includes(k)));
        return { candidate: r.candidate, minutes: r.minutes ?? null };
      });
      return { id, reports };
    });
    const { id, reports } = input;
    check(uuid(id) && reports.every((r) => uuid(r.candidate) &&
      (r.minutes === null ||
        (Number.isInteger(r.minutes) &&
          r.minutes >= 0 && r.minutes <= 600))));
    check(new Set(reports.map((r) => r.candidate)).size ===
      reports.length);
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const row = await loadLive(db, principal, id, now, true);
      const { rows: known } = await db.query(
        `SELECT id FROM orbit_fairmeet_candidates
         WHERE fairmeet_id=$1`, [id]);
      const knownIds = new Set(known.map((r) => r.id));
      // Unknown/foreign candidate is indistinguishable from
      // an unavailable comparison (no candidate oracle).
      check(reports.every((r) => knownIds.has(r.candidate)),
        "unavailable");
      for (const r of reports) {
        if (r.minutes === null)
          await db.query(
            `DELETE FROM orbit_fairmeet_reports
             WHERE candidate_id=$1 AND account_id=$2`,
            [r.candidate, principal.accountId]);
        else
          await db.query(
            `INSERT INTO orbit_fairmeet_reports
               (fairmeet_id, candidate_id, account_id, minutes)
             VALUES ($1,$2,$3,$4)
             ON CONFLICT (candidate_id, account_id)
             DO UPDATE SET minutes=$4,
               updated_at=clock_timestamp()`,
            [id, r.candidate, principal.accountId, r.minutes]);
      }
      return { fairMeet: await view(db, row,
        principal.accountId, now) };
    });
  }

  // {id} -> {id, cancelled:true}. Creator or room owner
  // (owner only at the current revision; the creator may
  // always cancel, incl. after a roster move/expiry, because
  // cancel deletes the labels+reports and returns no content).
  // Idempotent for creator/owner; tombstone keeps only ids.
  async function cancel(access, data) {
    const id = snap(() => {
      exactKeys(data, ["id"]); return data.id; });
    check(uuid(id));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      nowMs();
      const row = await one(db,
        "SELECT * FROM orbit_fairmeets WHERE id=$1 FOR UPDATE",
        [id]);
      check(row, "unavailable");
      const creator = row.created_by === principal.accountId;
      // B43-A: creator cancel required active membership, so
      // a creator removed from the roster (revision moved,
      // owner barred from stale-revision cancel) could never
      // delete the labels/reports -- stranded until expiry,
      // and cleanup had no fairmeet section. Cancel returns
      // no content, so the creator may always cancel; the
      // owner path still requires membership + current rev.
      if (!creator) {
        const room = await member(db, principal, row.room_id);
        check(room.owner === principal.accountId &&
          row.revision === room.revision, "unavailable");
      }
      if (!row.cancelled_at) {
        await db.query(
          `DELETE FROM orbit_fairmeet_reports
           WHERE fairmeet_id=$1`, [id]);
        await db.query(
          `DELETE FROM orbit_fairmeet_candidates
           WHERE fairmeet_id=$1`, [id]);
        await db.query(
          `UPDATE orbit_fairmeets
           SET cancelled_at=clock_timestamp() WHERE id=$1`, [id]);
      }
      return { id, cancelled: true };
    });
  }

  return { create, list, get, report, cancel };
}
