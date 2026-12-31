// B57-B F40 Time Shield: spoiler held until a
// timestamp inside a group room, behind flag
// f40_time_shield (default OFF every mode incl. lab,
// staging synthetic-ack opt-in only, production/
// unknown forced off in flags.mjs + startup-refused
// in config.mjs). Queue pri 43. 0/56 promoted.
//
// Timestamp-safe spoilers: the author posts a label
// (the spoiler warning, room-visible) + body + unlock
// timestamp. Before unlock (and before any author
// early release) the body is returned to NOBODY but
// the author -- list/state carry body:null, so no
// preview/push surface can leak it. At/after unlockAt
// room members read the body. Withdraw deletes the
// body everywhere; retention expiry (unlock + 7 d)
// nulls it. Label/body text is server-readable
// PLAINTEXT until P01 + P02 + P04; this core is not
// encryption and makes no media claim.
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
const textOk = (v, min, max) => typeof v === "string" &&
  v.isWellFormed() &&
  [...v].length >= min && [...v].length <= max &&
  (min === 0 || v.trim() === v) &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/u.test(v);
export const SHIELD_UNLOCK_MIN_MS = 60_000;
export const SHIELD_UNLOCK_MAX_MS = 30 * 86400_000;
export const SHIELD_RETENTION_MS = 7 * 86400_000;
export const SHIELDS_PER_ROOM_MAX = 50;
export const SHIELDS_PER_AUTHOR_MAX = 10;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function timeShieldService(database, resolve,
    clock = Date.now) {
  // B58-A BA58-3: database.transaction was re-read per
  // op, so swapping it after wiring retargeted every
  // op (verified EVIL; sessions passes a frozen facade,
  // direct construction must pin too -- B57-C parity),
  // and shapeless database/resolve crashed raw. Pin
  // transaction (intrinsic bind) + resolve exactly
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
  const nowMs = () => {
    let now;
    try { now = clock(); } catch { now = NaN; }
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15 &&
      new Date(now).getUTCFullYear() >= 1000 &&
      new Date(now + SHIELD_UNLOCK_MAX_MS +
        SHIELD_RETENTION_MS).getUTCFullYear() <= 9999,
      "unavailable");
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
  // Lock order: resolve -> 143 account -> 143 room
  // (namespace 246187143, new; 142 bluff meter).
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187143, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187143, hashtext($1))",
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
    `SELECT * FROM orbit_shield_posts
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  const settle = async (db, row, now) => {
    if (!row || !["sealed", "released"].includes(row.state) ||
        +new Date(row.expires_at) > now) return row;
    const updated = await one(db,
      `UPDATE orbit_shield_posts
       SET state='expired', body=NULL, terminal_at=$2
       WHERE id=$1 AND state IN ('sealed','released')
       RETURNING *`, [row.id, new Date(now)]);
    return updated ?? { ...row, state: "expired",
      body: null };
  };
  // Pre-settle committed (BB56-3 parity), tied callers
  // only (author/active member).
  const preSettle = async (access, room, shield) => {
    await transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const row = await byId(db, room, shield);
      if (!row) return;
      const list = await memberList(db, room);
      if (row.author === p.accountId ||
          (list && list.includes(p.accountId)))
        await settle(db, row, nowMs());
    });
  };
  // B58-A BA58-2: post counted retention-expired but
  // unsettled shields toward the room/author caps, so
  // an author at cap stayed rate_limited forever once
  // every shield expired untouched, bodies retained
  // past retention (verified). Pre-settle stale
  // shields for this room/author in its own committed
  // transaction, member-tied only, so a refused post
  // cannot roll the expiry back and a foreign caller
  // neither mutates nor oracles it.
  const preSettleCaps = async (access, room) => {
    await transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const list = await memberList(db, room);
      if (!list || !list.includes(p.accountId)) return;
      const now = nowMs();
      const stale = (await db.query(
        `SELECT * FROM orbit_shield_posts
         WHERE state IN ('sealed','released')
           AND expires_at <= $1
           AND (room_id=$2 OR author=$3)
         FOR UPDATE`,
        [new Date(now), room, p.accountId])).rows;
      for (const row of stale) await settle(db, row, now);
    });
  };
  const unlocked = (row, now) =>
    row.state === "released" ||
    (row.state === "sealed" &&
      +new Date(row.unlock_at) <= now);
  const view = (row, accountId, now, duplicate) => {
    const open = unlocked(row, now);
    return { id: row.id, room: row.room_id,
      author: row.author, label: row.label,
      state: row.state, locked: !open &&
        ["sealed"].includes(row.state),
      // Body: author always (while it exists); others
      // only once unlocked. Never a preview.
      body: row.body !== null &&
          (row.author === accountId || open)
        ? row.body : null,
      unlockAt: new Date(row.unlock_at).toISOString(),
      expiresAt: new Date(row.expires_at).toISOString(),
      ...(duplicate === undefined ? {} : { duplicate }) };
  };

  async function post(access, data) {
    const input = exact(data, ["room", "clientId",
      "label", "body", "unlockAt"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      textOk(input.label, 1, 80) &&
      textOk(input.body, 1, 1000) &&
      Number.isSafeInteger(input.unlockAt));
    const payloadHash = hashOf([input.room, input.label,
      input.body, input.unlockAt]);
    await preSettleCaps(access, input.room);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_shield_posts
         WHERE author=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return view(await settle(db, prior, now),
          p.accountId, now, true);
      }
      check(input.unlockAt >= now + SHIELD_UNLOCK_MIN_MS &&
        input.unlockAt <= now + SHIELD_UNLOCK_MAX_MS);
      const agg = await one(db,
        `SELECT
           count(*) FILTER (WHERE room_id=$1)::int AS room_n,
           count(*) FILTER (WHERE author=$2)::int AS own_n
         FROM orbit_shield_posts
         WHERE state IN ('sealed','released')
           AND (room_id=$1 OR author=$2)`,
        [input.room, p.accountId]);
      check(agg.room_n < SHIELDS_PER_ROOM_MAX &&
        agg.own_n < SHIELDS_PER_AUTHOR_MAX, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_shield_posts
           (id, room_id, author, client_id, payload_hash,
            label, body, state, unlock_at, created_at,
            expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'sealed',$8,$9,$10)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.clientId, payloadHash, input.label,
          input.body, new Date(input.unlockAt),
          new Date(now),
          new Date(input.unlockAt + SHIELD_RETENTION_MS)]);
      return view(row, p.accountId, now, false);
    });
  }

  // Room list: metadata + body only where unlocked for
  // this caller (author/unlocked); sealed bodies of
  // others are body:null -- no preview leak.
  async function list(access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const rows = (await db.query(
        `SELECT * FROM orbit_shield_posts
         WHERE room_id=$1
           AND state IN ('sealed','released')
         ORDER BY unlock_at, id FOR UPDATE`,
        [input.room])).rows;
      const shields = [];
      for (const row of rows) {
        const settled = await settle(db, row, now);
        if (["sealed", "released"].includes(settled.state))
          shields.push(view(settled, p.accountId, now));
      }
      return { room: input.room, shields };
    });
  }

  async function state(access, data) {
    const input = exact(data, ["room", "shield"]);
    check(uuidOk(input.room) && uuidOk(input.shield));
    await preSettle(access, input.room, input.shield);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.shield), now);
      check(row, "unavailable");
      return { shield: row.id,
        ...view(row, p.accountId, now) };
    });
  }

  // Author early release: unlocks for the room now.
  async function release(access, data) {
    const input = exact(data, ["room", "shield"]);
    check(uuidOk(input.room) && uuidOk(input.shield));
    await preSettle(access, input.room, input.shield);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.shield), now);
      check(row && row.author === p.accountId,
        "unavailable");
      if (row.state !== "sealed")
        return { room: input.room, shield: row.id,
          state: row.state, released: false };
      await db.query(
        `UPDATE orbit_shield_posts SET state='released'
         WHERE id=$1`, [row.id]);
      return { room: input.room, shield: row.id,
        state: "released", released: true };
    });
  }

  // Author withdraw: body deleted everywhere; no
  // current room membership needed.
  async function withdraw(access, data) {
    const input = exact(data, ["room", "shield"]);
    check(uuidOk(input.room) && uuidOk(input.shield));
    await preSettle(access, input.room, input.shield);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.shield), now);
      check(row && row.author === p.accountId,
        "unavailable");
      if (!["sealed", "released"].includes(row.state))
        return { room: input.room, shield: row.id,
          state: row.state, withdrawn: false };
      await db.query(
        `UPDATE orbit_shield_posts
         SET state='withdrawn', body=NULL, terminal_at=$2
         WHERE id=$1`, [row.id, new Date(now)]);
      return { room: input.room, shield: row.id,
        state: "withdrawn", withdrawn: true };
    });
  }

  return { post, list, state, release, withdraw };
}
