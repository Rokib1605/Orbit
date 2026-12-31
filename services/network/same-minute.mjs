// B56-B F27 Same Minute: up to four concurrent clips
// in one shared 60 s sync window in a group room,
// behind flag f27_same_minute (default OFF every mode
// incl. lab, staging synthetic-ack opt-in only,
// production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). Queue pri 40. 0/56
// promoted.
//
// Four concurrent clips, sync + consent per clip: a
// clip is a plaintext text token submitted by its own
// author only with explicit consent:true (no author or
// media field is accepted), at most four active clips
// (slots 0-3), one per author. The host starts one
// server-timestamped 60 s window; every participant
// reads the same syncStartsAt/syncEndsAt and an
// elapsedMs derived from the server clock, so all
// clips share the same minute. Withdrawing consent
// (or leaving) nulls the token everywhere without
// moving the window; tokens are also nulled at
// finish/end/expiry. NO media bytes, NO recording, NO
// call transport exists. Token text is server-readable
// PLAINTEXT until P01 + P02 + P05; no media/call claim.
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
export const MINUTE_TTL_MIN = 300;
export const MINUTE_TTL_MAX = 7200;
export const MINUTE_CAP = 16
export const MINUTE_CLIPS_MAX = 4;
export const MINUTE_WINDOW_MS = 60000;;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");


export function sameMinuteService(database, resolve,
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
      new Date(now + MINUTE_TTL_MAX * 1000)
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
  // Lock order: resolve -> 140 account -> 140 room
  // (namespace 246187140, new; 139 pass the mic).
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187140, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187140, hashtext($1))",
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
    `SELECT * FROM orbit_minute_sessions
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  const participant = (db, session, accountId) => one(db,
    `SELECT * FROM orbit_minute_participants
     WHERE session_id=$1 AND account_id=$2`,
    [session, accountId]);
  const terminate = async (db, row, state, now) => {
    await db.query(
      `UPDATE orbit_minute_clips SET token=NULL
       WHERE session_id=$1`, [row.id]);
    const updated = await one(db,
      `UPDATE orbit_minute_sessions
       SET state=$2, terminal_at=$3
       WHERE id=$1 AND state IN ('lobby','live')
       RETURNING *`, [row.id, state, new Date(now)]);
    return updated ?? { ...row, state };
  };
  // Window end finishes (tokens nulled); TTL expiry
  // expires. Either way no token survives terminal.
  const settle = async (db, row, now) => {
    if (!row || !["lobby", "live"].includes(row.state))
      return row;
    if (row.state === "live" && row.sync_ends_at &&
        +new Date(row.sync_ends_at) <= now)
      return terminate(db, row, "finished", now);
    if (+new Date(row.expires_at) <= now)
      return terminate(db, row, "expired", now);
    return row;
  };
  // B57-A BA57-2: settle() inside the op transaction
  // meant a later refusal rolled the expiry/window-end
  // back, leaving clip tokens at rest past TTL/window
  // (BB56-3 parity). Pre-settle in its own committed
  // transaction, but only for a caller tied to the row
  // (host, participant or active room member), so a
  // foreign caller neither mutates nor oracles it.
  // Resolve/clock are read twice per such op; flipping
  // clock between readings is the known residual.
  const tied = async (db, p, room, row) => {
    if (row.host === p.accountId ||
        await participant(db, row.id, p.accountId))
      return true;
    try { await members(db, p, room); return true; }
    catch { return false; }
  };
  const presettle = (access, room, id) =>
    transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const row = await byId(db, room, id);
      if (!row || !["lobby", "live"].includes(row.state))
        return;
      if (await tied(db, p, room, row))
        await settle(db, row, nowMs());
    });
  // Open refusals (id_conflict) likewise rolled back
  // settling the caller's own prior session and the
  // room's live session. Host is tied to the prior;
  // the room session needs active membership.
  const presettleOpen = (access, room, clientId) =>
    transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_minute_sessions
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, clientId]);
      if (prior) await settle(db, prior, now);
      let member = false;
      try { await members(db, p, room); member = true; }
      catch { /* foreign: main op refuses uniformly */ }
      if (member) {
        const live = await one(db,
          `SELECT * FROM orbit_minute_sessions
           WHERE room_id=$1 AND state IN ('lobby','live')
           FOR UPDATE`, [room]);
        if (live) await settle(db, live, now);
      }
    });
  const shape = (row, duplicate) => ({
    id: row.id, room: row.room_id, state: row.state,
    syncStartsAt: row.sync_starts_at
      ? new Date(row.sync_starts_at).toISOString() : null,
    syncEndsAt: row.sync_ends_at
      ? new Date(row.sync_ends_at).toISOString() : null,
    expiresAt: new Date(row.expires_at).toISOString(),
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function open(access, data) {
    const input = exact(data, ["room", "clientId",
      "ttlSeconds"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= MINUTE_TTL_MIN &&
      input.ttlSeconds <= MINUTE_TTL_MAX);
    const payloadHash = hashOf([input.room,
      input.ttlSeconds]);
    await presettleOpen(access, input.room,
      input.clientId);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_minute_sessions
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(await settle(db, prior, now), true);
      }
      const live = await one(db,
        `SELECT * FROM orbit_minute_sessions
         WHERE room_id=$1 AND state IN ('lobby','live')
         FOR UPDATE`, [input.room]);
      if (live) {
        const settled = await settle(db, live, now);
        check(!["lobby", "live"].includes(settled.state),
          "id_conflict");
      }
      const row = await one(db,
        `INSERT INTO orbit_minute_sessions
           (id, room_id, host, client_id, payload_hash,
            state, created_at, expires_at)
         VALUES($1,$2,$3,$4,$5,'lobby',$6,$7)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.clientId, payloadHash, new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      await db.query(
        `INSERT INTO orbit_minute_participants
           (session_id, account_id, client_id, state,
            joined_at)
         VALUES($1,$2,$3,'active',$4)`,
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
        // B57-A BA57-5: a duplicate join must not
        // swallow a clientId already used elsewhere.
        if (input.clientId !== own.client_id) {
          const reused = await one(db,
            `SELECT session_id FROM orbit_minute_participants
             WHERE account_id=$1 AND client_id=$2`,
            [p.accountId, input.clientId]);
          check(!reused, "id_conflict");
        }
        return { room: input.room, session: row.id,
          state: row.state, joined: true, duplicate: true };
      }
      check(row.state === "lobby", "unavailable");
      const reused = await one(db,
        `SELECT session_id FROM orbit_minute_participants
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      check(!reused, "id_conflict");
      const agg = await one(db,
        `SELECT count(*)::int AS n
         FROM orbit_minute_participants
         WHERE session_id=$1 AND state='active'`, [row.id]);
      check(agg.n < MINUTE_CAP, "rate_limited");
      await db.query(
        `INSERT INTO orbit_minute_participants
           (session_id, account_id, client_id, state,
            joined_at)
         VALUES($1,$2,$3,'active',$4)`,
        [row.id, p.accountId, input.clientId,
          new Date(now)]);
      return { room: input.room, session: row.id,
        state: row.state, joined: true, duplicate: false };
    });
  }

  // Consent per clip: explicit consent:true, own token
  // only, lobby only, slots 0-3 (four concurrent max).
  async function clip(access, data) {
    const input = exact(data, ["room", "session",
      "clientId", "token", "consent"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      uuidOk(input.clientId) && textOk(input.token, 1, 200) &&
      input.consent === true);
    const payloadHash = hashOf([input.session, input.token]);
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
        `SELECT * FROM orbit_minute_clips
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash &&
          prior.session_id === row.id, "id_conflict");
        // B57-A BA57-4: consent was withdrawn (token
        // nulled, slot freed and possibly retaken) --
        // replay is not a duplicate success.
        check(prior.state === "active", "unavailable");
        return { room: input.room, session: row.id,
          state: row.state, slot: prior.slot,
          duplicate: true };
      }
      check(row.state === "lobby", "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own?.state === "active", "unavailable");
      const mine = await one(db,
        `SELECT id FROM orbit_minute_clips
         WHERE session_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      check(!mine, "id_conflict");
      const taken = new Set((await db.query(
        `SELECT slot FROM orbit_minute_clips
         WHERE session_id=$1 AND state='active'`,
        [row.id])).rows.map((r) => r.slot));
      check(taken.size < MINUTE_CLIPS_MAX, "rate_limited");
      const slot = [0, 1, 2, 3].find((x) => !taken.has(x));
      await db.query(
        `INSERT INTO orbit_minute_clips
           (id, session_id, account_id, client_id, token,
            payload_hash, slot, state, created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'active',$8)`,
        [randomUUID(), row.id, p.accountId, input.clientId,
          input.token, payloadHash, slot, new Date(now)]);
      return { room: input.room, session: row.id,
        state: row.state, slot, duplicate: false };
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
      check(now + MINUTE_WINDOW_MS <=
        +new Date(row.expires_at), "unavailable");
      const agg = await one(db,
        `SELECT count(*)::int AS n FROM orbit_minute_clips
         WHERE session_id=$1 AND state='active'`, [row.id]);
      check(agg.n >= 2, "unavailable");
      const updated = await one(db,
        `UPDATE orbit_minute_sessions
         SET state='live', sync_starts_at=$2,
             sync_ends_at=$3
         WHERE id=$1 AND state='lobby' RETURNING *`,
        [row.id, new Date(now),
          new Date(now + MINUTE_WINDOW_MS)]);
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
      const participants = (await db.query(
        `SELECT account_id FROM orbit_minute_participants
         WHERE session_id=$1 AND state='active'
         ORDER BY joined_at, account_id`, [row.id])).rows
        .map((r) => r.account_id);
      const clips = ["lobby", "live"].includes(row.state)
        ? (await db.query(
            `SELECT account_id, slot, token
             FROM orbit_minute_clips
             WHERE session_id=$1 AND state='active'
               AND token IS NOT NULL
             ORDER BY slot`, [row.id])).rows
            .map((r) => ({ account: r.account_id,
              slot: r.slot, token: r.token }))
        : [];
      const elapsedMs = row.sync_starts_at
        ? Math.min(MINUTE_WINDOW_MS, Math.max(0,
            now - +new Date(row.sync_starts_at)))
        : null;
      return { room: input.room, session: row.id,
        state: row.state, participants, clips,
        syncStartsAt: row.sync_starts_at
          ? new Date(row.sync_starts_at).toISOString() : null,
        syncEndsAt: row.sync_ends_at
          ? new Date(row.sync_ends_at).toISOString() : null,
        elapsedMs,
        expiresAt: new Date(row.expires_at).toISOString() };
    });
  }

  // Consent withdrawal: author only, no current room
  // membership needed (a removed author can still
  // withdraw); token nulled everywhere, window unmoved.
  async function withdraw(access, data) {
    const input = exact(data, ["room", "session"]);
    check(uuidOk(input.room) && uuidOk(input.session));
    await presettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row, "unavailable");
      const mine = await one(db,
        `SELECT * FROM orbit_minute_clips
         WHERE session_id=$1 AND account_id=$2 FOR UPDATE`,
        [row.id, p.accountId]);
      check(mine, "unavailable");
      if (mine.state !== "active" || mine.token === null)
        return { room: input.room, session: row.id,
          state: row.state, withdrawn: false };
      await db.query(
        `UPDATE orbit_minute_clips
         SET token=NULL, state='withdrawn' WHERE id=$1`,
        [mine.id]);
      let state = row.state;
      if (row.state === "live") {
        const agg = await one(db,
          `SELECT count(*)::int AS n FROM orbit_minute_clips
           WHERE session_id=$1 AND state='active'`, [row.id]);
        if (agg.n === 0) {
          await terminate(db, row, "finished", now);
          state = "finished";
        }
      }
      return { room: input.room, session: row.id,
        state, withdrawn: true };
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
          state: row.state, left: false };
      // B57-A BA57-3: host leaving stranded the session
      // -- start/end are host-only (BB56-4 parity). The
      // host's exit is end; refuse leave fail-closed.
      check(row.host !== p.accountId, "unavailable");
      await db.query(
        `UPDATE orbit_minute_participants SET state='left'
         WHERE session_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      await db.query(
        `UPDATE orbit_minute_clips
         SET token=NULL, state='withdrawn'
         WHERE session_id=$1 AND account_id=$2
           AND state='active'`, [row.id, p.accountId]);
      let state = row.state;
      if (row.state === "live") {
        const agg = await one(db,
          `SELECT count(*)::int AS n FROM orbit_minute_clips
           WHERE session_id=$1 AND state='active'`, [row.id]);
        if (agg.n === 0) {
          await terminate(db, row, "finished", now);
          state = "finished";
        }
      }
      return { room: input.room, session: row.id,
        state, left: true };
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
      await terminate(db, row, "ended", now);
      return { room: input.room, session: row.id,
        state: "ended", ended: true };
    });
  }

  return { open, join, clip, start, state, withdraw,
    leave, end };
}
