// B59-B F43 Surprise Room: hidden-membership session in a
// group room, behind flag f43_surprise_room (default OFF
// every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). Queue pri 49. 0/56.
//
// Invitees consent (accept/decline) before reveal;
// pre-reveal state is counts only -- accepter
// identities are hidden even from the host, so nobody
// can be pressured. Reveal (host, >=1 accepted)
// exposes accepted members to host + accepted only;
// declined/pending are never revealed. Honest limit:
// server knows the mapping, metadata/timing
// non-leakage NOT claimed, safety review owed.
// End/expiry delete invites + null label. Label
// server-readable plaintext until P01 + P02 + P06.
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
export const SURPRISE_TTL_MIN = 300;
export const SURPRISE_TTL_MAX = 86400;
export const SURPRISE_CAP = 32;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function surpriseRoomService(database, resolve,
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
      new Date(now + SURPRISE_TTL_MAX * 1000)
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
  // Lock order: resolve -> 149 account -> 149 room.
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187149, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187149, hashtext($1))",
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
    `SELECT * FROM orbit_surprise_sessions
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  const inviteOf = (db, session, accountId) => one(db,
    `SELECT * FROM orbit_surprise_invites
     WHERE session_id=$1 AND account_id=$2`,
    [session, accountId]);
  const live = (row) =>
    row && (row.state === "open" || row.state === "revealed");
  const terminate = async (db, row, state, now) => {
    await db.query(
      `DELETE FROM orbit_surprise_invites WHERE session_id=$1`,
      [row.id]);
    const updated = await one(db,
      `UPDATE orbit_surprise_sessions
       SET state=$2, label=NULL, terminal_at=$3
       WHERE id=$1 AND state IN ('open','revealed')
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
  const preSettle = async (access, room, session) => {
    await transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const row = await byId(db, room, session);
      if (!row) return;
      const own = await inviteOf(db, row.id, p.accountId);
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
        `SELECT * FROM orbit_surprise_sessions
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, clientId]);
      if (prior) await settle(db, prior, now);
      const list = await memberList(db, room);
      if (!list || !list.includes(p.accountId)) return;
      const rows = (await db.query(
        `SELECT * FROM orbit_surprise_sessions
         WHERE room_id=$1 AND state IN ('open','revealed')
         FOR UPDATE`, [room])).rows;
      for (const row of rows) await settle(db, row, now);
    });
  };
  const shape = (row, duplicate, extra = {}) => ({
    id: row.id, room: row.room_id, state: row.state,
    expiresAt: new Date(row.expires_at).toISOString(),
    ...extra,
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function open(access, data) {
    const input = exact(data,
      ["room", "clientId", "label", "ttlSeconds"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      textOk(input.label, 1, 80) &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= SURPRISE_TTL_MIN &&
      input.ttlSeconds <= SURPRISE_TTL_MAX);
    const payloadHash = hashOf([input.room, input.label,
      input.ttlSeconds]);
    await preSettleOpen(access, input.room, input.clientId);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_surprise_sessions
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(await settle(db, prior, now), true);
      }
      const rows = (await db.query(
        `SELECT * FROM orbit_surprise_sessions
         WHERE room_id=$1 AND state IN ('open','revealed')
         FOR UPDATE`, [input.room])).rows;
      for (const row of rows) await settle(db, row, now);
      const still = await one(db,
        `SELECT count(*)::int AS n FROM orbit_surprise_sessions
         WHERE room_id=$1 AND state IN ('open','revealed')`,
        [input.room]);
      check(still.n === 0, "id_conflict");
      const row = await one(db,
        `INSERT INTO orbit_surprise_sessions
           (id, room_id, host, client_id, payload_hash,
            label, state, created_at, expires_at)
         VALUES($1,$2,$3,$4,$5,$6,'open',$7,$8)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.clientId, payloadHash, input.label,
          new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      return shape(row, false);
    });
  }

  // Host-only invite; invitee must be an active member.
  // Uniform unavailable: no existence oracle.
  async function invite(access, data) {
    const input = exact(data,
      ["room", "session", "clientId", "invitee"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      uuidOk(input.clientId) && uuidOk(input.invitee));
    const payloadHash = hashOf([input.session,
      input.invitee]);
    await preSettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const list = await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.host === p.accountId &&
        row.state === "open", "unavailable");
      check(input.invitee !== p.accountId &&
        list.includes(input.invitee), "unavailable");
      const prior = await one(db,
        `SELECT * FROM orbit_surprise_invites
         WHERE session_id=$1 AND client_id=$2`,
        [row.id, input.clientId]);
      if (prior) {
        // B60-A BA60-4: replay after the invitee left
        // reported duplicate success while nothing was
        // invited (shot-withdraw parity).
        check(prior.payload_hash === payloadHash &&
          prior.session_id === row.id &&
          prior.state !== "left", "id_conflict");
        return { room: input.room, session: row.id,
          state: row.state, duplicate: true };
      }
      // Unique key is (invitee, client_id): the same
      // pair in another live session crashed raw on
      // insert. Pin it id_conflict.
      const spent = await one(db,
        `SELECT session_id FROM orbit_surprise_invites
         WHERE account_id=$1 AND client_id=$2`,
        [input.invitee, input.clientId]);
      check(!spent, "id_conflict");
      const existing = await inviteOf(db, row.id,
        input.invitee);
      if (existing && existing.state !== "left")
        return { room: input.room, session: row.id,
          state: row.state, duplicate: true };
      if (existing) {
        // Fresh invite after leave re-invites.
        await db.query(
          `UPDATE orbit_surprise_invites
           SET state='invited', client_id=$3,
               payload_hash=$4, created_at=$5
           WHERE session_id=$1 AND account_id=$2`,
          [row.id, input.invitee, input.clientId,
            payloadHash, new Date(now)]);
        return { room: input.room, session: row.id,
          state: row.state, duplicate: false };
      }
      const agg = await one(db,
        `SELECT count(*)::int AS n FROM orbit_surprise_invites
         WHERE session_id=$1`, [row.id]);
      check(agg.n < SURPRISE_CAP, "rate_limited");
      // client_id is the host's idempotency key for
      // this invite (replay/conflict checked above).
      await db.query(
        `INSERT INTO orbit_surprise_invites
           (session_id, account_id, client_id,
            payload_hash, state, created_at)
         VALUES($1,$2,$3,$4,'invited',$5)`,
        [row.id, input.invitee, input.clientId,
          payloadHash, new Date(now)]);
      return { room: input.room, session: row.id,
        state: row.state, duplicate: false };
    });
  }

  // Consent response; only while hidden (open).
  async function respond(access, data) {
    const input = exact(data, ["room", "session", "accept"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      typeof input.accept === "boolean");
    await preSettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.state === "open", "unavailable");
      const own = await inviteOf(db, row.id, p.accountId);
      check(own && own.state !== "left", "unavailable");
      const next = input.accept ? "accepted" : "declined";
      await db.query(
        `UPDATE orbit_surprise_invites SET state=$3
         WHERE session_id=$1 AND account_id=$2`,
        [row.id, p.accountId, next]);
      return { room: input.room, session: row.id,
        state: row.state, ownState: next };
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
      const isHost = row.host === p.accountId;
      const own = await inviteOf(db, row.id, p.accountId);
      check(isHost || (own && own.state !== "left") ||
        (own && !live(row)), "unavailable");
      const counts = await one(db,
        `SELECT
           count(*)::int AS invited,
           count(*) FILTER (WHERE state='accepted')::int
             AS accepted
         FROM orbit_surprise_invites WHERE session_id=$1`,
        [row.id]);
      const base = { room: input.room, session: row.id,
        state: row.state, label: row.label,
        invitedCount: counts.invited,
        acceptedCount: counts.accepted,
        ownState: isHost ? "host" : own.state,
        expiresAt: new Date(row.expires_at).toISOString() };
      // Identities only after reveal, only to host +
      // accepted. Pre-reveal: counts only, for everyone.
      if (row.state === "revealed" &&
          (isHost || own?.state === "accepted")) {
        const rows = (await db.query(
          `SELECT account_id FROM orbit_surprise_invites
           WHERE session_id=$1 AND state='accepted'
           ORDER BY account_id`, [row.id])).rows;
        base.members = rows.map((r) => r.account_id);
      }
      return base;
    });
  }

  async function reveal(access, data) {
    const input = exact(data, ["room", "session"]);
    check(uuidOk(input.room) && uuidOk(input.session));
    await preSettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      // B60-A BA60-4: reveal exposes accepter
      // identities; a host removed from the room must
      // not reveal them (state already required this).
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.host === p.accountId, "unavailable");
      if (row.state === "revealed")
        return { room: input.room, session: row.id,
          state: row.state, revealed: false };
      check(row.state === "open", "unavailable");
      const agg = await one(db,
        `SELECT count(*)::int AS n FROM orbit_surprise_invites
         WHERE session_id=$1 AND state='accepted'`, [row.id]);
      check(agg.n >= 1, "unavailable");
      await db.query(
        `UPDATE orbit_surprise_sessions SET state='revealed'
         WHERE id=$1`, [row.id]);
      return { room: input.room, session: row.id,
        state: "revealed", revealed: true,
        acceptedCount: agg.n };
    });
  }

  // Accepted/invited member may leave any time; host
  // exit is end (BB56-4 parity). No membership needed.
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
      const own = await inviteOf(db, row.id, p.accountId);
      check(own, "unavailable");
      if (own.state === "left")
        return { room: input.room, session: row.id,
          state: row.state, left: false };
      await db.query(
        `UPDATE orbit_surprise_invites SET state='left'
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
      if (!live(row))
        return { room: input.room, session: row.id,
          state: row.state, ended: false };
      await terminate(db, row, "ended", now);
      return { room: input.room, session: row.id,
        state: "ended", ended: true };
    });
  }

  return { open, invite, respond, state, reveal, leave,
    end };
}
