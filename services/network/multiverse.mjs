// B58-B F37 Multiverse: synchronised scene/camera-preset state for a group room, behind flag
// f37_multiverse (default OFF every mode incl. lab, staging
// synthetic-ack opt-in only, production/unknown forced
// off in flags.mjs + startup-refused in config.mjs).
// Queue pri 44. 0/56 promoted.
//
// The host sets a scene preset; joined members ack
// the sequence they applied. State reports synced vs
// degraded (weak-network degrade is visible, never
// faked). NO camera/media transport: this is the
// synchronisation core only, until P03 + P05. Scene
// tokens are server-readable plaintext.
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
export const VERSE_TTL_MIN = 300;
export const VERSE_TTL_MAX = 7200;
export const VERSE_CAP = 16;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function multiverseService(database, resolve,
    clock = Date.now) {
  // B59-A BA59-3: database.transaction was re-read per
  // op, so swapping it after wiring retargeted every
  // op (verified EVIL; sessions passes a frozen facade,
  // direct construction must pin too -- BA58-3 parity),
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
      new Date(now + VERSE_TTL_MAX * 1000)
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
  // Lock order: resolve -> 144 account -> 144 room
  // (namespace 246187144, new).
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187144, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187144, hashtext($1))",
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
    `SELECT * FROM orbit_verse_sessions
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  const participant = (db, session, accountId) => one(db,
    `SELECT * FROM orbit_verse_participants
     WHERE session_id=$1 AND account_id=$2`,
    [session, accountId]);
  const terminate = async (db, row, state, now) => {
    await db.query(
      `DELETE FROM orbit_verse_scenes WHERE session_id=$1`,
      [row.id]);
    const updated = await one(db,
      `UPDATE orbit_verse_sessions
       SET state=$2, scene=NULL, terminal_at=$3
       WHERE id=$1 AND state='open'
       RETURNING *`,
      [row.id, state, new Date(now)]);
    return updated ?? { ...row, state };
  };
  const settle = async (db, row, now) => {
    if (!row || row.state !== "open" ||
        +new Date(row.expires_at) > now) return row;
    return terminate(db, row, "expired", now);
  };
  // Pre-settle committed (BB56-3 parity), tied callers
  // only (host/participant/active member).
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
  // B59-A BA59-2: open had no pre-settle, so a refused
  // open (id_conflict) retained an expired session's
  // content past expiry (verified). Member-tied
  // pre-settle in its own committed transaction (own
  // prior session + live room sessions); foreign
  // callers neither mutate nor oracle it.
  const preSettleOpen = async (access, room, clientId) => {
    await transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_verse_sessions
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, clientId]);
      if (prior) await settle(db, prior, now);
      const list = await memberList(db, room);
      if (list && list.includes(p.accountId)) {
        const live = (await db.query(
          `SELECT * FROM orbit_verse_sessions
           WHERE room_id=$1 AND state='open'
           FOR UPDATE`, [room])).rows;
        for (const row of live) await settle(db, row, now);
      }
    });
  };
  const shape = (row, duplicate, extra = {}) => ({
    id: row.id, room: row.room_id, state: row.state,
    expiresAt: new Date(row.expires_at).toISOString(),
    ...extra,
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function open(access, data) {
    const input = exact(data, ["room", "clientId", "ttlSeconds"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= VERSE_TTL_MIN &&
      input.ttlSeconds <= VERSE_TTL_MAX);
    const payloadHash = hashOf([input.room, input.ttlSeconds]);
    await preSettleOpen(access, input.room,
      input.clientId);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_verse_sessions
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        const own = await participant(db, prior.id,
          p.accountId);
        return shape(await settle(db, prior, now), true,
          {});
      }
      // One live session per room; settle stale first.
      const live = (await db.query(
        `SELECT * FROM orbit_verse_sessions
         WHERE room_id=$1 AND state='open'
         FOR UPDATE`, [input.room])).rows;
      for (const row of live) await settle(db, row, now);
      const still = await one(db,
        `SELECT count(*)::int AS n FROM orbit_verse_sessions
         WHERE room_id=$1 AND state='open'`,
        [input.room]);
      check(still.n === 0, "id_conflict");
      const extra = {};
      const row = await one(db,
        `INSERT INTO orbit_verse_sessions
           (id, room_id, host, client_id, payload_hash,
            state, created_at, expires_at)
         VALUES($1,$2,$3,$4,$5,'open',$6,$7)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.clientId, payloadHash,
          new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      await db.query(
        `INSERT INTO orbit_verse_participants
           (session_id, account_id, client_id, state,
            joined_at)
         VALUES($1,$2,$3,'active',$4)`,
        [row.id, p.accountId, randomUUID(),
          new Date(now)]);
      return shape(row, false, extra);
    });
  }

  // B59-A BA59-4: rejoin resets acked_seq (below), so
  // syncState cannot report synced for a scene the
  // rejoiner has not applied since rejoining.
  async function join(access, data) {
    const input = exact(data, ["room", "session", "clientId"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      uuidOk(input.clientId));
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
      // B59-A BA59-1: duplicate path swallowed a
      // clientId spent on another session (BA58-1
      // parity); only this session's own join id (or a
      // fresh id) is a duplicate.
      const reused = await one(db,
        `SELECT session_id FROM orbit_verse_participants
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      if (own?.state === "active") {
        check(!reused || reused.session_id === row.id,
          "id_conflict");
        return { room: input.room, session: row.id,
          state: row.state, joined: true, duplicate: true };
      }
      check(!reused, "id_conflict");
      const agg = await one(db,
        `SELECT count(*)::int AS n
         FROM orbit_verse_participants
         WHERE session_id=$1 AND state='active'`, [row.id]);
      check(agg.n < VERSE_CAP, "rate_limited");

      if (own) {
        await db.query(
          `UPDATE orbit_verse_participants
           SET state='active', client_id=$3, joined_at=$4,
               acked_seq=0
           WHERE session_id=$1 AND account_id=$2`,
          [row.id, p.accountId, input.clientId,
            new Date(now)]);
      } else {
        await db.query(
          `INSERT INTO orbit_verse_participants
             (session_id, account_id, client_id, state,
              joined_at)
           VALUES($1,$2,$3,'active',$4)`,
          [row.id, p.accountId, input.clientId,
            new Date(now)]);
      }
      return { room: input.room, session: row.id,
        state: row.state, joined: true, duplicate: false };
    });
  }

  // Host sets the scene preset; seq increments so
  // members can ack exactly what they applied.
  async function scene(access, data) {
    const input = exact(data,
      ["room", "session", "clientId", "scene"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      uuidOk(input.clientId) &&
      textOk(input.scene, 1, 40) &&
      /^[a-z0-9][a-z0-9_-]*$/.test(input.scene));
    const payloadHash = hashOf([input.session,
      input.scene]);
    await preSettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row, "unavailable");
      const prior = await one(db,
        `SELECT * FROM orbit_verse_scenes
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash &&
          prior.session_id === row.id, "id_conflict");
        return { room: input.room, session: row.id,
          state: row.state, scene: prior.scene,
          seq: prior.seq, duplicate: true };
      }
      check(row.state === "open" &&
        row.host === p.accountId, "unavailable");
      const seq = row.seq + 1;
      await db.query(
        `INSERT INTO orbit_verse_scenes
           (id, session_id, account_id, client_id, scene,
            seq, payload_hash, created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [randomUUID(), row.id, p.accountId,
          input.clientId, input.scene, seq, payloadHash,
          new Date(now)]);
      await db.query(
        `UPDATE orbit_verse_sessions
         SET scene=$2, seq=$3 WHERE id=$1`,
        [row.id, input.scene, seq]);
      return { room: input.room, session: row.id,
        state: row.state, scene: input.scene, seq,
        duplicate: false };
    });
  }

  // Member acks the applied seq (monotonic, never
  // beyond the current seq).
  async function ack(access, data) {
    const input = exact(data, ["room", "session", "seq"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      Number.isInteger(input.seq) && input.seq >= 0);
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
      check(input.seq <= row.seq);
      const acked = Math.max(own.acked_seq, input.seq);
      await db.query(
        `UPDATE orbit_verse_participants
         SET acked_seq=$3
         WHERE session_id=$1 AND account_id=$2`,
        [row.id, p.accountId, acked]);
      return { room: input.room, session: row.id,
        state: row.state, seq: row.seq,
        ackedSeq: acked };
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
      check(own?.state === "active" ||
        (own && row.state !== "open"), "unavailable");
      const parts = (await db.query(
        `SELECT account_id, acked_seq
         FROM orbit_verse_participants
         WHERE session_id=$1 AND state='active'
         ORDER BY joined_at, account_id`, [row.id])).rows;
      const ackedCount = parts.filter(
        (x) => x.acked_seq >= row.seq).length;
      return { room: input.room, session: row.id,
        host: row.host, state: row.state,
        scene: row.scene, seq: row.seq,
        participants: parts.map((x) => x.account_id),
        ackedCount, ownAckedSeq: own.acked_seq,
        // Degraded is reported, never hidden: some
        // active member has not applied the scene.
        syncState: ackedCount === parts.length
          ? "synced" : "degraded",
        expiresAt: new Date(row.expires_at).toISOString() };
    });
  }

  // Host cannot leave a live session (BB56-4 parity):
  // the host's exit is end. No membership needed.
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
      check(!(row.host === p.accountId &&
        row.state === "open"), "unavailable");
      await db.query(
        `UPDATE orbit_verse_participants SET state='left'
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

  return { open, join, scene, ack, state, leave, end };
}
