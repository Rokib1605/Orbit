// B55-B F34 Pass the Mic: turn-order text token in a
// group room, behind flag f34_pass_the_mic (default OFF
// every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). Queue pri 39. 0/56
// promoted.
//
// Partial participation is safe: joining is opt-in, a
// member who never joins cannot see the session, its
// order or its notes, and the rotation only ever
// includes active participants. Turn order is enforced
// server-side -- only the current holder can pass, a
// holder leaving advances the turn, rotation wraps in
// join order. NO surprise recording: there is no audio,
// no call media and no recording field or op at all; a
// turn is an optional text note, visible to participants
// during the session and nulled at finish/expiry. Note
// text is server-readable PLAINTEXT until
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
// B56-A BB56-1: isWellFormed + code-point length
// (BB55-1 parity; these validators were written in
// parallel and missed it) -- a lone surrogate was
// stored as a replacement character, and text at the
// DB char_length cap in code points was refused.
const textOk = (v, min, max) => typeof v === "string" &&
  v.isWellFormed() &&
  [...v].length >= min && [...v].length <= max &&
  (min === 0 || v.trim() === v) &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/u.test(v);
export const MIC_TTL_MIN = 300;
export const MIC_TTL_MAX = 7200;
export const MIC_CAP = 16;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function passTheMicService(database, resolve,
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
      new Date(now + MIC_TTL_MAX * 1000)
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
  // Lock order: resolve -> 139 account -> 139 room
  // (namespace 246187139, new; 138 inside joke).
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187139, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187139, hashtext($1))",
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
    `SELECT * FROM orbit_mic_sessions
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  const participant = (db, session, accountId) => one(db,
    `SELECT * FROM orbit_mic_participants
     WHERE session_id=$1 AND account_id=$2`,
    [session, accountId]);
  const activeOrder = async (db, session) =>
    (await db.query(
      `SELECT account_id, position
       FROM orbit_mic_participants
       WHERE session_id=$1 AND state='active'
       ORDER BY position`, [session])).rows;
  // Next active participant after a position, wrapping;
  // null when nobody active remains.
  const nextHolder = async (db, session, afterPosition) => {
    const order = await activeOrder(db, session);
    if (!order.length) return null;
    return (order.find((r) => r.position > afterPosition) ??
      order[0]).account_id;
  };
  const terminate = async (db, row, state, now) => {
    await db.query(
      `UPDATE orbit_mic_turns SET note=NULL
       WHERE session_id=$1`, [row.id]);
    const updated = await one(db,
      `UPDATE orbit_mic_sessions
       SET state=$2, current_account=NULL, terminal_at=$3
       WHERE id=$1 AND state IN ('lobby','live')
       RETURNING *`, [row.id, state, new Date(now)]);
    return updated ?? { ...row, state };
  };
  const settle = async (db, row, now) => {
    if (!row || !["lobby", "live"].includes(row.state) ||
        +new Date(row.expires_at) > now) return row;
    return terminate(db, row, "expired", now);
  };
  // B56-A BB56-3: as in adda-switch -- a refusal after
  // settle() (pass/join on an expired session) rolled
  // the expiry back, leaving turn notes at rest past
  // TTL. Pre-settle in its own committed transaction
  // for a caller tied to the row (host, participant or
  // active room member) only.
  const presettle = (access, room, id) =>
    transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const row = await byId(db, room, id);
      if (!row || !["lobby", "live"].includes(row.state))
        return;
      let allowed = row.host === p.accountId ||
        !!(await participant(db, row.id, p.accountId));
      if (!allowed) {
        try { await members(db, p, room); allowed = true; }
        catch { /* foreign: main op refuses uniformly */ }
      }
      if (allowed) await settle(db, row, nowMs());
    });
  const shape = (row, duplicate) => ({
    id: row.id, room: row.room_id, state: row.state,
    current: row.current_account, turn: row.turn_no,
    expiresAt: new Date(row.expires_at).toISOString(),
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function open(access, data) {
    const input = exact(data, ["room", "clientId",
      "ttlSeconds"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= MIC_TTL_MIN &&
      input.ttlSeconds <= MIC_TTL_MAX);
    const payloadHash = hashOf([input.room,
      input.ttlSeconds]);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_mic_sessions
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(await settle(db, prior, now), true);
      }
      const live = await one(db,
        `SELECT * FROM orbit_mic_sessions
         WHERE room_id=$1 AND state IN ('lobby','live')
         FOR UPDATE`, [input.room]);
      if (live) {
        const settled = await settle(db, live, now);
        check(!["lobby", "live"].includes(settled.state),
          "id_conflict");
      }
      const row = await one(db,
        `INSERT INTO orbit_mic_sessions
           (id, room_id, host, client_id, payload_hash,
            state, created_at, expires_at)
         VALUES($1,$2,$3,$4,$5,'lobby',$6,$7)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.clientId, payloadHash, new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      await db.query(
        `INSERT INTO orbit_mic_participants
           (session_id, account_id, client_id, position,
            state, joined_at)
         VALUES($1,$2,$3,0,'active',$4)`,
        [row.id, p.accountId, randomUUID(), new Date(now)]);
      return shape(row, false);
    });
  }

  async function join(access, data) {
    const input = exact(data,
      ["room", "session", "clientId"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      uuidOk(input.clientId));
    await presettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row, "unavailable");
      const own = await participant(db, row.id, p.accountId);
      if (own) {
        check(own.state === "active" &&
          ["lobby", "live"].includes(row.state),
          "unavailable");
        return { room: input.room, session: row.id,
          state: row.state, joined: true, duplicate: true };
      }
      check(row.state === "lobby", "unavailable");
      const reused = await one(db,
        `SELECT session_id FROM orbit_mic_participants
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      check(!reused, "id_conflict");
      const agg = await one(db,
        `SELECT count(*)::int AS n,
                coalesce(max(position), -1)::int AS max_pos
         FROM orbit_mic_participants WHERE session_id=$1`,
        [row.id]);
      check(agg.n < MIC_CAP, "rate_limited");
      await db.query(
        `INSERT INTO orbit_mic_participants
           (session_id, account_id, client_id, position,
            state, joined_at)
         VALUES($1,$2,$3,$4,'active',$5)`,
        [row.id, p.accountId, input.clientId,
          agg.max_pos + 1, new Date(now)]);
      return { room: input.room, session: row.id,
        state: row.state, joined: true, duplicate: false };
    });
  }

  async function start(access, data) {
    const input = exact(data, ["room", "session"]);
    check(uuidOk(input.room) && uuidOk(input.session));
    await presettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.host === p.accountId &&
        row.state === "lobby", "unavailable");
      const order = await activeOrder(db, row.id);
      check(order.length >= 2, "unavailable");
      const updated = await one(db,
        `UPDATE orbit_mic_sessions
         SET state='live', current_account=$2, turn_no=1
         WHERE id=$1 AND state='lobby' RETURNING *`,
        [row.id, order[0].account_id]);
      check(updated, "unavailable");
      return shape(updated);
    });
  }

  async function state(access, data) {
    const input = exact(data, ["room", "session"]);
    check(uuidOk(input.room) && uuidOk(input.session));
    await presettle(access, input.room, input.session);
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
        (own && !["lobby", "live"].includes(row.state)),
        "unavailable");
      const order = (await activeOrder(db, row.id))
        .map((r) => r.account_id);
      const notes = row.state === "live"
        ? (await db.query(
            `SELECT account_id, note, turn_no
             FROM orbit_mic_turns
             WHERE session_id=$1 AND note IS NOT NULL
             ORDER BY turn_no`, [row.id])).rows
            .map((r) => ({ account: r.account_id,
              note: r.note, turn: r.turn_no }))
        : [];
      return { room: input.room, session: row.id,
        state: row.state, order,
        current: row.current_account, turn: row.turn_no,
        notes,
        expiresAt: new Date(row.expires_at).toISOString() };
    });
  }

  // Only the current holder passes; the note (possibly
  // empty) is that turn's text. No recording exists.
  async function pass(access, data) {
    const input = exact(data,
      ["room", "session", "clientId", "note"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      uuidOk(input.clientId) && textOk(input.note, 0, 500) &&
      input.note.trim() === input.note);
    const payloadHash = hashOf([input.session, input.note]);
    await presettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row, "unavailable");
      const prior = await one(db,
        `SELECT * FROM orbit_mic_turns
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash &&
          prior.session_id === row.id, "id_conflict");
        return { room: input.room, session: row.id,
          state: row.state, current: row.current_account,
          turn: row.turn_no, duplicate: true };
      }
      check(row.state === "live" &&
        row.current_account === p.accountId, "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own?.state === "active", "unavailable");
      await db.query(
        `INSERT INTO orbit_mic_turns
           (id, session_id, account_id, client_id, note,
            payload_hash, turn_no, created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [randomUUID(), row.id, p.accountId, input.clientId,
          input.note, payloadHash, row.turn_no,
          new Date(now)]);
      const holder = await nextHolder(db, row.id,
        own.position);
      const updated = await one(db,
        `UPDATE orbit_mic_sessions
         SET current_account=$2, turn_no=turn_no+1
         WHERE id=$1 AND state='live' RETURNING *`,
        [row.id, holder]);
      return { room: input.room, session: row.id,
        state: "live", current: updated.current_account,
        turn: updated.turn_no, duplicate: false };
    });
  }

  async function leave(access, data) {
    const input = exact(data, ["room", "session"]);
    check(uuidOk(input.room) && uuidOk(input.session));
    await presettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && ["lobby", "live"].includes(row.state),
        "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own, "unavailable");
      if (own.state !== "active")
        return { room: input.room, session: row.id,
          state: row.state, left: false,
          current: row.current_account };
      // B56-A BB56-4: host leaving stranded the session
      // -- start/end are host-only. The host's exit is
      // end; refuse leave fail-closed.
      check(row.host !== p.accountId, "unavailable");
      await db.query(
        `UPDATE orbit_mic_participants SET state='left'
         WHERE session_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      let current = row.current_account;
      if (row.state === "live" &&
          row.current_account === p.accountId) {
        current = await nextHolder(db, row.id, own.position);
        await db.query(
          `UPDATE orbit_mic_sessions
           SET current_account=$2
           WHERE id=$1 AND state='live'`,
          [row.id, current]);
      }
      return { room: input.room, session: row.id,
        state: row.state, left: true, current };
    });
  }

  async function end(access, data) {
    const input = exact(data, ["room", "session"]);
    check(uuidOk(input.room) && uuidOk(input.session));
    await presettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.host === p.accountId, "unavailable");
      if (!["lobby", "live"].includes(row.state))
        return { room: input.room, session: row.id,
          state: row.state, ended: false };
      await terminate(db, row, "finished", now);
      return { room: input.room, session: row.id,
        state: "finished", ended: true };
    });
  }

  return { open, join, start, state, pass, leave, end };
}
