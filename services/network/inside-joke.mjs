// B55-B F33 Inside Joke Dictionary: consent-to-add group
// dictionary, behind flag f33_inside_joke (default OFF
// every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). Queue pri 38. 0/56
// promoted.
//
// An entry about a named subject activates only with
// that subject's own consent; a general entry needs a
// second member's consent -- the proposer can never
// consent-activate their own entry. Withdrawal by the
// proposer, the subject or the consenter removes the
// entry EVERYWHERE: term/meaning nulled at rest,
// consents deleted, never listed again, term freed.
// Withdrawal needs no current room membership (a removed
// subject can still withdraw); every other op re-checks
// active group membership and foreign/non-member/
// cross-room collapse to uniform unavailable. Term and
// meaning are server-readable PLAINTEXT until P01 + P02.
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
export const JOKE_CAP = 200;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function insideJokeService(database, resolve,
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
      new Date(now).getUTCFullYear() <= 9999, "unavailable");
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
  // Lock order: resolve -> 138 account -> 138 room
  // (namespace 246187138, new; 137 who said it).
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187138, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187138, hashtext($1))",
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
    `SELECT * FROM orbit_joke_entries
     WHERE id=$1 AND room_id=$2 FOR UPDATE`, [id, room]);
  const shape = (row, duplicate) => ({
    id: row.id, room: row.room_id, term: row.term,
    meaning: row.meaning, subject: row.subject,
    proposer: row.proposer, state: row.state,
    createdAt: new Date(row.created_at).toISOString(),
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function propose(access, data) {
    const input = exact(data,
      ["room", "clientId", "term", "meaning", "subject"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      textOk(input.term, 1, 60) &&
      textOk(input.meaning, 1, 280) &&
      (input.subject === null || uuidOk(input.subject)));
    const payloadHash = hashOf([input.room, input.term,
      input.meaning, input.subject]);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      const list = await members(db, p, input.room);
      check(input.subject !== p.accountId);
      check(input.subject === null ||
        list.includes(input.subject), "unavailable");
      const prior = await one(db,
        `SELECT * FROM orbit_joke_entries
         WHERE proposer=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(prior, true);
      }
      const clash = await one(db,
        `SELECT id FROM orbit_joke_entries
         WHERE room_id=$1 AND lower(term)=lower($2)
           AND state IN ('pending','active')`,
        [input.room, input.term]);
      check(!clash, "id_conflict");
      const n = await one(db,
        `SELECT count(*)::int AS n FROM orbit_joke_entries
         WHERE room_id=$1 AND state IN ('pending','active')`,
        [input.room]);
      check(n.n < JOKE_CAP, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_joke_entries
           (id, room_id, proposer, subject, client_id,
            term, meaning, payload_hash, state, created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9)
         RETURNING *`,
        [randomUUID(), input.room, p.accountId,
          input.subject, input.clientId, input.term,
          input.meaning, payloadHash, new Date(nowMs())]);
      return shape(row, false);
    });
  }

  async function consent(access, data) {
    const input = exact(data,
      ["room", "entry", "clientId"]);
    check(uuidOk(input.room) && uuidOk(input.entry) &&
      uuidOk(input.clientId));
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const row = await byId(db, input.room, input.entry);
      check(row && row.state !== "withdrawn", "unavailable");
      // Consent authority: the subject alone for a subject
      // entry; any member except the proposer otherwise.
      const allowed = row.subject
        ? row.subject === p.accountId
        : row.proposer !== p.accountId;
      check(allowed, "unavailable");
      const reused = await one(db,
        `SELECT entry_id FROM orbit_joke_consents
         WHERE account_id=$1 AND client_id=$2`,
        [p.accountId, input.clientId]);
      check(!reused || reused.entry_id === row.id,
        "id_conflict");
      const own = await one(db,
        `SELECT 1 FROM orbit_joke_consents
         WHERE entry_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      if (own || row.state === "active")
        return { room: input.room, entry: row.id,
          state: "active", duplicate: true };
      await db.query(
        `INSERT INTO orbit_joke_consents
           (entry_id, account_id, client_id, created_at)
         VALUES($1,$2,$3,$4)`,
        [row.id, p.accountId, input.clientId,
          new Date(nowMs())]);
      await db.query(
        `UPDATE orbit_joke_entries SET state='active'
         WHERE id=$1 AND state='pending'`, [row.id]);
      return { room: input.room, entry: row.id,
        state: "active", duplicate: false };
    });
  }

  async function list(access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const rows = (await db.query(
        `SELECT * FROM orbit_joke_entries
         WHERE room_id=$1 AND state IN ('pending','active')
         ORDER BY created_at, id LIMIT $2`,
        [input.room, JOKE_CAP])).rows;
      return { room: input.room,
        entries: rows.map((r) => shape(r)) };
    });
  }

  async function withdraw(access, data) {
    const input = exact(data, ["room", "entry"]);
    check(uuidOk(input.room) && uuidOk(input.entry));
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      // No membership check: withdrawal removes everywhere
      // even for a subject since removed from the room.
      const row = await byId(db, input.room, input.entry);
      check(row, "unavailable");
      const consenter = await one(db,
        `SELECT 1 FROM orbit_joke_consents
         WHERE entry_id=$1 AND account_id=$2`,
        [row.id, p.accountId]);
      const allowed = row.proposer === p.accountId ||
        row.subject === p.accountId || !!consenter ||
        row.withdrawn_by === p.accountId;
      check(allowed, "unavailable");
      if (row.state === "withdrawn")
        return { room: input.room, entry: row.id,
          state: "withdrawn", withdrawn: false };
      await db.query(
        "DELETE FROM orbit_joke_consents WHERE entry_id=$1",
        [row.id]);
      await db.query(
        `UPDATE orbit_joke_entries
         SET state='withdrawn', term=NULL, meaning=NULL,
             withdrawn_by=$2, terminal_at=$3
         WHERE id=$1 AND state IN ('pending','active')`,
        [row.id, p.accountId, new Date(nowMs())]);
      return { room: input.room, entry: row.id,
        state: "withdrawn", withdrawn: true };
    });
  }

  return { propose, consent, list, withdraw };
}
