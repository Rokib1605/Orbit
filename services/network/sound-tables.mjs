// B56-B F29 Sound Tables: isolated tables inside a
// group room, behind flag f29_sound_tables (default
// OFF every mode incl. lab, staging synthetic-ack
// opt-in only, production/unknown forced off in
// flags.mjs + startup-refused in config.mjs). Queue
// pri 41. 0/56 promoted.
//
// Isolated audio per table, join/leave clean -- as a
// synthetic text-token core: a table note is plaintext
// text visible only to that table's active members;
// other tables, non-joiners and other rooms get
// uniform unavailable and notes never cross tables.
// One table at a time per account per room: joining
// another table moves atomically and removes own
// notes from the old table; leaving removes own
// notes; close/expiry deletes all notes. NO audio, NO
// call media and NO recording field or op exists.
// Name/note text is server-readable PLAINTEXT until
// P01 + P02 + P05; no media/call claim.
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
// B57-A BA57-1: isWellFormed + code-point length
// (BB56-1 parity; written in parallel and missed it)
// -- a lone surrogate was stored as a replacement
// character, and text at the DB char_length cap in
// code points was refused.
const textOk = (v, min, max) => typeof v === "string" &&
  v.isWellFormed() &&
  [...v].length >= min && [...v].length <= max &&
  (min === 0 || v.trim() === v) &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/u.test(v);
export const TABLE_TTL_MIN = 300;
export const TABLE_TTL_MAX = 7200;
export const TABLE_CAP = 8;
export const TABLES_PER_ROOM_MAX = 8;;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");


export function soundTablesService(database, resolve,
    clock = Date.now) {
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
    let now;
    try { now = clock(); } catch { now = NaN; }
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15 &&
      new Date(now).getUTCFullYear() >= 1000 &&
      new Date(now + TABLE_TTL_MAX * 1000)
        .getUTCFullYear() <= 9999, "unavailable");
    return now;
  };
  const resolveSnap = async (db, access) => {
    const raw = await resolve(db, access);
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
  // Lock order: resolve -> 141 account -> 141 room
  // (namespace 246187141, new; 140 same minute).
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187141, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187141, hashtext($1))",
      [`r:${room}`]);
  };
  const members = async (db, p, room) => {
    const r = await one(db,
      `SELECT id FROM orbit_rooms
       WHERE id=$1 AND kind='group' AND NOT closed`, [room]);
    check(r, "unavailable");
    const rows = (await db.query(
      `SELECT account_id FROM orbit_members
       WHERE room_id=$1 AND active ORDER BY account_id`,
      [room])).rows;
    const list = rows.map((m) => m.account_id);
    check(list.includes(p.accountId), "unavailable");
    return list;
  };
  const byId = (db, room, id) => one(db,
    `SELECT * FROM orbit_sound_tables
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  const participant = (db, table, accountId) => one(db,
    `SELECT * FROM orbit_table_participants
     WHERE table_id=$1 AND account_id=$2`,
    [table, accountId]);
  const terminate = async (db, row, state, now) => {
    await db.query(
      `DELETE FROM orbit_table_notes WHERE table_id=$1`,
      [row.id]);
    const updated = await one(db,
      `UPDATE orbit_sound_tables
       SET state=$2, terminal_at=$3
       WHERE id=$1 AND state='open' RETURNING *`,
      [row.id, state, new Date(now)]);
    return updated ?? { ...row, state };
  };
  const settle = async (db, row, now) => {
    if (!row || row.state !== "open" ||
        +new Date(row.expires_at) > now) return row;
    return terminate(db, row, "expired", now);
  };
  // Expire every open table in the room (list/join/move
  // must never see or count a stale table as live).
  const settleRoom = async (db, room, now) => {
    const rows = (await db.query(
      `SELECT * FROM orbit_sound_tables
       WHERE room_id=$1 AND state='open'
         AND expires_at <= $2 FOR UPDATE`,
      [room, new Date(now)])).rows;
    for (const row of rows)
      await terminate(db, row, "expired", now);
  };
  // B57-A BA57-2: settle()/settleRoom() inside the op
  // transaction meant a later refusal rolled expiry
  // back, leaving table notes at rest past TTL
  // (BB56-3 parity). Pre-settle in its own committed
  // transaction, but only for a caller tied to the row
  // (host, participant or active room member); room
  // settling needs active membership, so a foreign
  // caller neither mutates nor oracles it.
  // Resolve/clock are read twice per such op; flipping
  // clock between readings is the known residual.
  const isMember = async (db, p, room) => {
    try { await members(db, p, room); return true; }
    catch { return false; }
  };
  const presettle = (access, room, id, roomToo = false) =>
    transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const now = nowMs();
      if (roomToo && await isMember(db, p, room)) {
        await settleRoom(db, room, now);
        return;
      }
      const row = await byId(db, room, id);
      if (!row || row.state !== "open") return;
      if (row.host === p.accountId ||
          await participant(db, row.id, p.accountId) ||
          await isMember(db, p, room))
        await settle(db, row, now);
    });
  // Open refusals (id_conflict/rate_limited) likewise
  // rolled back settling the caller's own prior table
  // and the room's expired tables.
  const presettleOpen = (access, room, clientId) =>
    transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_sound_tables
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, clientId]);
      if (prior) await settle(db, prior, now);
      if (await isMember(db, p, room))
        await settleRoom(db, room, now);
    });
  const shape = (row, duplicate) => ({
    id: row.id, room: row.room_id, name: row.name,
    state: row.state,
    expiresAt: new Date(row.expires_at).toISOString(),
    ...(duplicate === undefined ? {} : { duplicate }),
  });
  const leaveTable = async (db, tableId, accountId) => {
    await db.query(
      `UPDATE orbit_table_participants SET state='left'
       WHERE table_id=$1 AND account_id=$2`,
      [tableId, accountId]);
    await db.query(
      `DELETE FROM orbit_table_notes
       WHERE table_id=$1 AND account_id=$2`,
      [tableId, accountId]);
  };

  async function open(access, data) {
    const input = exact(data, ["room", "clientId", "name",
      "ttlSeconds"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      textOk(input.name, 1, 60) &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= TABLE_TTL_MIN &&
      input.ttlSeconds <= TABLE_TTL_MAX);
    const payloadHash = hashOf([input.room, input.name,
      input.ttlSeconds]);
    await presettleOpen(access, input.room,
      input.clientId);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_sound_tables
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(await settle(db, prior, now), true);
      }
      await settleRoom(db, input.room, now);
      const agg = await one(db,
        `SELECT count(*)::int AS n FROM orbit_sound_tables
         WHERE room_id=$1 AND state='open'`, [input.room]);
      check(agg.n < TABLES_PER_ROOM_MAX, "rate_limited");
      // Opening a table seats the host there: one table
      // at a time, so any other active seat is left
      // cleanly (own notes removed) in the same txn.
      const seated = (await db.query(
        `SELECT tp.table_id, st.host
         FROM orbit_table_participants tp
         JOIN orbit_sound_tables st ON st.id=tp.table_id
         WHERE tp.account_id=$1 AND tp.state='active'
           AND st.room_id=$2 AND st.state='open'`,
        [p.accountId, input.room])).rows;
      // B57-A BA57-3: opening away from a table the
      // caller hosts would strand it hostless -- close
      // is host-only. Refuse fail-closed; close first.
      check(!seated.some((x) => x.host === p.accountId),
        "unavailable");
      for (const s of seated)
        await leaveTable(db, s.table_id, p.accountId);
      const row = await one(db,
        `INSERT INTO orbit_sound_tables
           (id, room_id, host, client_id, payload_hash,
            name, state, created_at, expires_at)
         VALUES($1,$2,$3,$4,$5,$6,'open',$7,$8)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.clientId, payloadHash, input.name,
          new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      await db.query(
        `INSERT INTO orbit_table_participants
           (table_id, account_id, client_id, state,
            joined_at)
         VALUES($1,$2,$3,'active',$4)`,
        [row.id, p.accountId, randomUUID(), new Date(now)]);
      return shape(row, false);
    });
  }

  // Room-visible directory: names/host/seats only --
  // never roster identities or notes.
  async function list(access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      await settleRoom(db, input.room, now);
      const rows = (await db.query(
        `SELECT st.id, st.name, st.host, st.expires_at,
                (SELECT count(*)::int
                 FROM orbit_table_participants tp
                 WHERE tp.table_id=st.id
                   AND tp.state='active') AS seats
         FROM orbit_sound_tables st
         WHERE st.room_id=$1 AND st.state='open'
         ORDER BY st.created_at, st.id`,
        [input.room])).rows;
      return { room: input.room, tables: rows.map((r) => ({
        id: r.id, name: r.name, host: r.host,
        seats: r.seats, capacity: TABLE_CAP,
        expiresAt: new Date(r.expires_at).toISOString(),
      })) };
    });
  }

  async function join(access, data) {
    const input = exact(data,
      ["room", "table", "clientId"]);
    check(uuidOk(input.room) && uuidOk(input.table) &&
      uuidOk(input.clientId));
    await presettle(access, input.room, input.table, true);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      await settleRoom(db, input.room, now);
      const row = await settle(db,
        await byId(db, input.room, input.table), now);
      check(row && row.state === "open", "unavailable");
      const own = await participant(db, row.id, p.accountId);
      if (own?.state === "active") {
        // B57-A BA57-5: a duplicate join must not
        // swallow a clientId already used elsewhere.
        if (input.clientId !== own.client_id) {
          const reused = await one(db,
            `SELECT table_id FROM orbit_table_participants
             WHERE account_id=$1 AND client_id=$2`,
            [p.accountId, input.clientId]);
          check(!reused, "id_conflict");
        }
        return { room: input.room, table: row.id,
          state: row.state, joined: true, duplicate: true,
          movedFrom: null };
      }
      const reused = await one(db,
        `SELECT table_id FROM orbit_table_participants
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      check(!reused, "id_conflict");
      const agg = await one(db,
        `SELECT count(*)::int AS n
         FROM orbit_table_participants
         WHERE table_id=$1 AND state='active'`, [row.id]);
      check(agg.n < TABLE_CAP, "rate_limited");
      // One table at a time: move cleanly out of any
      // other open table in this room first.
      const seated = (await db.query(
        `SELECT tp.table_id, st.host
         FROM orbit_table_participants tp
         JOIN orbit_sound_tables st ON st.id=tp.table_id
         WHERE tp.account_id=$1 AND tp.state='active'
           AND st.room_id=$2 AND st.state='open'
           AND tp.table_id <> $3`,
        [p.accountId, input.room, row.id])).rows;
      // B57-A BA57-3: moving away from a table the
      // caller hosts would strand it hostless -- close
      // is host-only. Refuse fail-closed; close first.
      check(!seated.some((x) => x.host === p.accountId),
        "unavailable");
      let movedFrom = null;
      for (const s of seated) {
        await leaveTable(db, s.table_id, p.accountId);
        movedFrom = s.table_id;
      }
      if (own) {
        await db.query(
          `UPDATE orbit_table_participants
           SET state='active', client_id=$3, joined_at=$4
           WHERE table_id=$1 AND account_id=$2`,
          [row.id, p.accountId, input.clientId,
            new Date(now)]);
      } else {
        await db.query(
          `INSERT INTO orbit_table_participants
             (table_id, account_id, client_id, state,
              joined_at)
           VALUES($1,$2,$3,'active',$4)`,
          [row.id, p.accountId, input.clientId,
            new Date(now)]);
      }
      return { room: input.room, table: row.id,
        state: row.state, joined: true, duplicate: false,
        movedFrom };
    });
  }

  async function state(access, data) {
    const input = exact(data, ["room", "table"]);
    check(uuidOk(input.room) && uuidOk(input.table));
    await presettle(access, input.room, input.table);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.table), now);
      check(row, "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own?.state === "active" ||
        (own && row.state !== "open"), "unavailable");
      const membersList = (await db.query(
        `SELECT account_id FROM orbit_table_participants
         WHERE table_id=$1 AND state='active'
         ORDER BY joined_at, account_id`, [row.id])).rows
        .map((r) => r.account_id);
      const notes = row.state === "open"
        ? (await db.query(
            `SELECT account_id, note, created_at
             FROM orbit_table_notes WHERE table_id=$1
             ORDER BY created_at, id`, [row.id])).rows
            .map((r) => ({ account: r.account_id,
              note: r.note,
              at: new Date(r.created_at).toISOString() }))
        : [];
      return { room: input.room, table: row.id,
        name: row.name, host: row.host, state: row.state,
        members: membersList, notes,
        expiresAt: new Date(row.expires_at).toISOString() };
    });
  }

  // Text note only; no audio/recording field exists.
  async function note(access, data) {
    const input = exact(data,
      ["room", "table", "clientId", "note"]);
    check(uuidOk(input.room) && uuidOk(input.table) &&
      uuidOk(input.clientId) && textOk(input.note, 1, 500));
    const payloadHash = hashOf([input.table, input.note]);
    await presettle(access, input.room, input.table);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.table), now);
      check(row, "unavailable");
      const prior = await one(db,
        `SELECT * FROM orbit_table_notes
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash &&
          prior.table_id === row.id, "id_conflict");
        return { room: input.room, table: row.id,
          state: row.state, duplicate: true };
      }
      check(row.state === "open", "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own?.state === "active", "unavailable");
      await db.query(
        `INSERT INTO orbit_table_notes
           (id, table_id, account_id, client_id, note,
            payload_hash, created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [randomUUID(), row.id, p.accountId, input.clientId,
          input.note, payloadHash, new Date(now)]);
      return { room: input.room, table: row.id,
        state: row.state, duplicate: false };
    });
  }

  // Clean leave: no current room membership needed;
  // own notes at this table are removed.
  async function leave(access, data) {
    const input = exact(data, ["room", "table"]);
    check(uuidOk(input.room) && uuidOk(input.table));
    await presettle(access, input.room, input.table);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.table), now);
      check(row, "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own, "unavailable");
      if (own.state !== "active")
        return { room: input.room, table: row.id,
          state: row.state, left: false };
      // B57-A BA57-3: host leaving stranded the table
      // -- close is host-only (BB56-4 parity). The
      // host's exit is close; refuse leave fail-closed.
      check(row.host !== p.accountId, "unavailable");
      await leaveTable(db, row.id, p.accountId);
      return { room: input.room, table: row.id,
        state: row.state, left: true };
    });
  }

  async function close(access, data) {
    const input = exact(data, ["room", "table"]);
    check(uuidOk(input.room) && uuidOk(input.table));
    await presettle(access, input.room, input.table);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.table), now);
      check(row && row.host === p.accountId, "unavailable");
      if (row.state !== "open")
        return { room: input.room, table: row.id,
          state: row.state, closed: false };
      await terminate(db, row, "closed", now);
      return { room: input.room, table: row.id,
        state: "closed", closed: true };
    });
  }

  return { open, list, join, state, note, leave, close };
}
