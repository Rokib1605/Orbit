// B59-B F50 Promise Pact: group commitment, shared budget, behind flag f50_promise_pact (default OFF
// every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). Queue pri 52. 0/56.
//
// Host opens with a shared minute budget, members
// join with pledges, a pledge exceeding the
// remaining budget is refused (budget-conflict
// check). Check-ins surface as aggregate kept/missed
// counts only -- no per-person score, ranking or
// shaming list exists. End/expiry delete
// participants, label nulled. Label server-readable
// plaintext until P01+P02+P06.
import { createHash, randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
const snap = (read) => {
  try { return read(); }
  catch (e) {
    if (e instanceof NetworkFailure) throw e;
    check(false);
  }
};
const uuidOk = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
// Code-point caps + well-formed (BB56-1 parity).
const textOk = (v, min, max) => typeof v === "string" &&
  v.isWellFormed() &&
  [...v].length >= min && [...v].length <= max &&
  (min === 0 || v.trim() === v) &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/u.test(v);
export const PACT_TTL_MIN = 300;
export const PACT_TTL_MAX = 2592000;
export const PACT_CAP = 32;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function promisePactService(database, resolve,
    clock = Date.now) {
  // B60-A BA60-3: database.transaction was re-read per
  // op, so swapping it after wiring retargeted every
  // op, and shapeless/array wiring crashed raw or was
  // laundered (BA59-3 parity). Pin transaction
  // (intrinsic bind) + resolve exactly once.
  let pinnedTx = null;
  try {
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
  const nowMs = () => {
    let now;
    try { now = clock(); } catch { now = NaN; }
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15 &&
      new Date(now).getUTCFullYear() >= 1000 &&
      new Date(now + PACT_TTL_MAX * 1000)
        .getUTCFullYear() <= 9999, "unavailable");
    return now;
  };
  const resolveSnap = async (db, access) => {
    const raw = await resolveFn(db, access);
    let accountId, deviceId;
    try { accountId = raw?.accountId; deviceId = raw?.deviceId; }
    catch { accountId = null; deviceId = null; }
    check(uuidOk(accountId) && uuidOk(deviceId), "sign_in");
    return { accountId, deviceId };
  };
  const exact = (data, keys) => snap(() => {
    check(data && typeof data === "object" &&
      !Array.isArray(data));
    check(Object.keys(data).length === keys.length &&
      keys.every((k) => Object.hasOwn(data, k)));
    return Object.fromEntries(keys.map((k) => [k, data[k]]));
  });
  // Lock order: resolve -> 152 account -> 152 room.
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187152, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187152, hashtext($1))",
      [`r:${room}`]);
  };
  const memberList = async (db, room) => {
    const r = await one(db,
      `SELECT id FROM orbit_rooms
       WHERE id=$1 AND kind='group' AND NOT closed`, [room]);
    if (!r) return null;
    const rows = (await db.query(
      `SELECT account_id FROM orbit_members
       WHERE room_id=$1 AND active ORDER BY account_id`,
      [room])).rows;
    return rows.map((m) => m.account_id);
  };
  const members = async (db, p, room) => {
    const list = await memberList(db, room);
    check(list && list.includes(p.accountId), "unavailable");
    return list;
  };
  const byId = (db, room, id) => one(db,
    `SELECT * FROM orbit_pact_sessions
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  const participant = (db, session, accountId) => one(db,
    `SELECT * FROM orbit_pact_participants
     WHERE session_id=$1 AND account_id=$2`,
    [session, accountId]);
  const terminate = async (db, row, state, now) => {
    await db.query(
      `DELETE FROM orbit_pact_participants
       WHERE session_id=$1`, [row.id]);
    const updated = await one(db,
      `UPDATE orbit_pact_sessions
       SET state=$2, label=NULL, terminal_at=$3
       WHERE id=$1 AND state='open' RETURNING *`,
      [row.id, state, new Date(now)]);
    return updated ?? { ...row, state, label: null };
  };
  const settle = async (db, row, now) => {
    if (!row || row.state !== "open" ||
        +new Date(row.expires_at) > now) return row;
    return terminate(db, row, "expired", now);
  };
  const preSettle = async (access, room, session) => {
    await transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const row = await byId(db, room, session);
      if (!row) return;
      const own = await participant(db, row.id, p.accountId);
      const list = await memberList(db, room);
      if (row.host === p.accountId || own ||
          (list && list.includes(p.accountId)))
        await settle(db, row, nowMs());
    });
  };
  // B60-A BA60-2: open had no pre-settle, so a refused
  // open rolled back expiry settlement and retained
  // the expired label (BA59-2 parity). Committed
  // pre-settle: own prior + live room rows, active
  // members only (foreign neither mutates nor oracles).
  const preSettleOpen = async (access, room, clientId) => {
    await transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_pact_sessions
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, clientId]);
      if (prior) await settle(db, prior, now);
      const list = await memberList(db, room);
      if (!list || !list.includes(p.accountId)) return;
      const rows = (await db.query(
        `SELECT * FROM orbit_pact_sessions
         WHERE room_id=$1 AND state IN ('open')
         FOR UPDATE`, [room])).rows;
      for (const row of rows) await settle(db, row, now);
    });
  };
  const shape = (row, duplicate, extra = {}) => ({
    id: row.id, room: row.room_id, state: row.state,
    label: row.label, budgetMinutes: row.budget_minutes,
    expiresAt: new Date(row.expires_at).toISOString(),
    ...extra,
    ...(duplicate === undefined ? {} : { duplicate }),
  });
  const pledgedTotal = async (db, session) => {
    const agg = await one(db,
      `SELECT coalesce(sum(pledge_minutes),0)::int AS n
       FROM orbit_pact_participants
       WHERE session_id=$1 AND state='active'`, [session]);
    return agg.n;
  };

  async function open(access, data) {
    const input = exact(data, ["room", "clientId", "label",
      "budgetMinutes", "ttlSeconds"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      textOk(input.label, 1, 80) &&
      Number.isInteger(input.budgetMinutes) &&
      input.budgetMinutes >= 1 &&
      input.budgetMinutes <= 100000 &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= PACT_TTL_MIN &&
      input.ttlSeconds <= PACT_TTL_MAX);
    const payloadHash = hashOf([input.room, input.label,
      input.budgetMinutes, input.ttlSeconds]);
    await preSettleOpen(access, input.room, input.clientId);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_pact_sessions
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(await settle(db, prior, now), true);
      }
      const rows = (await db.query(
        `SELECT * FROM orbit_pact_sessions
         WHERE room_id=$1 AND state='open' FOR UPDATE`,
        [input.room])).rows;
      for (const row of rows) await settle(db, row, now);
      const still = await one(db,
        `SELECT count(*)::int AS n FROM orbit_pact_sessions
         WHERE room_id=$1 AND state='open'`, [input.room]);
      check(still.n === 0, "id_conflict");
      const row = await one(db,
        `INSERT INTO orbit_pact_sessions
           (id, room_id, host, client_id, payload_hash,
            label, budget_minutes, state, created_at,
            expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'open',$8,$9)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.clientId, payloadHash, input.label,
          input.budgetMinutes, new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      return shape(row, false);
    });
  }

  // Join with a pledge; budget-conflict check refuses
  // a pledge exceeding the remaining shared budget.
  async function join(access, data) {
    const input = exact(data,
      ["room", "session", "clientId", "pledgeMinutes"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      uuidOk(input.clientId) &&
      Number.isInteger(input.pledgeMinutes) &&
      input.pledgeMinutes >= 1 &&
      input.pledgeMinutes <= 100000);
    const payloadHash = hashOf([input.session,
      input.pledgeMinutes]);
    await preSettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.state === "open", "unavailable");
      const own = await participant(db, row.id, p.accountId);
      if (own?.state === "active") {
        // B60-A BA60-1: duplicate swallowed a clientId
        // spent on another session and a changed
        // pledge (BA59-1 parity).
        check(own.payload_hash === payloadHash,
          "id_conflict");
        const spent = await one(db,
          `SELECT session_id FROM orbit_pact_participants
           WHERE account_id=$1 AND client_id=$2`,
          [p.accountId, input.clientId]);
        check(!spent || spent.session_id === row.id,
          "id_conflict");
        return { room: input.room, session: row.id,
          state: row.state, joined: true, duplicate: true,
          pledgeMinutes: own.pledge_minutes };
      }
      const reused = await one(db,
        `SELECT session_id FROM orbit_pact_participants
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      check(!reused, "id_conflict");
      const agg = await one(db,
        `SELECT count(*)::int AS n
         FROM orbit_pact_participants
         WHERE session_id=$1 AND state='active'`, [row.id]);
      check(agg.n < PACT_CAP, "rate_limited");
      const pledged = await pledgedTotal(db, row.id);
      // Budget conflict: pledge must fit remaining.
      check(pledged + input.pledgeMinutes <=
        row.budget_minutes, "invalid_request");
      if (own) {
        await db.query(
          `UPDATE orbit_pact_participants
           SET state='active', client_id=$3,
               payload_hash=$4, pledge_minutes=$5,
               checkin=NULL, joined_at=$6
           WHERE session_id=$1 AND account_id=$2`,
          [row.id, p.accountId, input.clientId,
            payloadHash, input.pledgeMinutes,
            new Date(now)]);
      } else {
        await db.query(
          `INSERT INTO orbit_pact_participants
             (session_id, account_id, client_id,
              payload_hash, pledge_minutes, state,
              joined_at)
           VALUES($1,$2,$3,$4,$5,'active',$6)`,
          [row.id, p.accountId, input.clientId,
            payloadHash, input.pledgeMinutes,
            new Date(now)]);
      }
      return { room: input.room, session: row.id,
        state: row.state, joined: true, duplicate: false,
        pledgeMinutes: input.pledgeMinutes,
        pledgedMinutes: pledged + input.pledgeMinutes,
        remainingMinutes: row.budget_minutes -
          pledged - input.pledgeMinutes };
    });
  }

  // Own check-in only; aggregate counts in state, no
  // per-person outcome list (no shaming/public score).
  async function checkin(access, data) {
    const input = exact(data, ["room", "session", "kept"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      typeof input.kept === "boolean");
    await preSettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.state === "open", "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own?.state === "active", "unavailable");
      const value = input.kept ? "kept" : "missed";
      await db.query(
        `UPDATE orbit_pact_participants SET checkin=$3
         WHERE session_id=$1 AND account_id=$2`,
        [row.id, p.accountId, value]);
      return { room: input.room, session: row.id,
        state: row.state, ownCheckin: value };
    });
  }

  async function state(access, data) {
    const input = exact(data, ["room", "session"]);
    check(uuidOk(input.room) && uuidOk(input.session));
    await preSettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row, "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(row.host === p.accountId ||
        own?.state === "active" ||
        (own && row.state !== "open"), "unavailable");
      const agg = await one(db,
        `SELECT count(*)::int AS participants,
           coalesce(sum(pledge_minutes),0)::int AS pledged,
           count(*) FILTER (WHERE checkin='kept')::int
             AS kept,
           count(*) FILTER (WHERE checkin='missed')::int
             AS missed
         FROM orbit_pact_participants
         WHERE session_id=$1 AND state='active'`, [row.id]);
      return shape(row, undefined, {
        participantCount: agg.participants,
        pledgedMinutes: agg.pledged,
        remainingMinutes: row.budget_minutes - agg.pledged,
        keptCount: agg.kept, missedCount: agg.missed,
        ownCheckin: own?.checkin ?? null,
        ownPledgeMinutes: own?.state === "active"
          ? own.pledge_minutes : null });
    });
  }

  async function leave(access, data) {
    const input = exact(data, ["room", "session"]);
    check(uuidOk(input.room) && uuidOk(input.session));
    await preSettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row, "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own, "unavailable");
      if (own.state !== "active")
        return { room: input.room, session: row.id,
          state: row.state, left: false };
      await db.query(
        `UPDATE orbit_pact_participants
         SET state='left', checkin=NULL
         WHERE session_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      return { room: input.room, session: row.id,
        state: row.state, left: true };
    });
  }

  async function end(access, data) {
    const input = exact(data, ["room", "session"]);
    check(uuidOk(input.room) && uuidOk(input.session));
    await preSettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.host === p.accountId, "unavailable");
      if (row.state !== "open")
        return { room: input.room, session: row.id,
          state: row.state, ended: false };
      await terminate(db, row, "ended", now);
      return { room: input.room, session: row.id,
        state: "ended", ended: true };
    });
  }

  return { open, join, checkin, state, leave, end };
}
