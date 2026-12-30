// B59-B F54 Borrow Board: lend/return board, behind flag f54_borrow_board (default OFF
// every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). Queue pri 54. 0/56.
//
// Lender lists an item, borrower claims, borrower
// marks returned, lender confirms close -- two-step
// completion neither side can fake. No money,
// deposit or payment field exists. Reminders are
// opt-in only and this core dispatches nothing
// (remindersDispatched:false). Item nulled at
// terminal, plaintext until P01+P02+P06.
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
export const BORROW_TTL_MIN = 300;
export const BORROW_TTL_MAX = 2592000;
export const BORROW_CAP = 10;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function borrowBoardService(database, resolve,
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
      new Date(now + BORROW_TTL_MAX * 1000)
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
  // Lock order: resolve -> 154 account -> 154 room.
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187154, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187154, hashtext($1))",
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
    `SELECT * FROM orbit_borrow_listings
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  const live = (row) => row && ["listed", "claimed",
    "returned"].includes(row.state);
  const terminate = async (db, row, state, now) => {
    const updated = await one(db,
      `UPDATE orbit_borrow_listings
       SET state=$2, item=NULL, terminal_at=$3
       WHERE id=$1
         AND state IN ('listed','claimed','returned')
       RETURNING *`,
      [row.id, state, new Date(now)]);
    return updated ?? { ...row, state, item: null };
  };
  const settle = async (db, row, now) => {
    if (!live(row) || +new Date(row.expires_at) > now)
      return row;
    return terminate(db, row, "expired", now);
  };
  const preSettle = async (access, room, listing) => {
    await transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const row = await byId(db, room, listing);
      if (!row) return;
      const list = await memberList(db, room);
      if (row.lender === p.accountId ||
          row.borrower === p.accountId ||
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
        `SELECT * FROM orbit_borrow_listings
         WHERE lender=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, clientId]);
      if (prior) await settle(db, prior, now);
      const rows = (await db.query(
        `SELECT * FROM orbit_borrow_listings
         WHERE room_id=$1 AND lender=$2
           AND state IN ('listed','claimed','returned') FOR UPDATE`,
        [room, p.accountId])).rows;
      for (const row of rows) await settle(db, row, now);
    });
  };
  const shape = (row, duplicate) => ({
    id: row.id, room: row.room_id, state: row.state,
    lender: row.lender, borrower: row.borrower,
    item: row.item,
    remindersOptIn: row.reminders_opt_in,
    remindersDispatched: false, moneyMovement: false,
    expiresAt: new Date(row.expires_at).toISOString(),
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function post(access, data) {
    const input = exact(data, ["room", "clientId", "item",
      "remindersOptIn", "ttlSeconds"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      textOk(input.item, 1, 120) &&
      typeof input.remindersOptIn === "boolean" &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= BORROW_TTL_MIN &&
      input.ttlSeconds <= BORROW_TTL_MAX);
    const payloadHash = hashOf([input.room, input.item,
      input.remindersOptIn, input.ttlSeconds]);
    await preSettleOpen(access, input.room, input.clientId);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_borrow_listings
         WHERE lender=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(await settle(db, prior, now), true);
      }
      const agg = await one(db,
        `SELECT count(*)::int AS n FROM orbit_borrow_listings
         WHERE room_id=$1 AND lender=$2
           AND state IN ('listed','claimed','returned')`,
        [input.room, p.accountId]);
      check(agg.n < BORROW_CAP, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_borrow_listings
           (id, room_id, lender, client_id, payload_hash,
            item, reminders_opt_in, state, created_at,
            expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'listed',$8,$9)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.clientId, payloadHash, input.item,
          input.remindersOptIn, new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      return shape(row, false);
    });
  }

  async function claim(access, data) {
    const input = exact(data,
      ["room", "listing", "clientId"]);
    check(uuidOk(input.room) && uuidOk(input.listing) &&
      uuidOk(input.clientId));
    await preSettle(access, input.room, input.listing);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.listing), now);
      check(row, "unavailable");
      const prior = await one(db,
        `SELECT * FROM orbit_borrow_claims
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      if (prior) {
        // B60-A BA60-5: released/terminal claim replay
        // (favour parity); release keeps a tombstone.
        check(prior.listing_id === row.id &&
          row.borrower === p.accountId &&
          ["claimed", "returned", "closed"]
            .includes(row.state), "id_conflict");
        return { ...shape(row, true), claimed: true };
      }
      check(row.state === "listed" &&
        row.lender !== p.accountId, "unavailable");
      const tomb = await one(db,
        `SELECT listing_id FROM orbit_borrow_claims
         WHERE listing_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      if (tomb)
        await db.query(
          `UPDATE orbit_borrow_claims
           SET client_id=$3, created_at=$4
           WHERE listing_id=$1 AND account_id=$2`,
          [row.id, p.accountId, input.clientId,
            new Date(now)]);
      else
        await db.query(
          `INSERT INTO orbit_borrow_claims
             (listing_id, account_id, client_id, created_at)
           VALUES($1,$2,$3,$4)`,
          [row.id, p.accountId, input.clientId,
            new Date(now)]);
      const updated = await one(db,
        `UPDATE orbit_borrow_listings
         SET state='claimed', borrower=$2 WHERE id=$1
         RETURNING *`, [row.id, p.accountId]);
      return { ...shape(updated, false), claimed: true };
    });
  }

  // Borrower marks returned; lender confirms close.
  // Two-step so neither side can fake completion.
  // No membership needed (cleanup path).
  async function returnItem(access, data) {
    const input = exact(data, ["room", "listing"]);
    check(uuidOk(input.room) && uuidOk(input.listing));
    await preSettle(access, input.room, input.listing);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.listing), now);
      check(row && row.borrower === p.accountId,
        "unavailable");
      if (row.state === "returned" || row.state === "closed")
        return { room: input.room, listing: row.id,
          state: row.state, returned: false };
      check(row.state === "claimed", "unavailable");
      await db.query(
        `UPDATE orbit_borrow_listings SET state='returned'
         WHERE id=$1`, [row.id]);
      return { room: input.room, listing: row.id,
        state: "returned", returned: true };
    });
  }

  async function confirm(access, data) {
    const input = exact(data, ["room", "listing"]);
    check(uuidOk(input.room) && uuidOk(input.listing));
    await preSettle(access, input.room, input.listing);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.listing), now);
      check(row && row.lender === p.accountId,
        "unavailable");
      if (row.state === "closed")
        return { room: input.room, listing: row.id,
          state: row.state, confirmed: false };
      check(row.state === "returned", "unavailable");
      await terminate(db, row, "closed", now);
      return { room: input.room, listing: row.id,
        state: "closed", confirmed: true };
    });
  }

  // Lender withdraws an unclaimed listing; borrower
  // releases a claim back to listed.
  async function withdraw(access, data) {
    const input = exact(data, ["room", "listing"]);
    check(uuidOk(input.room) && uuidOk(input.listing));
    await preSettle(access, input.room, input.listing);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.listing), now);
      check(row && (row.lender === p.accountId ||
        row.borrower === p.accountId), "unavailable");
      if (!live(row))
        return { room: input.room, listing: row.id,
          state: row.state, withdrawn: false };
      if (row.borrower === p.accountId &&
          row.state === "claimed") {
        // Keep the claim row as a release tombstone
        // (BA60-5); a fresh claim updates its clientId.
        void 0;
        await db.query(
          `UPDATE orbit_borrow_listings
           SET state='listed', borrower=NULL WHERE id=$1`,
          [row.id]);
        return { room: input.room, listing: row.id,
          state: "listed", withdrawn: false,
          released: true };
      }
      check(row.lender === p.accountId &&
        row.state === "listed", "unavailable");
      await terminate(db, row, "withdrawn", now);
      return { room: input.room, listing: row.id,
        state: "withdrawn", withdrawn: true };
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
        `SELECT * FROM orbit_borrow_listings
         WHERE room_id=$1
           AND state IN ('listed','claimed','returned')
         ORDER BY created_at, id FOR UPDATE`,
        [input.room])).rows;
      const listings = [];
      for (const row of rows) {
        const settled = await settle(db, row, now);
        if (live(settled)) listings.push(shape(settled));
      }
      return { room: input.room, listings,
        remindersDispatched: false, moneyMovement: false };
    });
  }

  return { post, claim, return: returnItem, confirm,
    withdraw, state };
}
