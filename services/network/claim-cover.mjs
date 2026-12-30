// B45-B F32 Claim & Cover: responsibility handover inside a
// group (host duties for one meetup, or a named plan task in a
// group room), behind flag f32_claim_cover (default OFF in
// every mode incl. lab, staging synthetic-ack opt-in only,
// production/unknown forced off in flags.mjs + startup-refused
// in config.mjs). Contract: b5-c-contracts F32. 0/56 promoted.
//
// Name-collision pin: this is never account/device/session
// takeover, never credential or identity transfer, and grants
// no room-owner, member-management or history rights. The one
// scoped right an active meetup cover grants is cancelling
// that meetup (meetups.mjs, exact-true wiring only). No silent
// transfer: until the counterparty accepts, the original owner
// remains responsible. Task labels are server-readable
// plaintext metadata until P03 + P06 promotion.
import { randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";
import { parseIsoInstantMs } from "./time.mjs";

const uuid = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
const label = (v) => typeof v === "string" && v.isWellFormed() &&
  !/[\u0000-\u001f\u007f\p{Cf}]/u.test(v) &&
  [...v].length <= 80 + 32 &&
  [...v.trim()].length >= 1 && [...v.trim()].length <= 80;
// Exact snapshot: read every field once, validate only the
// snapshot (fairmeet B43-A getter/Proxy parity).
const snap = (read) => {
  try { return read(); }
  catch (e) { if (e?.code) throw e; check(false); }
};
const exactKeys = (data, keys) => {
  check(data && typeof data === "object" && !Array.isArray(data));
  check(Object.keys(data).every((k) => keys.includes(k)));
};
export const COVER_MAX_MS = 30 * 24 * 3600 * 1000;
export const COVER_ROOM_CAP = 50;
const PENDING = ["offered", "claimed"];
const LIVE = ["offered", "claimed", "active"];

export function claimCoverService(database, resolve, clock = Date.now) {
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
  const activeMember = async (db, room, account) => !!(await one(db,
    `SELECT 1 FROM orbit_members
     WHERE room_id=$1 AND account_id=$2 AND active`, [room, account]));
  const blocked = async (db, x, y) => !!(await one(db,
    `SELECT 1 FROM orbit_blocks
     WHERE (actor=$1 AND target=$2) OR (actor=$2 AND target=$1)`,
    [x, y]));
  const audit = (db, row, kind, actor) => db.query(
    `INSERT INTO orbit_cover_audit(cover_id, room_id, kind, actor)
     VALUES ($1,$2,$3,$4)`, [row.id, row.room_id, kind, actor]);

  // Lazy transitions, evaluated server-side at fetch/touch:
  // expiry (offer and active cover share expires_at) and
  // block/inactive-counterparty void of pending offers. Runs
  // under the caller's transaction; rows are locked FOR UPDATE
  // by the caller paths that mutate a specific cover, and the
  // room sweep below locks in id order.
  async function sweepRoom(db, roomId, now) {
    const { rows } = await db.query(
      `SELECT * FROM orbit_covers
       WHERE room_id=$1 AND state IN ('offered','claimed','active')
       ORDER BY id FOR UPDATE`, [roomId]);
    for (const row of rows) {
      if (+row.expires_at <= now) {
        await db.query(
          `UPDATE orbit_covers SET state='expired',
             updated_at=clock_timestamp() WHERE id=$1`, [row.id]);
        await audit(db, row, "expire", null);
        row.state = "expired";
        continue;
      }
      if (PENDING.includes(row.state)) {
        const other = row.to_account ?? row.claimer;
        // B46-A BA46-3: an open unclaimed offer has no
        // counterparty, so the owner-inactive arm never fired
        // and a departed owner's offer could be claimed and
        // squatted (accept then fails forever). Owner leaving
        // voids any pending offer, directed or open.
        if (!(await activeMember(db, roomId, row.owner)) ||
            (other && (await blocked(db, row.owner, other) ||
            !(await activeMember(db, roomId, other))))) {
          await db.query(
            `UPDATE orbit_covers SET state='voided',
               updated_at=clock_timestamp() WHERE id=$1`, [row.id]);
          await audit(db, row, "void", null);
          row.state = "voided";
        }
      }
    }
    return rows;
  }

  // Parties see everything about their cover; the room sees
  // open offers, accepted/active/ended/expired covers, and
  // that a claim is pending -- never who claimed, and never a
  // directed pending offer or a decline/void (pressure/oracle).
  const parties = (row, me) =>
    [row.owner, row.to_account, row.claimer, row.coverer]
      .includes(me);
  // B46-A BA46-1: ended/expired were room-visible
  // unconditionally, so a directed offer the owner withdrew
  // (or that expired unaccepted) published its label/owner to
  // the room -- the decline-privacy rule defeated by the
  // terminal state. Terminal covers are room-visible only if
  // they were public: an open offer, or one that was accepted
  // (coverer set). Directed never-accepted stays parties-only.
  const visible = (row, me) => parties(row, me) ||
    (row.to_account === null &&
      [...LIVE, "ended", "expired"].includes(row.state)) ||
    (row.coverer !== null &&
      ["active", "ended", "expired"].includes(row.state));
  async function view(db, row, me) {
    const mine = parties(row, me);
    const { rows: entries } = await db.query(
      `SELECT kind, actor, at FROM orbit_cover_audit
       WHERE cover_id=$1 ORDER BY seq`, [row.id]);
    return {
      id: row.id, room: row.room_id, owner: row.owner,
      to: mine ? row.to_account : null,
      claimer: mine ? row.claimer : null,
      pendingClaim: row.state === "claimed",
      coverer: row.coverer, meetupId: row.meetup_id,
      taskLabel: row.task_label, state: row.state,
      rev: row.revision, at: row.created_at,
      expiresAt: row.expires_at,
      audit: entries
        .filter((e) => mine ||
          !["claim", "decline", "void"].includes(e.kind))
        .map((e) => ({ kind: e.kind, actor: e.actor, at: e.at })),
    };
  }

  // Lock order everywhere: resolve -> room FOR SHARE -> cover
  // row(s) FOR UPDATE (sweep, id order) -> advisory 116 room
  // (offer cap/clientId/accept race serialisation; 110-115 in
  // use). Accept re-checks the one-active rule under 116, the
  // partial unique indexes are the backstop.
  async function load(db, principal, id, now) {
    const probe = await one(db,
      "SELECT room_id FROM orbit_covers WHERE id=$1", [id]);
    check(probe, "unavailable");
    const room = await member(db, principal, probe.room_id);
    await sweepRoom(db, probe.room_id, now);
    const row = await one(db,
      "SELECT * FROM orbit_covers WHERE id=$1 FOR UPDATE", [id]);
    return { row, room };
  }

  // {room, meetupId?|taskLabel, to?, expiresAt, clientId} ->
  // {cover, duplicate}. Exactly one object. Meetup host duties
  // may be offered only by the meetup creator, for a live
  // current-revision future meetup, expiring by its start; a
  // task expires within 30 d. to absent/null = open offer for
  // a volunteer claim; to set = directed, only they may accept.
  async function offer(access, data) {
    const input = snap(() => {
      exactKeys(data, ["room", "meetupId", "taskLabel", "to",
        "expiresAt", "clientId"]);
      return { room: data.room, meetupId: data.meetupId ?? null,
        taskLabel: data.taskLabel ?? null, to: data.to ?? null,
        expiresAt: data.expiresAt, clientId: data.clientId };
    });
    check(uuid(input.room) && uuid(input.clientId) &&
      (input.to === null || uuid(input.to)) &&
      (input.meetupId === null || uuid(input.meetupId)) &&
      (input.taskLabel === null || label(input.taskLabel)) &&
      (input.meetupId === null) !== (input.taskLabel === null));
    const taskLabel = input.taskLabel === null ? null
      : input.taskLabel.trim().normalize("NFC");
    check(taskLabel === null || ([...taskLabel].length >= 1 &&
      [...taskLabel].length <= 80 &&
      !/[\u0000-\u001f\u007f\p{Cf}]/u.test(taskLabel)));
    const expiresMs = parseIsoInstantMs(input.expiresAt);
    check(expiresMs !== null);
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const room = await member(db, principal, input.room);
      check(room.kind === "group", "unavailable");
      check(input.to !== principal.accountId);
      await db.query(
        "SELECT pg_advisory_xact_lock(246187116, hashtext($1))",
        [input.room]);
      await sweepRoom(db, input.room, now);
      const existing = await one(db,
        `SELECT * FROM orbit_covers
         WHERE owner=$1 AND client_id=$2 FOR UPDATE`,
        [principal.accountId, input.clientId]);
      if (existing) {
        check(existing.room_id === input.room &&
          LIVE.includes(existing.state) &&
          existing.revision === room.revision, "unavailable");
        check(existing.meetup_id === input.meetupId &&
          existing.task_label === taskLabel &&
          existing.to_account === input.to &&
          +existing.expires_at === expiresMs, "id_conflict");
        return { cover: await view(db, existing,
          principal.accountId), duplicate: true };
      }
      check(expiresMs > now && expiresMs <= now + COVER_MAX_MS);
      if (input.meetupId) {
        const meetup = await one(db,
          `SELECT * FROM orbit_meetups WHERE id=$1 FOR SHARE`,
          [input.meetupId]);
        check(meetup && meetup.room_id === input.room &&
          meetup.created_by === principal.accountId &&
          !meetup.cancelled_at &&
          meetup.revision === room.revision &&
          +meetup.starts_at > now, "unavailable");
        check(expiresMs <= +meetup.starts_at);
      }
      if (input.to) {
        check(await activeMember(db, input.room, input.to) &&
          !(await blocked(db, principal.accountId, input.to)),
          "unavailable");
      }
      const { n } = await one(db,
        `SELECT count(*)::int AS n FROM orbit_covers
         WHERE room_id=$1 AND revision=$2
           AND state IN ('offered','claimed','active')`,
        [input.room, room.revision]);
      check(n < COVER_ROOM_CAP, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_covers
           (id, room_id, owner, to_account, meetup_id, task_label,
            state, revision, client_id, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,'offered',$7,$8,$9)
         RETURNING *`,
        [randomUUID(), input.room, principal.accountId, input.to,
         input.meetupId, taskLabel, room.revision, input.clientId,
         new Date(expiresMs)]);
      await audit(db, row, "offer", principal.accountId);
      return { cover: await view(db, row, principal.accountId),
        duplicate: false };
    });
  }

  // {id} -> {cover}. Volunteer claim on an open offer; first
  // claimer holds it (second claim = room_conflict) until the
  // owner accepts/declines or the claimer withdraws (decline).
  async function claim(access, data) {
    const id = snap(() => { exactKeys(data, ["id"]); return data.id; });
    check(uuid(id));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const { row, room } = await load(db, principal, id, now);
      check(row.revision === room.revision, "unavailable");
      // B46-A BA46-2: a viewer blocked either way with the
      // owner got room_conflict for claimed/active covers --
      // an existence oracle for a cover the list now hides.
      check(!(await blocked(db, row.owner, principal.accountId)),
        "unavailable");
      if (row.state === "claimed" &&
          row.claimer === principal.accountId)
        return { cover: await view(db, row, principal.accountId) };
      check(row.state === "offered" && row.to_account === null &&
        row.owner !== principal.accountId &&
        !(await blocked(db, row.owner, principal.accountId)),
        row.state === "claimed" || row.state === "active"
          ? "room_conflict" : "unavailable");
      const updated = await one(db,
        `UPDATE orbit_covers SET state='claimed', claimer=$2,
           updated_at=clock_timestamp() WHERE id=$1 RETURNING *`,
        [id, principal.accountId]);
      await audit(db, updated, "claim", principal.accountId);
      return { cover: await view(db, updated, principal.accountId) };
    });
  }

  // {id} -> {cover}. Counterparty acceptance: the directed
  // addressee, or the owner accepting a volunteer's claim.
  // One active cover per object (room_conflict for the loser).
  async function accept(access, data) {
    const id = snap(() => { exactKeys(data, ["id"]); return data.id; });
    check(uuid(id));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const { row, room } = await load(db, principal, id, now);
      check(row.revision === room.revision, "unavailable");
      if (row.state === "active" &&
          [row.owner, row.coverer].includes(principal.accountId))
        return { cover: await view(db, row, principal.accountId) };
      const coverer = row.to_account ?? row.claimer;
      const accepter = row.to_account ? row.to_account : row.owner;
      check(PENDING.includes(row.state) && coverer &&
        principal.accountId === accepter &&
        await activeMember(db, row.room_id, coverer) &&
        await activeMember(db, row.room_id, row.owner) &&
        !(await blocked(db, row.owner, coverer)), "unavailable");
      await db.query(
        "SELECT pg_advisory_xact_lock(246187116, hashtext($1))",
        [row.room_id]);
      await sweepRoom(db, row.room_id, now);
      const fresh = await one(db,
        "SELECT * FROM orbit_covers WHERE id=$1 FOR UPDATE", [id]);
      check(PENDING.includes(fresh.state), "unavailable");
      const clash = await one(db,
        `SELECT 1 FROM orbit_covers WHERE state='active' AND id<>$1
           AND ((meetup_id IS NOT NULL AND meetup_id=$2)
             OR (task_label IS NOT NULL AND room_id=$3
                 AND task_label=$4))`,
        [id, fresh.meetup_id, fresh.room_id, fresh.task_label]);
      check(!clash, "room_conflict");
      const updated = await one(db,
        `UPDATE orbit_covers SET state='active', coverer=$2,
           updated_at=clock_timestamp() WHERE id=$1 RETURNING *`,
        [id, coverer]);
      await audit(db, updated, "accept", principal.accountId);
      return { cover: await view(db, updated, principal.accountId) };
    });
  }

  // {id} -> {cover}. Directed addressee declines (terminal);
  // owner declines a claim or claimer withdraws (offer reopens,
  // decline audit stays parties-only).
  async function decline(access, data) {
    const id = snap(() => { exactKeys(data, ["id"]); return data.id; });
    check(uuid(id));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const { row, room } = await load(db, principal, id, now);
      check(row.revision === room.revision, "unavailable");
      if (row.state === "declined" &&
          row.to_account === principal.accountId)
        return { cover: await view(db, row, principal.accountId) };
      let updated;
      if (row.state === "offered" && row.to_account &&
          principal.accountId === row.to_account)
        updated = await one(db,
          `UPDATE orbit_covers SET state='declined',
             updated_at=clock_timestamp() WHERE id=$1 RETURNING *`,
          [id]);
      else if (row.state === "claimed" &&
          [row.owner, row.claimer].includes(principal.accountId))
        updated = await one(db,
          `UPDATE orbit_covers SET state='offered', claimer=NULL,
             updated_at=clock_timestamp() WHERE id=$1 RETURNING *`,
          [id]);
      else check(false, "unavailable");
      await audit(db, updated, "decline", principal.accountId);
      return { cover: await view(db, updated, principal.accountId) };
    });
  }

  // {id} -> {cover}. Owner withdraws a pending offer; either
  // party ends an active cover early. Idempotent repeat by a
  // party; allowed after a roster move (returns no new content
  // beyond the parties' own cover).
  async function end(access, data) {
    const id = snap(() => { exactKeys(data, ["id"]); return data.id; });
    check(uuid(id));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const { row } = await load(db, principal, id, now);
      const party = row.state === "active"
        ? [row.owner, row.coverer].includes(principal.accountId)
        : principal.accountId === row.owner;
      if (row.state === "ended" &&
          [row.owner, row.coverer].includes(principal.accountId))
        return { cover: await view(db, row, principal.accountId) };
      check(LIVE.includes(row.state) && party, "unavailable");
      const updated = await one(db,
        `UPDATE orbit_covers SET state='ended',
           updated_at=clock_timestamp() WHERE id=$1 RETURNING *`,
        [id]);
      await audit(db, updated, "end", principal.accountId);
      return { cover: await view(db, updated, principal.accountId) };
    });
  }

  // {room} -> {covers, asOf} current-revision, visibility-
  // filtered server-side (never client-filtered superset).
  async function list(access, data) {
    const roomId = snap(() => {
      exactKeys(data, ["room"]); return data.room; });
    check(uuid(roomId));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const now = nowMs();
      const room = await member(db, principal, roomId);
      await sweepRoom(db, roomId, now);
      const { rows } = await db.query(
        `SELECT * FROM orbit_covers
         WHERE room_id=$1 AND revision=$2
         ORDER BY created_at DESC, id DESC LIMIT 100`,
        [roomId, room.revision]);
      // B46-A BA46-2: block hiding was absent here (since-left
      // BA45-6 parity): a viewer blocking the owner/coverer
      // (or blocked by them) still saw the task label, meetup
      // and coverer. Parties keep their own cover (they may
      // still need to end it); non-parties see nothing.
      const { rows: blockRows } = await db.query(
        `SELECT actor, target FROM orbit_blocks
         WHERE actor=$1 OR target=$1`, [principal.accountId]);
      const blockedSet = new Set(blockRows.map((r) =>
        r.actor === principal.accountId ? r.target : r.actor));
      const covers = [];
      for (const row of rows)
        if (visible(row, principal.accountId) &&
            (parties(row, principal.accountId) ||
             (!blockedSet.has(row.owner) &&
              !(row.coverer && blockedSet.has(row.coverer)))))
          covers.push(await view(db, row, principal.accountId));
      return { covers, asOf: new Date(now) };
    });
  }

  return { offer, claim, accept, decline, end, list };
}
