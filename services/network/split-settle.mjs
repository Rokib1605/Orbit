// B59-B F45 Split and Settle: integer expense balancing, behind flag f45_split_settle (default OFF
// every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). Queue pri 51. 0/56.
//
// Payer opens a ledger (integer minor units only,
// floats refused), members declare own shares,
// settle requires >=2 shares summing EXACTLY to the
// total. Dispute blocks settle, payer total edits
// are append-only trail entries clearing dispute.
// No money moves and no payment field exists
// (moneyMovement:false everywhere). Label/reasons
// nulled at terminal, plaintext until P01+P02+P06.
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
export const SPLIT_TTL_MIN = 300;
export const SPLIT_TTL_MAX = 2592000;
export const SPLIT_CAP = 10;
export const SPLIT_PARTICIPANT_CAP = 32;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function splitSettleService(database, resolve,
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
      new Date(now + SPLIT_TTL_MAX * 1000)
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
  // Lock order: resolve -> 151 account -> 151 room.
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187151, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187151, hashtext($1))",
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
    `SELECT * FROM orbit_split_ledgers
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  const live = (row) => row &&
    (row.state === "open" || row.state === "disputed");
  const terminate = async (db, row, state, now) => {
    await db.query(
      `UPDATE orbit_split_trail SET reason=NULL
       WHERE split_id=$1`, [row.id]);
    const updated = await one(db,
      `UPDATE orbit_split_ledgers
       SET state=$2, label=NULL, terminal_at=$3
       WHERE id=$1 AND state IN ('open','disputed')
       RETURNING *`,
      [row.id, state, new Date(now)]);
    return updated ?? { ...row, state, label: null };
  };
  const settle = async (db, row, now) => {
    if (!live(row) || +new Date(row.expires_at) > now)
      return row;
    return terminate(db, row, "expired", now);
  };
  const preSettle = async (access, room, split) => {
    await transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const row = await byId(db, room, split);
      if (!row) return;
      const list = await memberList(db, room);
      if (row.payer === p.accountId ||
          (list && list.includes(p.accountId)))
        await settle(db, row, nowMs());
    });
  };
  const sharesOf = async (db, split) => (await db.query(
    `SELECT account_id, share_minor FROM orbit_split_shares
     WHERE split_id=$1 ORDER BY account_id`, [split])).rows;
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
        `SELECT * FROM orbit_split_ledgers
         WHERE payer=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, clientId]);
      if (prior) await settle(db, prior, now);
      const rows = (await db.query(
        `SELECT * FROM orbit_split_ledgers
         WHERE room_id=$1 AND payer=$2
           AND state IN ('open','disputed') FOR UPDATE`,
        [room, p.accountId])).rows;
      for (const row of rows) await settle(db, row, now);
    });
  };
  const shape = (row, duplicate, extra = {}) => ({
    id: row.id, room: row.room_id, state: row.state,
    payer: row.payer, label: row.label,
    currency: row.currency,
    totalMinor: Number(row.total_minor),
    moneyMovement: false,
    expiresAt: new Date(row.expires_at).toISOString(),
    ...extra,
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function open(access, data) {
    const input = exact(data, ["room", "clientId", "label",
      "currency", "totalMinor", "ttlSeconds"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      textOk(input.label, 1, 80) &&
      typeof input.currency === "string" &&
      /^[A-Z]{3}$/.test(input.currency) &&
      Number.isSafeInteger(input.totalMinor) &&
      input.totalMinor >= 1 &&
      input.totalMinor <= 1000000000 &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= SPLIT_TTL_MIN &&
      input.ttlSeconds <= SPLIT_TTL_MAX);
    const payloadHash = hashOf([input.room, input.label,
      input.currency, input.totalMinor, input.ttlSeconds]);
    await preSettleOpen(access, input.room, input.clientId);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_split_ledgers
         WHERE payer=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(await settle(db, prior, now), true);
      }
      const agg = await one(db,
        `SELECT count(*)::int AS n FROM orbit_split_ledgers
         WHERE room_id=$1 AND payer=$2
           AND state IN ('open','disputed')`,
        [input.room, p.accountId]);
      check(agg.n < SPLIT_CAP, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_split_ledgers
           (id, room_id, payer, client_id, payload_hash,
            label, currency, total_minor, state,
            created_at, expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,'open',$9,$10)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.clientId, payloadHash, input.label,
          input.currency, input.totalMinor, new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      return shape(row, false);
    });
  }

  // Own share only, integer minor units; re-declaring
  // with a fresh clientId updates own share.
  async function share(access, data) {
    const input = exact(data,
      ["room", "split", "clientId", "shareMinor"]);
    check(uuidOk(input.room) && uuidOk(input.split) &&
      uuidOk(input.clientId) &&
      Number.isSafeInteger(input.shareMinor) &&
      input.shareMinor >= 0 &&
      input.shareMinor <= 1000000000);
    const payloadHash = hashOf([input.split,
      input.shareMinor]);
    await preSettle(access, input.room, input.split);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.split), now);
      check(row, "unavailable");
      const prior = await one(db,
        `SELECT * FROM orbit_split_shares
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash &&
          prior.split_id === row.id, "id_conflict");
        return { room: input.room, split: row.id,
          state: row.state, duplicate: true };
      }
      check(row.state === "open", "unavailable");
      const own = await one(db,
        `SELECT * FROM orbit_split_shares
         WHERE split_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      if (own) {
        await db.query(
          `UPDATE orbit_split_shares
           SET client_id=$3, payload_hash=$4, share_minor=$5
           WHERE split_id=$1 AND account_id=$2`,
          [row.id, p.accountId, input.clientId,
            payloadHash, input.shareMinor]);
      } else {
        const agg = await one(db,
          `SELECT count(*)::int AS n FROM orbit_split_shares
           WHERE split_id=$1`, [row.id]);
        check(agg.n < SPLIT_PARTICIPANT_CAP, "rate_limited");
        await db.query(
          `INSERT INTO orbit_split_shares
             (split_id, account_id, client_id, payload_hash,
              share_minor, created_at)
           VALUES($1,$2,$3,$4,$5,$6)`,
          [row.id, p.accountId, input.clientId, payloadHash,
            input.shareMinor, new Date(now)]);
      }
      return { room: input.room, split: row.id,
        state: row.state, duplicate: false };
    });
  }

  // Any member participant may dispute; settle is
  // blocked until payer edits (trail) or cancels.
  async function dispute(access, data) {
    const input = exact(data,
      ["room", "split", "clientId", "reason"]);
    check(uuidOk(input.room) && uuidOk(input.split) &&
      uuidOk(input.clientId) && textOk(input.reason, 1, 200));
    const payloadHash = hashOf([input.split, "dispute",
      input.reason]);
    await preSettle(access, input.room, input.split);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.split), now);
      check(row, "unavailable");
      const prior = await one(db,
        `SELECT * FROM orbit_split_trail
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash &&
          prior.split_id === row.id, "id_conflict");
        return { room: input.room, split: row.id,
          state: row.state, duplicate: true };
      }
      check(row.state === "open", "unavailable");
      const own = await one(db,
        `SELECT account_id FROM orbit_split_shares
         WHERE split_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      check(own || row.payer === p.accountId, "unavailable");
      await db.query(
        `INSERT INTO orbit_split_trail
           (id, split_id, account_id, client_id,
            payload_hash, kind, reason, created_at)
         VALUES($1,$2,$3,$4,$5,'dispute',$6,$7)`,
        [randomUUID(), row.id, p.accountId,
          input.clientId, payloadHash, input.reason,
          new Date(now)]);
      await db.query(
        `UPDATE orbit_split_ledgers SET state='disputed'
         WHERE id=$1`, [row.id]);
      return { room: input.room, split: row.id,
        state: "disputed", duplicate: false };
    });
  }

  // Payer edit of total: append-only trail, clears
  // dispute back to open. Shares unchanged, so exact
  // balancing is re-checked at settle.
  async function edit(access, data) {
    const input = exact(data,
      ["room", "split", "clientId", "totalMinor"]);
    check(uuidOk(input.room) && uuidOk(input.split) &&
      uuidOk(input.clientId) &&
      Number.isSafeInteger(input.totalMinor) &&
      input.totalMinor >= 1 &&
      input.totalMinor <= 1000000000);
    const payloadHash = hashOf([input.split, "edit_total",
      input.totalMinor]);
    await preSettle(access, input.room, input.split);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.split), now);
      check(row && row.payer === p.accountId, "unavailable");
      const prior = await one(db,
        `SELECT * FROM orbit_split_trail
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash &&
          prior.split_id === row.id, "id_conflict");
        return { room: input.room, split: row.id,
          state: row.state, duplicate: true };
      }
      check(live(row), "unavailable");
      await db.query(
        `INSERT INTO orbit_split_trail
           (id, split_id, account_id, client_id,
            payload_hash, kind, old_total_minor,
            new_total_minor, created_at)
         VALUES($1,$2,$3,$4,$5,'edit_total',$6,$7,$8)`,
        [randomUUID(), row.id, p.accountId,
          input.clientId, payloadHash,
          Number(row.total_minor), input.totalMinor,
          new Date(now)]);
      await db.query(
        `UPDATE orbit_split_ledgers
         SET total_minor=$2, state='open' WHERE id=$1`,
        [row.id, input.totalMinor]);
      return { room: input.room, split: row.id,
        state: "open", totalMinor: input.totalMinor,
        duplicate: false };
    });
  }

  async function state(access, data) {
    const input = exact(data, ["room", "split"]);
    check(uuidOk(input.room) && uuidOk(input.split));
    await preSettle(access, input.room, input.split);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.split), now);
      check(row, "unavailable");
      const shares = await sharesOf(db, row.id);
      const declared = shares.reduce(
        (sum, s) => sum + Number(s.share_minor), 0);
      const trail = (await db.query(
        `SELECT account_id, kind, reason,
                old_total_minor, new_total_minor, created_at
         FROM orbit_split_trail WHERE split_id=$1
         ORDER BY seq LIMIT 50`, [row.id])).rows;
      return shape(row, undefined, {
        shares: shares.map((s) => ({
          account: s.account_id,
          shareMinor: Number(s.share_minor) })),
        declaredMinor: declared,
        balanced: shares.length >= 2 &&
          declared === Number(row.total_minor),
        trail: trail.map((x) => ({
          account: x.account_id, kind: x.kind,
          reason: x.reason,
          oldTotalMinor: x.old_total_minor === null
            ? null : Number(x.old_total_minor),
          newTotalMinor: x.new_total_minor === null
            ? null : Number(x.new_total_minor),
          at: new Date(x.created_at).toISOString() })),
      });
    });
  }

  // Payer settles only when >=2 shares sum EXACTLY to
  // the total (integer minor units). Balances are
  // informational: who owes the payer their share.
  // No money moves.
  async function settleSplit(access, data) {
    const input = exact(data, ["room", "split"]);
    check(uuidOk(input.room) && uuidOk(input.split));
    await preSettle(access, input.room, input.split);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.split), now);
      check(row && row.payer === p.accountId, "unavailable");
      const shares = await sharesOf(db, row.id);
      const balances = shares
        .filter((s) => s.account_id !== row.payer)
        .map((s) => ({ account: s.account_id,
          owesMinor: Number(s.share_minor) }));
      if (row.state === "settled")
        return { room: input.room, split: row.id,
          state: row.state, settled: false, balances,
          moneyMovement: false };
      check(row.state === "open", "unavailable");
      const declared = shares.reduce(
        (sum, s) => sum + Number(s.share_minor), 0);
      check(shares.length >= 2 &&
        declared === Number(row.total_minor),
        "invalid_request");
      await terminate(db, row, "settled", now);
      return { room: input.room, split: row.id,
        state: "settled", settled: true, balances,
        currency: row.currency, moneyMovement: false };
    });
  }

  async function cancel(access, data) {
    const input = exact(data, ["room", "split"]);
    check(uuidOk(input.room) && uuidOk(input.split));
    await preSettle(access, input.room, input.split);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.split), now);
      check(row && row.payer === p.accountId, "unavailable");
      if (!live(row))
        return { room: input.room, split: row.id,
          state: row.state, cancelled: false };
      await terminate(db, row, "cancelled", now);
      return { room: input.room, split: row.id,
        state: "cancelled", cancelled: true };
    });
  }

  return { open, share, dispute, edit, state,
    settle: settleSplit, cancel };
}
