// B59-B F49 Moment Pool: consent + upload window, behind flag f49_moment_pool (default OFF
// every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). Queue pri 55. 0/56.
//
// Host opens a pool with an upload window inside
// its lifetime; members consent, then submit a
// moment REFERENCE only inside the window -- server
// never holds media bytes/originals (P04 owed,
// mediaBytesHeld:false), bytes field refused by
// exact shape. Withdrawal/leave delete the ref and
// revoke consent; state exposes counts + own ref
// only. Label/ref plaintext until P01+P02+P04.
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
export const POOL_WINDOW_MIN = 60;
export const POOL_TTL_MAX = 604800;
export const POOL_CAP = 32;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function momentPoolService(database, resolve,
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
      new Date(now + POOL_TTL_MAX * 1000)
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
  // Lock order: resolve -> 155 account -> 155 room.
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187155, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187155, hashtext($1))",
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
    `SELECT * FROM orbit_pool_sessions
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  const participant = (db, session, accountId) => one(db,
    `SELECT * FROM orbit_pool_participants
     WHERE session_id=$1 AND account_id=$2`,
    [session, accountId]);
  const terminate = async (db, row, state, now) => {
    await db.query(
      `DELETE FROM orbit_pool_submissions
       WHERE session_id=$1`, [row.id]);
    // B60-A BA60-5: participants + consent were
    // retained at terminal (pact/draw/surprise delete
    // theirs); consent must not outlive the pool.
    await db.query(
      `DELETE FROM orbit_pool_participants
       WHERE session_id=$1`, [row.id]);
    const updated = await one(db,
      `UPDATE orbit_pool_sessions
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
        `SELECT * FROM orbit_pool_sessions
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, clientId]);
      if (prior) await settle(db, prior, now);
      const list = await memberList(db, room);
      if (!list || !list.includes(p.accountId)) return;
      const rows = (await db.query(
        `SELECT * FROM orbit_pool_sessions
         WHERE room_id=$1 AND state IN ('open')
         FOR UPDATE`, [room])).rows;
      for (const row of rows) await settle(db, row, now);
    });
  };
  const shape = (row, duplicate, extra = {}) => ({
    id: row.id, room: row.room_id, state: row.state,
    label: row.label,
    windowEndsAt: new Date(row.window_ends_at)
      .toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    mediaBytesHeld: false,
    ...extra,
    ...(duplicate === undefined ? {} : { duplicate }),
  });
  const refOk = (v) => typeof v === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9:_-]{2,199}$/.test(v);

  // ttlSeconds is the pool lifetime; windowSeconds is
  // the upload window inside it (window <= ttl).
  async function open(access, data) {
    const input = exact(data, ["room", "clientId", "label",
      "windowSeconds", "ttlSeconds"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      textOk(input.label, 1, 80) &&
      Number.isInteger(input.windowSeconds) &&
      input.windowSeconds >= POOL_WINDOW_MIN &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= input.windowSeconds &&
      input.ttlSeconds <= POOL_TTL_MAX);
    const payloadHash = hashOf([input.room, input.label,
      input.windowSeconds, input.ttlSeconds]);
    await preSettleOpen(access, input.room, input.clientId);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_pool_sessions
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(await settle(db, prior, now), true);
      }
      const rows = (await db.query(
        `SELECT * FROM orbit_pool_sessions
         WHERE room_id=$1 AND state='open' FOR UPDATE`,
        [input.room])).rows;
      for (const row of rows) await settle(db, row, now);
      const still = await one(db,
        `SELECT count(*)::int AS n FROM orbit_pool_sessions
         WHERE room_id=$1 AND state='open'`, [input.room]);
      check(still.n === 0, "id_conflict");
      const row = await one(db,
        `INSERT INTO orbit_pool_sessions
           (id, room_id, host, client_id, payload_hash,
            label, window_ends_at, state, created_at,
            expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'open',$8,$9)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.clientId, payloadHash, input.label,
          new Date(now + input.windowSeconds * 1000),
          new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      return shape(row, false);
    });
  }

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
      if (own?.state === "active") {
        // B60-A BA60-1: duplicate swallowed a spent
        // clientId (BA59-1 parity).
        const spent = await one(db,
          `SELECT session_id FROM orbit_pool_participants
           WHERE account_id=$1 AND client_id=$2`,
          [p.accountId, input.clientId]);
        check(!spent || spent.session_id === row.id,
          "id_conflict");
        return { room: input.room, session: row.id,
          state: row.state, joined: true, duplicate: true };
      }
      const reused = await one(db,
        `SELECT session_id FROM orbit_pool_participants
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      check(!reused, "id_conflict");
      const agg = await one(db,
        `SELECT count(*)::int AS n
         FROM orbit_pool_participants
         WHERE session_id=$1 AND state='active'`, [row.id]);
      check(agg.n < POOL_CAP, "rate_limited");
      if (own) {
        await db.query(
          `UPDATE orbit_pool_participants
           SET state='active', consent=false, client_id=$3,
               joined_at=$4
           WHERE session_id=$1 AND account_id=$2`,
          [row.id, p.accountId, input.clientId,
            new Date(now)]);
      } else {
        await db.query(
          `INSERT INTO orbit_pool_participants
             (session_id, account_id, client_id, consent,
              state, joined_at)
           VALUES($1,$2,$3,false,'active',$4)`,
          [row.id, p.accountId, input.clientId,
            new Date(now)]);
      }
      return { room: input.room, session: row.id,
        state: row.state, joined: true, duplicate: false };
    });
  }

  async function consent(access, data) {
    const input = exact(data, ["room", "session", "consent"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      typeof input.consent === "boolean");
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
      await db.query(
        `UPDATE orbit_pool_participants SET consent=$3
         WHERE session_id=$1 AND account_id=$2`,
        [row.id, p.accountId, input.consent]);
      if (!input.consent)
        // B60-A BA60-5: null-ref tombstone, so replay
        // of the withdrawn submit cannot resurrect it.
        await db.query(
          `UPDATE orbit_pool_submissions
           SET moment_ref=NULL
           WHERE session_id=$1 AND account_id=$2`,
          [row.id, p.accountId]);
      return { room: input.room, session: row.id,
        state: row.state, consent: input.consent };
    });
  }

  // Reference only, inside the window, consent first.
  // A bytes field is refused by exact shape.
  async function submit(access, data) {
    const input = exact(data,
      ["room", "session", "clientId", "momentRef"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      uuidOk(input.clientId) && refOk(input.momentRef));
    const payloadHash = hashOf([input.session,
      input.momentRef]);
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
        `SELECT * FROM orbit_pool_submissions
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash &&
          prior.session_id === row.id &&
          prior.moment_ref !== null, "id_conflict");
        return { room: input.room, session: row.id,
          state: row.state, duplicate: true };
      }
      check(row.state === "open" &&
        now < +new Date(row.window_ends_at), "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own?.state === "active" && own.consent === true,
        "unavailable");
      const existing = await one(db,
        `SELECT * FROM orbit_pool_submissions
         WHERE session_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      if (existing) {
        await db.query(
          `UPDATE orbit_pool_submissions
           SET client_id=$3, payload_hash=$4, moment_ref=$5
           WHERE session_id=$1 AND account_id=$2`,
          [row.id, p.accountId, input.clientId,
            payloadHash, input.momentRef]);
      } else {
        await db.query(
          `INSERT INTO orbit_pool_submissions
             (session_id, account_id, client_id,
              payload_hash, moment_ref, created_at)
           VALUES($1,$2,$3,$4,$5,$6)`,
          [row.id, p.accountId, input.clientId,
            payloadHash, input.momentRef, new Date(now)]);
      }
      return { room: input.room, session: row.id,
        state: row.state, duplicate: false,
        mediaBytesHeld: false };
    });
  }

  // Counts + own ref only; other members' refs are
  // not exposed by this core (P04 viewing owed).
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
        `SELECT
           (SELECT count(*)::int FROM orbit_pool_participants
             WHERE session_id=$1 AND state='active')
             AS participants,
           (SELECT count(*)::int FROM orbit_pool_participants
             WHERE session_id=$1 AND state='active'
               AND consent) AS consented,
           (SELECT count(*)::int FROM orbit_pool_submissions
             WHERE session_id=$1
               AND moment_ref IS NOT NULL) AS submissions`,
        [row.id]);
      const mine = await one(db,
        `SELECT moment_ref FROM orbit_pool_submissions
         WHERE session_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      return shape(row, undefined, {
        windowOpen: row.state === "open" &&
          now < +new Date(row.window_ends_at),
        participantCount: agg.participants,
        consentedCount: agg.consented,
        submissionCount: agg.submissions,
        poolReady: agg.submissions >= 2 &&
          agg.consented >= agg.participants &&
          agg.participants >= 2,
        ownRef: mine?.moment_ref ?? null,
        ownConsent: own?.consent ?? false });
    });
  }

  // Withdrawal deletes the reference and revokes
  // consent. No membership needed.
  async function withdraw(access, data) {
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
      const mine = await one(db,
        `SELECT moment_ref FROM orbit_pool_submissions
         WHERE session_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      await db.query(
        `UPDATE orbit_pool_submissions SET moment_ref=NULL
         WHERE session_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      await db.query(
        `UPDATE orbit_pool_participants SET consent=false
         WHERE session_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      return { room: input.room, session: row.id,
        state: row.state,
        withdrawn: (mine?.moment_ref ?? null) !== null ||
          own.consent === true };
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
        `UPDATE orbit_pool_submissions SET moment_ref=NULL
         WHERE session_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      await db.query(
        `UPDATE orbit_pool_participants
         SET state='left', consent=false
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

  return { open, join, consent, submit, state, withdraw,
    leave, end };
}
