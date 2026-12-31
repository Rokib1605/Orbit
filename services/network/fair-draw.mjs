// B59-B F53 Fair Draw: commit-reveal draw, behind flag f53_fair_draw (default OFF
// every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). Queue pri 53. 0/56.
//
// Host commits sha256(secret) before entries close,
// reveal verifies the secret and derives the winner
// deterministically from secret + sorted entrant
// ids; transcriptHash is recomputable by anyone
// holding the revealed secret. Explicit reroll rule:
// pre-reveal only, new commitment, count public in
// transcript, post-reveal reroll refused. Secret is
// synthetic plaintext at reveal, label plaintext
// until P01+P02+P06.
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
export const DRAW_TTL_MIN = 300;
export const DRAW_TTL_MAX = 604800;
export const DRAW_CAP = 64;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function fairDrawService(database, resolve,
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
      new Date(now + DRAW_TTL_MAX * 1000)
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
  // Lock order: resolve -> 153 account -> 153 room.
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187153, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187153, hashtext($1))",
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
    `SELECT * FROM orbit_draw_sessions
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  const entryOf = (db, session, accountId) => one(db,
    `SELECT * FROM orbit_draw_entries
     WHERE session_id=$1 AND account_id=$2`,
    [session, accountId]);
  const live = (row) => row &&
    (row.state === "open" || row.state === "revealed");
  const terminate = async (db, row, state, now) => {
    await db.query(
      `DELETE FROM orbit_draw_entries WHERE session_id=$1`,
      [row.id]);
    const updated = await one(db,
      `UPDATE orbit_draw_sessions
       SET state=$2, label=NULL, winner=NULL,
           transcript_hash=NULL, terminal_at=$3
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
  const preSettle = async (access, room, session) => {
    await transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, room);
      const row = await byId(db, room, session);
      if (!row) return;
      const own = await entryOf(db, row.id, p.accountId);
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
        `SELECT * FROM orbit_draw_sessions
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, clientId]);
      if (prior) await settle(db, prior, now);
      const list = await memberList(db, room);
      if (!list || !list.includes(p.accountId)) return;
      const rows = (await db.query(
        `SELECT * FROM orbit_draw_sessions
         WHERE room_id=$1 AND state IN ('open','revealed')
         FOR UPDATE`, [room])).rows;
      for (const row of rows) await settle(db, row, now);
    });
  };
  const shape = (row, duplicate, extra = {}) => ({
    id: row.id, room: row.room_id, state: row.state,
    label: row.label, commitment: row.commitment,
    rerollCount: row.reroll_count,
    winner: row.state === "revealed" ? row.winner : null,
    transcriptHash: row.state === "revealed"
      ? row.transcript_hash : null,
    expiresAt: new Date(row.expires_at).toISOString(),
    ...extra,
    ...(duplicate === undefined ? {} : { duplicate }),
  });
  const commitmentOk = (v) => typeof v === "string" &&
    /^[a-f0-9]{64}$/.test(v);
  const sha256Hex = (text) => createHash("sha256")
    .update(text, "utf8").digest("hex");

  async function open(access, data) {
    const input = exact(data, ["room", "clientId", "label",
      "commitment", "ttlSeconds"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      textOk(input.label, 1, 80) &&
      commitmentOk(input.commitment) &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= DRAW_TTL_MIN &&
      input.ttlSeconds <= DRAW_TTL_MAX);
    const payloadHash = hashOf([input.room, input.label,
      input.commitment, input.ttlSeconds]);
    await preSettleOpen(access, input.room, input.clientId);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_draw_sessions
         WHERE host=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(await settle(db, prior, now), true);
      }
      const rows = (await db.query(
        `SELECT * FROM orbit_draw_sessions
         WHERE room_id=$1 AND state IN ('open','revealed')
         FOR UPDATE`, [input.room])).rows;
      for (const row of rows) await settle(db, row, now);
      const still = await one(db,
        `SELECT count(*)::int AS n FROM orbit_draw_sessions
         WHERE room_id=$1 AND state IN ('open','revealed')`,
        [input.room]);
      check(still.n === 0, "id_conflict");
      const row = await one(db,
        `INSERT INTO orbit_draw_sessions
           (id, room_id, host, client_id, payload_hash,
            label, commitment, state, created_at,
            expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'open',$8,$9)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.clientId, payloadHash, input.label,
          input.commitment, new Date(now),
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
      const own = await entryOf(db, row.id, p.accountId);
      if (own?.state === "active") {
        // B60-A BA60-1: duplicate swallowed a spent
        // clientId (BA59-1 parity).
        const spent = await one(db,
          `SELECT session_id FROM orbit_draw_entries
           WHERE account_id=$1 AND client_id=$2`,
          [p.accountId, input.clientId]);
        check(!spent || spent.session_id === row.id,
          "id_conflict");
        return { room: input.room, session: row.id,
          state: row.state, joined: true, duplicate: true };
      }
      const reused = await one(db,
        `SELECT session_id FROM orbit_draw_entries
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      check(!reused, "id_conflict");
      const agg = await one(db,
        `SELECT count(*)::int AS n FROM orbit_draw_entries
         WHERE session_id=$1 AND state='active'`, [row.id]);
      check(agg.n < DRAW_CAP, "rate_limited");
      if (own) {
        await db.query(
          `UPDATE orbit_draw_entries
           SET state='active', client_id=$3, joined_at=$4
           WHERE session_id=$1 AND account_id=$2`,
          [row.id, p.accountId, input.clientId,
            new Date(now)]);
      } else {
        await db.query(
          `INSERT INTO orbit_draw_entries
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

  // Explicit reroll rule: pre-reveal only, host only,
  // new commitment required, count is in the public
  // transcript. Post-reveal reroll is refused.
  async function reroll(access, data) {
    const input = exact(data,
      ["room", "session", "commitment"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      commitmentOk(input.commitment));
    await preSettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      // B60-A BA60-4: reroll/reveal need live room
      // membership (removed host, surprise parity).
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.host === p.accountId &&
        row.state === "open", "unavailable");
      check(input.commitment !== row.commitment &&
        row.reroll_count < 10, "invalid_request");
      const updated = await one(db,
        `UPDATE orbit_draw_sessions
         SET commitment=$2, reroll_count=reroll_count+1
         WHERE id=$1 RETURNING *`,
        [row.id, input.commitment]);
      return shape(updated, false);
    });
  }

  // Reveal: sha256(secret) must equal the commitment.
  // Winner = entrants[sha256(secret|sorted entrants)
  // mod n]; transcriptHash commits to commitment,
  // entrant list, reroll count and winner, so anyone
  // holding the revealed secret can recompute it.
  async function reveal(access, data) {
    const input = exact(data, ["room", "session", "secret"]);
    check(uuidOk(input.room) && uuidOk(input.session) &&
      textOk(input.secret, 8, 128));
    await preSettle(access, input.room, input.session);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.room, input.session), now);
      check(row && row.host === p.accountId, "unavailable");
      // B60-A BA60-4: wrong-secret replay after reveal
      // reported duplicate success unverified.
      check(sha256Hex(input.secret) === row.commitment,
        "invalid_request");
      if (row.state === "revealed")
        return shape(row, true);
      check(row.state === "open", "unavailable");
      const entrants = (await db.query(
        `SELECT account_id FROM orbit_draw_entries
         WHERE session_id=$1 AND state='active'
         ORDER BY account_id`, [row.id])).rows
        .map((r) => r.account_id);
      check(entrants.length >= 2, "unavailable");
      const digest = sha256Hex(
        `${input.secret}|${entrants.join(",")}`);
      const winner = entrants[
        Number(BigInt("0x" + digest) %
          BigInt(entrants.length))];
      const transcriptHash = sha256Hex(JSON.stringify(
        [row.commitment, entrants, row.reroll_count,
         winner]));
      const updated = await one(db,
        `UPDATE orbit_draw_sessions
         SET state='revealed', winner=$2,
             transcript_hash=$3
         WHERE id=$1 RETURNING *`,
        [row.id, winner, transcriptHash]);
      return shape(updated, false,
        { entrantCount: entrants.length });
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
      const own = await entryOf(db, row.id, p.accountId);
      check(row.host === p.accountId ||
        own?.state === "active" ||
        (own && !live(row)), "unavailable");
      const agg = await one(db,
        `SELECT count(*)::int AS n FROM orbit_draw_entries
         WHERE session_id=$1 AND state='active'`, [row.id]);
      return shape(row, undefined,
        { entrantCount: agg.n });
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
      const own = await entryOf(db, row.id, p.accountId);
      check(own, "unavailable");
      if (own.state !== "active" || row.state !== "open")
        return { room: input.room, session: row.id,
          state: row.state, left: false };
      await db.query(
        `UPDATE orbit_draw_entries SET state='left'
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

  return { open, join, reroll, reveal, state, leave,
    end };
}
