// B57-B F56 Bluff Meter: group-vote game inside a
// group room, behind flag f56_bluff_meter (default OFF
// every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). Queue pri 42.
// 0/56 promoted.
//
// Group-vote GAME only: the host posts a statement and
// its truth (hidden until reveal); joined members vote
// "bluff" or "true" privately; the host reveals truth
// + vote counts. NO lie inference, NO biometrics, NO
// face scanning, NO honesty score -- no such field or
// op exists. Individual votes are deleted at reveal
// (session-only results: counts only). End/expiry
// deletes votes and nulls statement + truth. Statement
// text is server-readable PLAINTEXT until P01 + P02.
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
// Code-point caps + well-formed (B56-A BB56-1 parity):
// DB char_length counts code points, not UTF-16 units.
const textOk = (v, min, max) => typeof v === "string" &&
  v.isWellFormed() &&
  [...v].length >= min && [...v].length <= max &&
  (min === 0 || v.trim() === v) &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/u.test(v);
export const BLUFF_TTL_MIN = 300;
export const BLUFF_TTL_MAX = 7200;
export const BLUFF_CAP = 16;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function bluffMeterService(database, resolve,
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
      new Date(now + BLUFF_TTL_MAX * 1000)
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
  // Lock order: resolve -> 142 account -> 142 room
  // (namespace 246187142, new; 140/141 minute/table).
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187142, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187142, hashtext($1))",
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
    `SELECT * FROM orbit_bluff_rounds
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  const participant = (db, round, accountId) => one(db,
    `SELECT * FROM orbit_bluff_participants
     WHERE round_id=$1 AND account_id=$2`,
    [round, accountId]);
  const terminate = async (db, row, state, now) => {
    await db.query(
      `DELETE FROM orbit_bluff_votes WHERE round_id=$1`,
      [row.id]);
    const updated = await one(db,
      `UPDATE orbit_bluff_rounds
       SET state=$2, statement=NULL, truth=NULL,
           terminal_at=$3
       WHERE id=$1 AND state IN ('open','revealed')
       RETURNING *`,
      [row.id, state, new Date(now)]);
    return updated ?? { ...row, state, statement: null,
      truth: null };
  };
  const settle = async (db, row, now) => {
    if (!row || !["open", "revealed"].includes(row.state) ||
        +new Date(row.expires_at) > now) return row;
    return terminate(db, row, "expired", now);
  };
  // B56-A BB56-3 parity: pre-settle in its own committed
  // transaction before the op, but only for a caller
  // tied to the round (host/participant/active member),
  // so a refused op cannot roll the expiry back and a
  // foreign caller neither mutates nor oracles it.
  // Resolve/clock are read twice per such op; flipping
  // clock between readings is the known residual.
  const preSettle = async (access, room, round) => {
    await transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const row = await byId(db, room, round);
      if (!row) return;
      const own = await participant(db, row.id, p.accountId);
      const list = await memberList(db, room);
      if (row.host === p.accountId || own ||
          (list && list.includes(p.accountId)))
        await settle(db, row, nowMs());
    });
  };
  // B58-A BA58-2: open settled only 'open' rows inside
  // its own transaction, so an expired revealed round
  // kept statement/truth past expiry, and a refused
  // open rolled any settlement back (verified).
  // Pre-settle every live round in the room in its own
  // committed transaction, member-tied only, so a
  // foreign caller neither mutates nor oracles it.
  const preSettleRoom = async (access, room) => {
    await transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const list = await memberList(db, room);
      if (!list || !list.includes(p.accountId)) return;
      const now = nowMs();
      const live = (await db.query(
        `SELECT * FROM orbit_bluff_rounds
         WHERE room_id=$1 AND state IN ('open','revealed')
         FOR UPDATE`, [room])).rows;
      for (const row of live) await settle(db, row, now);
    });
  };
  const shape = (row, duplicate) => ({
    id: row.id, room: row.room_id, state: row.state,
    expiresAt: new Date(row.expires_at).toISOString(),
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function open(access, data) {
    const input = exact(data, ["room", "clientId",
      "statement", "truth", "ttlSeconds"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      textOk(input.statement, 1, 280) &&
      typeof input.truth === "boolean" &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= BLUFF_TTL_MIN &&
      input.ttlSeconds <= BLUFF_TTL_MAX);
    const payloadHash = hashOf([input.room,
      input.statement, input.truth, input.ttlSeconds]);
    await preSettleRoom(access, input.room);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_bluff_rounds
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(await settle(db, prior, now), true);
      }
      // One voting round per room; a revealed round is
      // results-only and does not block the next round.
      // Settle stale first.
      const live = (await db.query(
        `SELECT * FROM orbit_bluff_rounds
         WHERE room_id=$1 AND state='open'
         FOR UPDATE`, [input.room])).rows;
      for (const row of live) await settle(db, row, now);
      const still = await one(db,
        `SELECT count(*)::int AS n FROM orbit_bluff_rounds
         WHERE room_id=$1 AND state='open'`,
        [input.room]);
      check(still.n === 0, "id_conflict");
      const row = await one(db,
        `INSERT INTO orbit_bluff_rounds
           (id, room_id, host, client_id, payload_hash,
            statement, truth, state, created_at, expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'open',$8,$9)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.clientId, payloadHash, input.statement,
          input.truth, new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      await db.query(
        `INSERT INTO orbit_bluff_participants
           (round_id, account_id, client_id, state,
            joined_at)
         VALUES($1,$2,$3,'active',$4)`,
        [row.id, p.accountId, randomUUID(), new Date(now)]);
      return shape(row, false);
    });
  }

  async function join(access, data) {
    const input = exact(data, ["room", "round", "clientId"]);
    check(uuidOk(input.room) && uuidOk(input.round) &&
      uuidOk(input.clientId));
    await preSettle(access, input.room, input.round);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.round), now);
      check(row && row.state === "open", "unavailable");
      const own = await participant(db, row.id, p.accountId);
      // B58-A BA58-1: the duplicate path swallowed a
      // clientId already spent on another round
      // (verified duplicate:true; BA57-5 parity). A
      // spent clientId conflicts unless it is this
      // round's own active join being replayed.
      const reused = await one(db,
        `SELECT round_id FROM orbit_bluff_participants
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      check(!reused || (own?.state === "active" &&
        reused.round_id === row.id), "id_conflict");
      if (own?.state === "active")
        return { room: input.room, round: row.id,
          state: row.state, joined: true, duplicate: true };
      const agg = await one(db,
        `SELECT count(*)::int AS n
         FROM orbit_bluff_participants
         WHERE round_id=$1 AND state='active'`, [row.id]);
      check(agg.n < BLUFF_CAP, "rate_limited");
      if (own) {
        await db.query(
          `UPDATE orbit_bluff_participants
           SET state='active', client_id=$3, joined_at=$4
           WHERE round_id=$1 AND account_id=$2`,
          [row.id, p.accountId, input.clientId,
            new Date(now)]);
      } else {
        await db.query(
          `INSERT INTO orbit_bluff_participants
             (round_id, account_id, client_id, state,
              joined_at)
           VALUES($1,$2,$3,'active',$4)`,
          [row.id, p.accountId, input.clientId,
            new Date(now)]);
      }
      return { room: input.room, round: row.id,
        state: row.state, joined: true, duplicate: false };
    });
  }

  // Private vote: nobody sees another's choice, and
  // counts stay hidden until the host reveal.
  async function vote(access, data) {
    const input = exact(data,
      ["room", "round", "clientId", "choice"]);
    check(uuidOk(input.room) && uuidOk(input.round) &&
      uuidOk(input.clientId) &&
      (input.choice === "bluff" || input.choice === "true"));
    const payloadHash = hashOf([input.round, input.choice]);
    await preSettle(access, input.room, input.round);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.round), now);
      check(row, "unavailable");
      const prior = await one(db,
        `SELECT * FROM orbit_bluff_votes
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash &&
          prior.round_id === row.id, "id_conflict");
        return { room: input.room, round: row.id,
          state: row.state, duplicate: true };
      }
      check(row.state === "open" &&
        row.host !== p.accountId, "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own?.state === "active", "unavailable");
      await db.query(
        `INSERT INTO orbit_bluff_votes
           (id, round_id, account_id, client_id, choice,
            payload_hash, created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (round_id, account_id)
         DO UPDATE SET choice=EXCLUDED.choice,
           client_id=EXCLUDED.client_id,
           payload_hash=EXCLUDED.payload_hash,
           created_at=EXCLUDED.created_at`,
        [randomUUID(), row.id, p.accountId, input.clientId,
          input.choice, payloadHash, new Date(now)]);
      return { room: input.room, round: row.id,
        state: row.state, duplicate: false };
    });
  }

  async function state(access, data) {
    const input = exact(data, ["room", "round"]);
    check(uuidOk(input.room) && uuidOk(input.round));
    await preSettle(access, input.room, input.round);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.round), now);
      check(row, "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own?.state === "active" ||
        (own && row.state !== "open"), "unavailable");
      const players = (await db.query(
        `SELECT account_id FROM orbit_bluff_participants
         WHERE round_id=$1 AND state='active'
         ORDER BY joined_at, account_id`, [row.id])).rows
        .map((r) => r.account_id);
      const ownVote = row.state === "open"
        ? (await one(db,
            `SELECT choice FROM orbit_bluff_votes
             WHERE round_id=$1 AND account_id=$2`,
            [row.id, p.accountId]))?.choice ?? null
        : null;
      const voteCount = row.state === "open"
        ? (await one(db,
            `SELECT count(*)::int AS n FROM orbit_bluff_votes
             WHERE round_id=$1`, [row.id])).n
        : row.vote_bluff + row.vote_true;
      const revealed = row.state === "revealed";
      return { room: input.room, round: row.id,
        host: row.host, state: row.state,
        statement: row.statement,
        truth: revealed ? row.truth : null,
        counts: revealed ? { bluff: row.vote_bluff,
          true: row.vote_true, correct: row.vote_correct }
          : null,
        players, ownVote, voteCount,
        expiresAt: new Date(row.expires_at).toISOString() };
    });
  }

  // Host reveal: truth + counts become visible and
  // individual votes are deleted in the same txn.
  async function reveal(access, data) {
    const input = exact(data, ["room", "round"]);
    check(uuidOk(input.room) && uuidOk(input.round));
    await preSettle(access, input.room, input.round);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.round), now);
      check(row && row.host === p.accountId, "unavailable");
      if (row.state === "revealed")
        return { room: input.room, round: row.id,
          state: row.state, revealed: false,
          truth: row.truth,
          counts: { bluff: row.vote_bluff,
            true: row.vote_true,
            correct: row.vote_correct } };
      check(row.state === "open", "unavailable");
      const agg = await one(db,
        `SELECT
           count(*) FILTER (WHERE choice='bluff')::int
             AS bluff,
           count(*) FILTER (WHERE choice='true')::int
             AS true_votes
         FROM orbit_bluff_votes WHERE round_id=$1`,
        [row.id]);
      const correct = row.truth ? agg.true_votes : agg.bluff;
      await db.query(
        `DELETE FROM orbit_bluff_votes WHERE round_id=$1`,
        [row.id]);
      await db.query(
        `UPDATE orbit_bluff_rounds
         SET state='revealed', vote_bluff=$2, vote_true=$3,
             vote_correct=$4
         WHERE id=$1`,
        [row.id, agg.bluff, agg.true_votes, correct]);
      return { room: input.room, round: row.id,
        state: "revealed", revealed: true,
        truth: row.truth,
        counts: { bluff: agg.bluff, true: agg.true_votes,
          correct } };
    });
  }

  // Host cannot leave a live round (BB56-4 parity): the
  // host's exit is reveal/end. Non-host leave removes
  // the leaver's vote; no membership needed to leave.
  async function leave(access, data) {
    const input = exact(data, ["room", "round"]);
    check(uuidOk(input.room) && uuidOk(input.round));
    await preSettle(access, input.room, input.round);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.round), now);
      check(row, "unavailable");
      const own = await participant(db, row.id, p.accountId);
      check(own, "unavailable");
      if (own.state !== "active")
        return { room: input.room, round: row.id,
          state: row.state, left: false };
      check(!(row.host === p.accountId &&
        row.state === "open"), "unavailable");
      await db.query(
        `UPDATE orbit_bluff_participants SET state='left'
         WHERE round_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      await db.query(
        `DELETE FROM orbit_bluff_votes
         WHERE round_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      return { room: input.room, round: row.id,
        state: row.state, left: true };
    });
  }

  async function end(access, data) {
    const input = exact(data, ["room", "round"]);
    check(uuidOk(input.room) && uuidOk(input.round));
    await preSettle(access, input.room, input.round);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.round), now);
      check(row && row.host === p.accountId, "unavailable");
      if (!["open", "revealed"].includes(row.state))
        return { room: input.room, round: row.id,
          state: row.state, ended: false };
      await terminate(db, row, "ended", now);
      return { room: input.room, round: row.id,
        state: "ended", ended: true };
    });
  }

  return { open, join, vote, state, reveal, leave, end };
}
