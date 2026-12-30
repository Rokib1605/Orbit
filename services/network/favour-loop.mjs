// B59-B F39 Favour Loop: room favour requests, behind flag f39_favour_loop (default OFF
// every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). Queue pri 50. 0/56.
//
// A member asks a favour, another claims and does
// it; done favours form helper->requester edges and
// state reports circular-approval loops (directed
// cycles) as a boolean + shortest length only. No
// money, points, ranking, obligation score or
// pressure design exists -- a money/points field is
// refused by exact shape. Label nulled at terminal.
// Label server-readable plaintext until P01+P02+P06.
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
export const FAVOUR_TTL_MIN = 300;
export const FAVOUR_TTL_MAX = 604800;
export const FAVOUR_CAP = 10;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function favourLoopService(database, resolve,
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
      new Date(now + FAVOUR_TTL_MAX * 1000)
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
  // Lock order: resolve -> 150 account -> 150 room.
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187150, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187150, hashtext($1))",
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
    `SELECT * FROM orbit_favour_requests
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  const live = (row) => row &&
    (row.state === "open" || row.state === "claimed");
  const terminate = async (db, row, state, now) => {
    const updated = await one(db,
      `UPDATE orbit_favour_requests
       SET state=$2, label=NULL, terminal_at=$3
       WHERE id=$1 AND state IN ('open','claimed')
       RETURNING *`,
      [row.id, state, new Date(now)]);
    return updated ?? { ...row, state, label: null };
  };
  const settle = async (db, row, now) => {
    if (!live(row) || +new Date(row.expires_at) > now)
      return row;
    return terminate(db, row, "expired", now);
  };
  // Pre-settle committed (BB56-3 parity), tied only.
  const preSettle = async (access, room, favour) => {
    await transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const row = await byId(db, room, favour);
      if (!row) return;
      const list = await memberList(db, room);
      if (row.requester === p.accountId ||
          row.helper === p.accountId ||
          (list && list.includes(p.accountId)))
        await settle(db, row, nowMs());
    });
  };
  // B60-A BA60-2: expired own rows counted toward
  // the cap and a refused creation retained their
  // text past expiry (BA59-2 parity). Committed
  // pre-settle of own prior + own live rows in room.
  const preSettleOpen = async (access, room, clientId) => {
    await transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_favour_requests
         WHERE requester=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, clientId]);
      if (prior) await settle(db, prior, now);
      const rows = (await db.query(
        `SELECT * FROM orbit_favour_requests
         WHERE room_id=$1 AND requester=$2
           AND state IN ('open','claimed') FOR UPDATE`,
        [room, p.accountId])).rows;
      for (const row of rows) await settle(db, row, now);
    });
  };
  const shape = (row, duplicate) => ({
    id: row.id, room: row.room_id, state: row.state,
    requester: row.requester, helper: row.helper,
    label: row.label, moneyMovement: false,
    expiresAt: new Date(row.expires_at).toISOString(),
    ...(duplicate === undefined ? {} : { duplicate }),
  });
  // Circular-approval detection over DONE favours:
  // edge helper -> requester. A loop is a directed
  // cycle of length >= 2. Celebratory only: the
  // result is a boolean + shortest loop length, no
  // score, ranking or obligation is derived.
  const loopInfo = (edges) => {
    const adj = new Map();
    for (const [from, to] of edges) {
      if (!adj.has(from)) adj.set(from, new Set());
      adj.get(from).add(to);
    }
    let best = null;
    for (const start of adj.keys()) {
      const seen = new Map([[start, 0]]);
      const queue = [start];
      while (queue.length) {
        const cur = queue.shift();
        for (const next of adj.get(cur) ?? []) {
          if (next === start) {
            const len = seen.get(cur) + 1;
            if (len >= 2 && (best === null || len < best))
              best = len;
          } else if (!seen.has(next)) {
            seen.set(next, seen.get(cur) + 1);
            queue.push(next);
          }
        }
      }
    }
    return { loopDetected: best !== null,
      loopLength: best };
  };

  async function offer(access, data) {
    const input = exact(data,
      ["room", "clientId", "label", "ttlSeconds"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      textOk(input.label, 1, 120) &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= FAVOUR_TTL_MIN &&
      input.ttlSeconds <= FAVOUR_TTL_MAX);
    const payloadHash = hashOf([input.room, input.label,
      input.ttlSeconds]);
    await preSettleOpen(access, input.room, input.clientId);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_favour_requests
         WHERE requester=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(await settle(db, prior, now), true);
      }
      const agg = await one(db,
        `SELECT count(*)::int AS n FROM orbit_favour_requests
         WHERE room_id=$1 AND requester=$2
           AND state IN ('open','claimed')`,
        [input.room, p.accountId]);
      check(agg.n < FAVOUR_CAP, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_favour_requests
           (id, room_id, requester, client_id,
            payload_hash, label, state, created_at,
            expires_at)
         VALUES($1,$2,$3,$4,$5,$6,'open',$7,$8)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.clientId, payloadHash, input.label,
          new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      return shape(row, false);
    });
  }

  async function claim(access, data) {
    const input = exact(data, ["room", "favour", "clientId"]);
    check(uuidOk(input.room) && uuidOk(input.favour) &&
      uuidOk(input.clientId));
    await preSettle(access, input.room, input.favour);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.favour), now);
      check(row, "unavailable");
      const prior = await one(db,
        `SELECT * FROM orbit_favour_claims
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      if (prior) {
        // B60-A BA60-5: a released/terminal claim
        // replay reported claimed success and (release
        // deleted the row) could resurrect the claim.
        // Release now keeps the row as a tombstone.
        check(prior.favour_id === row.id &&
          row.helper === p.accountId &&
          (row.state === "claimed" || row.state === "done"),
          "id_conflict");
        return { ...shape(row, true), claimed: true };
      }
      check(row.state === "open" &&
        row.requester !== p.accountId, "unavailable");
      const tomb = await one(db,
        `SELECT favour_id FROM orbit_favour_claims
         WHERE favour_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      if (tomb)
        await db.query(
          `UPDATE orbit_favour_claims
           SET client_id=$3, created_at=$4
           WHERE favour_id=$1 AND account_id=$2`,
          [row.id, p.accountId, input.clientId,
            new Date(now)]);
      else
        await db.query(
          `INSERT INTO orbit_favour_claims
             (favour_id, account_id, client_id, created_at)
           VALUES($1,$2,$3,$4)`,
          [row.id, p.accountId, input.clientId,
            new Date(now)]);
      const updated = await one(db,
        `UPDATE orbit_favour_requests
         SET state='claimed', helper=$2 WHERE id=$1
         RETURNING *`, [row.id, p.accountId]);
      return { ...shape(updated, false), claimed: true };
    });
  }

  // Helper marks done; requester confirms by the same
  // op. Either party, no membership needed (cleanup
  // path), label nulled at done.
  async function done(access, data) {
    const input = exact(data, ["room", "favour"]);
    check(uuidOk(input.room) && uuidOk(input.favour));
    await preSettle(access, input.room, input.favour);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.favour), now);
      check(row && (row.requester === p.accountId ||
        row.helper === p.accountId), "unavailable");
      if (row.state === "done")
        return { room: input.room, favour: row.id,
          state: row.state, done: false };
      check(row.state === "claimed", "unavailable");
      await terminate(db, row, "done", now);
      return { room: input.room, favour: row.id,
        state: "done", done: true };
    });
  }

  // Requester cancels before done; helper releases a
  // claim back to open. No membership needed.
  async function cancel(access, data) {
    const input = exact(data, ["room", "favour"]);
    check(uuidOk(input.room) && uuidOk(input.favour));
    await preSettle(access, input.room, input.favour);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.favour), now);
      check(row && (row.requester === p.accountId ||
        row.helper === p.accountId), "unavailable");
      if (!live(row))
        return { room: input.room, favour: row.id,
          state: row.state, cancelled: false };
      if (row.helper === p.accountId &&
          row.requester !== p.accountId) {
        // Keep the claim row as a release tombstone
        // (BA60-5); a fresh claim updates its clientId.
        void 0;
        await db.query(
          `UPDATE orbit_favour_requests
           SET state='open', helper=NULL WHERE id=$1`,
          [row.id]);
        return { room: input.room, favour: row.id,
          state: "open", cancelled: false, released: true };
      }
      await terminate(db, row, "cancelled", now);
      return { room: input.room, favour: row.id,
        state: "cancelled", cancelled: true };
    });
  }

  async function state(access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const rows = (await db.query(
        `SELECT * FROM orbit_favour_requests
         WHERE room_id=$1 AND state IN ('open','claimed')
         ORDER BY created_at, id FOR UPDATE`,
        [input.room])).rows;
      const favours = [];
      for (const row of rows) {
        const settled = await settle(db, row, now);
        if (live(settled)) favours.push(shape(settled));
      }
      const doneRows = (await db.query(
        `SELECT requester, helper FROM orbit_favour_requests
         WHERE room_id=$1 AND state='done'
           AND helper IS NOT NULL`, [input.room])).rows;
      const loops = loopInfo(doneRows.map(
        (r) => [r.helper, r.requester]));
      return { room: input.room, favours,
        doneCount: doneRows.length, ...loops,
        moneyMovement: false };
    });
  }

  return { offer, claim, done, cancel, state };
}
