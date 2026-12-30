// B53-B F06 Ghost Messages: disappearing room messages
// behind the registered flag p3_ghost (default OFF in
// every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs; F07/F11 flag-reuse
// parity). Queue pri 17. 0/56 promoted.
//
// Ghost is NOT anonymous and must never be sold as such:
// the sender is named to every recipient in ghost_list
// and known to the server, exactly like a normal message.
// What it adds is a bounded lifetime (10 s..24 h): after
// expiry (or sender revoke) the envelope is nulled at
// rest by this module/cleanup and never served again.
// It cannot stop screenshots, photos of the screen, a
// recipient copying text, or client-side retention --
// clients must say so in BN+EN. Lab envelopes are
// server-readable base64 PLAINTEXT (base64 is not
// encryption) until P01 + P02 (MLS epoch-bound expiry,
// no plaintext fallback) + owner promotion. Bound to
// the room roster revision: a roster change hides prior
// ghosts from the new roster. Direct-room block either
// way refuses send/list uniformly.
import { randomUUID } from "node:crypto";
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
const envelopeOk = (v) => typeof v === "string" &&
  v.length > 0 && v.length <= 16384 &&
  /^[A-Za-z0-9_-]+$/.test(v) &&
  Buffer.from(v, "base64url").toString("base64url") === v;

export function ghostService(database, resolve,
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
      new Date(now + 86400_000).getUTCFullYear() <= 9999,
      "unavailable");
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
  // Lock order: resolve -> room FOR UPDATE -> 130 keyed
  // by room (namespace 246187130, new; 129 watch).
  const lock = (db, room) => db.query(
    "SELECT pg_advisory_xact_lock(246187130, hashtext($1))",
    [room]);

  async function context(db, principal, room) {
    const r = await one(db,
      `SELECT kind, revision FROM orbit_rooms
       WHERE id=$1 AND NOT closed FOR UPDATE`, [room]);
    check(r, "unavailable");
    const { rows } = await db.query(
      `SELECT account_id FROM orbit_members
       WHERE room_id=$1 AND active ORDER BY account_id`,
      [room]);
    const members = rows.map((m) => m.account_id);
    check(members.includes(principal.accountId), "unavailable");
    if (r.kind === "direct" && members.length === 2) {
      const peer = members.find(
        (id) => id !== principal.accountId);
      const blocked = await one(db,
        `SELECT 1 FROM orbit_blocks
         WHERE (actor=$1 AND target=$2)
            OR (actor=$2 AND target=$1)`,
        [principal.accountId, peer]);
      check(!blocked, "unavailable");
    }
    return { revision: r.revision };
  }

  async function send(access, data) {
    const input = exact(data, ["room", "rev", "clientId",
      "envelope", "ttlSeconds"]);
    check(uuidOk(input.room) && uuidOk(input.clientId) &&
      Number.isSafeInteger(input.rev) && input.rev > 0 &&
      envelopeOk(input.envelope) &&
      Number.isSafeInteger(input.ttlSeconds) &&
      input.ttlSeconds >= 10 && input.ttlSeconds <= 86400);
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const ctx = await context(db, principal, input.room);
      await lock(db, input.room);
      const prior = await one(db,
        `SELECT id, room_id, revision, envelope, ttl_seconds,
                expires_at, state FROM orbit_ghost_messages
         WHERE sender=$1 AND client_id=$2 FOR UPDATE`,
        [principal.accountId, input.clientId]);
      if (prior) {
        // Envelope may already be nulled (revoked/expired):
        // replay then reports the tombstone, never resends.
        check(prior.room_id === input.room &&
          prior.revision === input.rev &&
          prior.ttl_seconds === input.ttlSeconds &&
          (prior.envelope === null ||
            prior.envelope === input.envelope), "id_conflict");
        return { id: prior.id, room: prior.room_id,
          expiresAt: new Date(prior.expires_at).toISOString(),
          duplicate: true };
      }
      check(input.rev === ctx.revision, "roster_changed");
      const now = nowMs();
      const live = await one(db,
        `SELECT count(*)::int AS n FROM orbit_ghost_messages
         WHERE room_id=$1 AND state='live' AND expires_at>$2`,
        [input.room, new Date(now)]);
      check(live.n < 100, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_ghost_messages
           (id, room_id, revision, sender, client_id,
            envelope, ttl_seconds, state, created_at,
            expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'live',$8,$9)
         RETURNING id, expires_at`,
        [randomUUID(), input.room, input.rev,
          principal.accountId, input.clientId, input.envelope,
          input.ttlSeconds, new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      return { id: row.id, room: input.room,
        expiresAt: new Date(row.expires_at).toISOString(),
        duplicate: false };
    });
  }

  async function list(access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const ctx = await context(db, principal, input.room);
      const now = nowMs();
      const { rows } = await db.query(
        `SELECT id, sender, envelope, created_at, expires_at
         FROM orbit_ghost_messages
         WHERE room_id=$1 AND revision=$2 AND state='live'
           AND envelope IS NOT NULL AND expires_at>$3
         ORDER BY created_at, id LIMIT 100`,
        [input.room, ctx.revision, new Date(now)]);
      return { room: input.room, messages: rows.map((r) => ({
        id: r.id, sender: r.sender, envelope: r.envelope,
        createdAt: new Date(r.created_at).toISOString(),
        expiresAt: new Date(r.expires_at).toISOString(),
      })) };
    });
  }

  async function revoke(access, data) {
    const input = exact(data, ["id"]);
    check(uuidOk(input.id));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const row = await one(db,
        `SELECT sender, state FROM orbit_ghost_messages
         WHERE id=$1 FOR UPDATE`, [input.id]);
      check(row && row.sender === principal.accountId,
        "unavailable");
      if (row.state !== "live")
        return { id: input.id, revoked: false };
      await db.query(
        `UPDATE orbit_ghost_messages
         SET state='revoked', envelope=NULL, terminal_at=$2
         WHERE id=$1`,
        [input.id, new Date(nowMs())]);
      return { id: input.id, revoked: true };
    });
  }

  return { send, list, revoke };
}
