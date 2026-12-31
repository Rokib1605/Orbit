// B55-B F28 Adda Switch: private-threshold topic switch
// in a group room, behind flag f28_adda_switch (default
// OFF every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). Queue pri 36 (F24
// blocked design-only, skipped). 0/56 promoted.
//
// A member proposes a topic + private threshold; the
// threshold is shown only to the proposer, the vote
// count and voter identities are never exposed to
// anyone, and votes are deleted at any terminal state.
// When private votes reach the threshold the room
// switches: the topic becomes that room's current topic
// only -- proposals, votes and topics never cross rooms
// (every op binds room + proposal and re-checks active
// group membership; foreign/non-member/cross-room all
// collapse to uniform unavailable, no existence oracle).
// Topic is server-readable PLAINTEXT until P01 + P02.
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
export const SWITCH_TTL_MIN = 60;
export const SWITCH_TTL_MAX = 86400;
export const SWITCH_THRESHOLD_MAX = 16;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function addaSwitchService(database, resolve,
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
      new Date(now + SWITCH_TTL_MAX * 1000)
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
  // Lock order: resolve -> 136 account -> 136 room
  // (namespace 246187136, new; 135 draft teleport).
  // Account-then-room everywhere: serializes one
  // account's clientIds across rooms and all members
  // within a room, no lock-order inversion.
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187136, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187136, hashtext($1))",
      [`r:${room}`]);
  };
  // Active members of an open group room the caller
  // belongs to; anything else is uniform unavailable.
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
  // Lazily expire an open proposal past its TTL; votes
  // are deleted at every terminal transition.
  const settle = async (db, row, now) => {
    if (!row || row.state !== "open" ||
        +new Date(row.expires_at) > now) return row;
    await db.query(
      "DELETE FROM orbit_switch_votes WHERE proposal_id=$1",
      [row.id]);
    const updated = await one(db,
      `UPDATE orbit_switch_proposals
       SET state='expired', terminal_at=$2
       WHERE id=$1 AND state='open' RETURNING *`,
      [row.id, new Date(now)]);
    return updated ?? { ...row, state: "expired" };
  };
  const byId = (db, room, id) => one(db,
    `SELECT * FROM orbit_switch_proposals
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  // B56-A BB56-3: settle() inside the op transaction
  // was rolled back by a later refusal (vote/unvote on
  // an expired proposal), leaving private votes at rest
  // past TTL. Pre-settle in its own committed
  // transaction first (BB55-3 sweep parity), but only
  // for a caller tied to the row -- proposer, voter or
  // active room member -- so a foreign caller neither
  // mutates nor oracles it. Resolve runs twice (as in
  // message-teleport's sweep); a flipping clock between
  // the two readings is the known residual.
  const presettle = (access, room, id) =>
    transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const row = await byId(db, room, id);
      if (!row || row.state !== "open") return;
      let allowed = row.proposer === p.accountId ||
        !!(await one(db,
          `SELECT 1 FROM orbit_switch_votes
           WHERE proposal_id=$1 AND account_id=$2`,
          [row.id, p.accountId]));
      if (!allowed) {
        try { await members(db, p, room); allowed = true; }
        catch { /* foreign: main op refuses uniformly */ }
      }
      if (allowed) await settle(db, row, nowMs());
    });
  const shape = (row, p, ownVoted, duplicate) => ({
    id: row.id, room: row.room_id, topic: row.topic,
    state: row.state,
    // Private threshold: proposer only, never a count.
    threshold: row.proposer === p.accountId
      ? row.threshold : null,
    ownVoted,
    expiresAt: new Date(row.expires_at).toISOString(),
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function propose(access, data) {
    const input = exact(data,
      ["room", "clientId", "topic", "threshold",
       "ttlSeconds"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      textOk(input.topic, 1, 80) &&
      Number.isInteger(input.threshold) &&
      input.threshold >= 2 &&
      input.threshold <= SWITCH_THRESHOLD_MAX &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= SWITCH_TTL_MIN &&
      input.ttlSeconds <= SWITCH_TTL_MAX);
    const payloadHash = hashOf([input.room, input.topic,
      input.threshold, input.ttlSeconds]);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const list = await members(db, p, input.room);
      check(input.threshold <= list.length);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_switch_proposals
         WHERE proposer=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        const settled = await settle(db, prior, now);
        // B56-A BB56-6: replay reported ownVoted:false
        // while the proposer's private vote was live.
        const own = settled.state === "open" && await one(db,
          `SELECT 1 FROM orbit_switch_votes
           WHERE proposal_id=$1 AND account_id=$2`,
          [settled.id, p.accountId]);
        return shape(settled, p, !!own, true);
      }
      const live = await one(db,
        `SELECT * FROM orbit_switch_proposals
         WHERE room_id=$1 AND state='open' FOR UPDATE`,
        [input.room]);
      if (live) {
        const settled = await settle(db, live, now);
        check(settled.state !== "open", "id_conflict");
      }
      const row = await one(db,
        `INSERT INTO orbit_switch_proposals
           (id, room_id, proposer, client_id, topic,
            threshold, payload_hash, state, created_at,
            expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'open',$8,$9)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.clientId, input.topic, input.threshold,
          payloadHash, new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      // Proposer's own vote is the private first vote.
      await db.query(
        `INSERT INTO orbit_switch_votes
           (proposal_id, account_id, client_id, created_at)
         VALUES($1,$2,$3,$4)`,
        [row.id, p.accountId, randomUUID(), new Date(now)]);
      return shape(row, p, true, false);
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
      let live = await one(db,
        `SELECT * FROM orbit_switch_proposals
         WHERE room_id=$1 AND state='open' FOR UPDATE`,
        [input.room]);
      live = await settle(db, live, now);
      const current = await one(db,
        `SELECT topic FROM orbit_switch_proposals
         WHERE room_id=$1 AND state='switched'
         ORDER BY created_seq DESC LIMIT 1`,
        [input.room]);
      let proposal = null;
      if (live && live.state === "open") {
        const own = await one(db,
          `SELECT 1 FROM orbit_switch_votes
           WHERE proposal_id=$1 AND account_id=$2`,
          [live.id, p.accountId]);
        proposal = shape(live, p, !!own);
      }
      return { room: input.room, proposal,
        currentTopic: current?.topic ?? null };
    });
  }

  async function vote(access, data) {
    const input = exact(data,
      ["room", "proposal", "clientId"]);
    check(uuidOk(input.room) && uuidOk(input.proposal) &&
      uuidOk(input.clientId));
    await presettle(access, input.room, input.proposal);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.proposal), now);
      check(row && row.state === "open", "unavailable");
      const reused = await one(db,
        `SELECT proposal_id FROM orbit_switch_votes
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      check(!reused || reused.proposal_id === row.id,
        "id_conflict");
      const own = await one(db,
        `SELECT 1 FROM orbit_switch_votes
         WHERE proposal_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      if (own)
        return { room: input.room, proposal: row.id,
          state: "open", voted: true, duplicate: true };
      await db.query(
        `INSERT INTO orbit_switch_votes
           (proposal_id, account_id, client_id, created_at)
         VALUES($1,$2,$3,$4)`,
        [row.id, p.accountId, input.clientId,
          new Date(now)]);
      const n = await one(db,
        `SELECT count(*)::int AS n FROM orbit_switch_votes
         WHERE proposal_id=$1`, [row.id]);
      if (n.n >= row.threshold) {
        await db.query(
          `DELETE FROM orbit_switch_votes
           WHERE proposal_id=$1`, [row.id]);
        await db.query(
          `UPDATE orbit_switch_proposals
           SET state='switched', terminal_at=$2
           WHERE id=$1 AND state='open'`,
          [row.id, new Date(now)]);
        return { room: input.room, proposal: row.id,
          state: "switched", voted: true, duplicate: false };
      }
      return { room: input.room, proposal: row.id,
        state: "open", voted: true, duplicate: false };
    });
  }

  async function unvote(access, data) {
    const input = exact(data, ["room", "proposal"]);
    check(uuidOk(input.room) && uuidOk(input.proposal));
    await presettle(access, input.room, input.proposal);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.proposal), now);
      // Withdrawal needs no current membership, but only
      // an open proposal in the named room can be unvoted;
      // switched/cancelled/expired/foreign are uniform.
      check(row && row.state === "open", "unavailable");
      const removed = await one(db,
        `DELETE FROM orbit_switch_votes
         WHERE proposal_id=$1 AND account_id=$2
         RETURNING account_id`, [row.id, p.accountId]);
      return { room: input.room, proposal: row.id,
        state: "open", removed: !!removed };
    });
  }

  async function cancel(access, data) {
    const input = exact(data, ["room", "proposal"]);
    check(uuidOk(input.room) && uuidOk(input.proposal));
    await presettle(access, input.room, input.proposal);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.proposal), now);
      check(row && row.proposer === p.accountId,
        "unavailable");
      if (row.state !== "open")
        return { room: input.room, proposal: row.id,
          state: row.state, cancelled: false };
      await db.query(
        "DELETE FROM orbit_switch_votes WHERE proposal_id=$1",
        [row.id]);
      await db.query(
        `UPDATE orbit_switch_proposals
         SET state='cancelled', terminal_at=$2
         WHERE id=$1 AND state='open'`,
        [row.id, new Date(now)]);
      return { room: input.room, proposal: row.id,
        state: "cancelled", cancelled: true };
    });
  }

  return { propose, state, vote, unvote, cancel };
}
