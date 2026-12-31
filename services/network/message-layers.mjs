// B63-B F13 Message Layers (CP07-08) coordination backend
// behind new flag f13_message_layers (default OFF in every
// mode incl. lab, staging synthetic-ack opt-in only,
// production/unknown forced off in flags.mjs + startup-
// refused in config.mjs). 0/56 promoted.
//
// COORDINATION ONLY, honestly labelled: this records an
// intended audience (a subset of a room's active members,
// creator included) and each audience member's consent, so
// clients can present a mutually-agreed layer definition
// and a future per-layer MLS subgroup has a roster to bind
// to. It stores NO layer content/envelope, gates NO
// content op, and enforces NO visibility: per-member
// cryptographic visibility (the F13 requirement) remains
// blocked on CP02 (audited MLS, per-layer key separation,
// no plaintext fallback) + P01 + owner promotion. Clients
// must never send layer content on the strength of this
// state or sell it as hidden from non-audience members
// (BN+EN); audience metadata is server-readable.
//
// Rules: a layer is pending until EVERY intended-audience
// member has consented at the current roster revision,
// then active; any audience revoke deactivates it at once;
// only the creator closes (deletes) it. Non-audience room
// members and outsiders get uniform unavailable and never
// see the layer in list (metadata minimisation, not a
// content guarantee). A roster change resets all layers in
// the room (a new member never inherits an audience).
// Direct-room block either way refuses uniformly. At most
// 8 layers per room.
import { randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
const plain = (v) => {
  if (!v || typeof v !== "object" || Array.isArray(v))
    return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const uuidOk = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const MAX_LAYERS = 8;

export function messageLayerService(database, resolve,
    clock = Date.now) {
  // Pin transaction exactly once (double-lock parity):
  // swapping database.transaction after wiring is inert,
  // shapeless wiring refuses unavailable.
  let transact = null;
  try {
    // B64-A BA64-1: transaction was read twice (typeof,
    // then bind), so a flipping getter validated one
    // function and pinned a substitute (BA63-1 pattern
    // copied into the B63-B modules). Snapshot once.
    const tx = plain(database) ? database.transaction : null;
    if (typeof tx === "function")
      transact = Function.prototype.bind.call(tx, database);
  } catch { transact = null; }
  const nowMs = () => {
    let now;
    try { now = clock(); } catch { now = NaN; }
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15 &&
      new Date(now).getUTCFullYear() >= 1000 &&
      new Date(now).getUTCFullYear() <= 9999, "unavailable");
    return now;
  };
  const exact = (data, keys) => {
    // B64-A BA64-1: a throwing input getter escaped raw;
    // snapshot-once pins invalid_request (BA63-1 parity).
    try {
      check(plain(data) &&
        Object.getOwnPropertySymbols(data).length === 0 &&
        Object.keys(data).length === keys.length &&
        keys.every((k) => Object.hasOwn(data, k)));
      return Object.fromEntries(keys.map((k) => [k, data[k]]));
    } catch (e) {
      if (e instanceof NetworkFailure) throw e;
      check(false);
    }
  };
  async function run(access, work) {
    check(transact, "unavailable");
    check(typeof resolve === "function", "unavailable");
    return transact(async (db) => {
      const raw = await resolve(db, access);
      // B64-A BA64-1: accountId was read twice (validated,
      // then acted on), so a flipping principal getter
      // acted as the second-read account. Snapshot once.
      let accountId = null, deviceId = null;
      try {
        if (plain(raw)) {
          accountId = raw.accountId; deviceId = raw.deviceId;
        }
      } catch { accountId = null; deviceId = null; }
      check(uuidOk(accountId) && uuidOk(deviceId), "sign_in");
      return work(db, accountId);
    });
  }
  // Lock order: resolve -> room FOR UPDATE -> 158 keyed
  // by room (namespace 246187158, new; 157 double-lock).
  async function context(db, accountId, room) {
    const r = await one(db,
      `SELECT kind, revision FROM orbit_rooms
       WHERE id=$1 AND NOT closed FOR UPDATE`, [room]);
    check(r, "unavailable");
    await db.query(
      "SELECT pg_advisory_xact_lock(246187158, hashtext($1))",
      [room]);
    const { rows } = await db.query(
      `SELECT account_id FROM orbit_members
       WHERE room_id=$1 AND active ORDER BY account_id`,
      [room]);
    const members = rows.map((m) => m.account_id);
    check(members.includes(accountId), "unavailable");
    // B64-A BA64-2: the block check was keyed on exactly
    // two members, so a direct room with a third active
    // member skipped it (BA63-2 pattern). A direct room
    // is exactly two members or unavailable.
    if (r.kind === "direct") check(members.length === 2,
      "unavailable");
    if (r.kind === "direct") {
      const peer = members.find((id) => id !== accountId);
      const blocked = await one(db,
        `SELECT 1 FROM orbit_blocks
         WHERE (actor=$1 AND target=$2)
            OR (actor=$2 AND target=$1)`,
        [accountId, peer]);
      check(!blocked, "unavailable");
    }
    // Roster change resets every layer wholesale.
    await db.query(
      `DELETE FROM orbit_message_layers
       WHERE room_id=$1 AND revision <> $2`,
      [room, r.revision]);
    return { revision: r.revision, members };
  }
  async function load(db, accountId, room, layer) {
    const row = await one(db,
      `SELECT id, creator, revision FROM orbit_message_layers
       WHERE id=$1 AND room_id=$2 FOR UPDATE`, [layer, room]);
    check(row, "unavailable");
    const { rows } = await db.query(
      `SELECT account_id, consented_at
       FROM orbit_message_layer_audience
       WHERE layer_id=$1 ORDER BY account_id`, [layer]);
    // Non-audience callers learn nothing, uniformly.
    check(rows.some((a) => a.account_id === accountId),
      "unavailable");
    return { row, audience: rows };
  }
  const view = (accountId, room, revision, row, audience) => {
    const consentCount = audience.filter(
      (a) => a.consented_at).length;
    return {
      layer: row.id,
      room,
      state: consentCount === audience.length &&
        audience.length >= 2 ? "active" : "pending",
      audience: audience.map((a) => a.account_id),
      audienceCount: audience.length,
      consentCount,
      ownConsent: audience.some((a) =>
        a.account_id === accountId && a.consented_at),
      creator: row.creator === accountId,
      revision,
    };
  };
  const touch = (db, layer, now) => db.query(
    `UPDATE orbit_message_layers SET updated_at=$2
     WHERE id=$1`, [layer, new Date(now)]);

  async function create(access, data) {
    const input = exact(data, ["room", "rev", "audience"]);
    // B64-A BA64-1: audience elements were re-read at
    // validation and again at insert, so a flipping
    // element getter inserted a non-member outsider who
    // was never validated. Snapshot the array once.
    // B65-A BA65-1: the spread snapshot invoked a custom
    // Symbol.iterator unbounded (length was checked only
    // after the spread), so a length-2 audience could
    // hang/OOM create before validation. Bounded index
    // snapshot only, iterator never invoked, extra own
    // keys/holes are shape extras (B64-C parity).
    try {
      if (Array.isArray(input.audience)) {
        const audience = input.audience;
        const length = audience.length;
        check(Number.isInteger(length) &&
          length >= 2 && length <= 64);
        const keys = Reflect.ownKeys(audience);
        check(keys.length === length + 1 &&
          keys.every((k) => k === "length" ||
            (typeof k === "string" &&
              /^(0|[1-9]\d*)$/.test(k) &&
              Number(k) < length)));
        const snapshot = new Array(length);
        for (let i = 0; i < length; i++)
          snapshot[i] = audience[i];
        input.audience = snapshot;
      }
    } catch (e) {
      if (e instanceof NetworkFailure) throw e;
      check(false);
    }
    check(uuidOk(input.room) &&
      Number.isSafeInteger(input.rev) && input.rev > 0 &&
      Array.isArray(input.audience) &&
      input.audience.length >= 2 &&
      input.audience.length <= 64 &&
      input.audience.every(uuidOk) &&
      new Set(input.audience).size === input.audience.length);
    return run(access, async (db, accountId) => {
      check(input.audience.includes(accountId));
      const ctx = await context(db, accountId, input.room);
      check(input.rev === ctx.revision, "roster_changed");
      check(input.audience.every(
        (id) => ctx.members.includes(id)), "unavailable");
      const existing = await one(db,
        `SELECT count(*)::int AS n FROM orbit_message_layers
         WHERE room_id=$1`, [input.room]);
      check(existing.n < MAX_LAYERS, "unavailable");
      const now = nowMs();
      const layer = randomUUID();
      await db.query(
        `INSERT INTO orbit_message_layers
           (id, room_id, creator, revision, created_at,
            updated_at)
         VALUES($1,$2,$3,$4,$5,$5)`,
        [layer, input.room, accountId, ctx.revision,
          new Date(now)]);
      for (const id of input.audience)
        await db.query(
          `INSERT INTO orbit_message_layer_audience
             (layer_id, account_id, consented_at)
           VALUES($1,$2,$3)`,
          [layer, id, id === accountId ? new Date(now) : null]);
      const loaded = await load(db, accountId, input.room, layer);
      return view(accountId, input.room, ctx.revision,
        loaded.row, loaded.audience);
    });
  }

  async function list(access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return run(access, async (db, accountId) => {
      const ctx = await context(db, accountId, input.room);
      const { rows } = await db.query(
        `SELECT l.id FROM orbit_message_layers l
         JOIN orbit_message_layer_audience a
           ON a.layer_id=l.id AND a.account_id=$2
         WHERE l.room_id=$1 ORDER BY l.created_at, l.id`,
        [input.room, accountId]);
      const layers = [];
      for (const { id } of rows) {
        const loaded = await load(db, accountId, input.room, id);
        layers.push(view(accountId, input.room, ctx.revision,
          loaded.row, loaded.audience));
      }
      return { room: input.room, revision: ctx.revision, layers };
    });
  }

  async function state(access, data) {
    const input = exact(data, ["room", "layer"]);
    check(uuidOk(input.room) && uuidOk(input.layer));
    return run(access, async (db, accountId) => {
      const ctx = await context(db, accountId, input.room);
      const loaded = await load(db, accountId, input.room,
        input.layer);
      return view(accountId, input.room, ctx.revision,
        loaded.row, loaded.audience);
    });
  }

  async function consent(access, data) {
    const input = exact(data, ["room", "layer", "rev"]);
    check(uuidOk(input.room) && uuidOk(input.layer) &&
      Number.isSafeInteger(input.rev) && input.rev > 0);
    return run(access, async (db, accountId) => {
      const ctx = await context(db, accountId, input.room);
      check(input.rev === ctx.revision, "roster_changed");
      const loaded = await load(db, accountId, input.room,
        input.layer);
      const now = nowMs();
      const changed = await db.query(
        `UPDATE orbit_message_layer_audience
         SET consented_at=$3
         WHERE layer_id=$1 AND account_id=$2
           AND consented_at IS NULL`,
        [input.layer, accountId, new Date(now)]);
      // B64-A BA64-4: idempotent re-consent touched
      // updated_at, defeating the 90 d stale-pending reap.
      if (changed.rowCount) await touch(db, input.layer, now);
      const after = await load(db, accountId, input.room,
        input.layer);
      return view(accountId, input.room, ctx.revision,
        after.row, after.audience);
    });
  }

  async function revoke(access, data) {
    const input = exact(data, ["room", "layer"]);
    check(uuidOk(input.room) && uuidOk(input.layer));
    return run(access, async (db, accountId) => {
      const ctx = await context(db, accountId, input.room);
      await load(db, accountId, input.room, input.layer);
      const now = nowMs();
      const changed = await db.query(
        `UPDATE orbit_message_layer_audience
         SET consented_at=NULL
         WHERE layer_id=$1 AND account_id=$2
           AND consented_at IS NOT NULL`,
        [input.layer, accountId]);
      // B64-A BA64-4: revoking a consent never given
      // touched updated_at, so a pending layer could be
      // kept un-reaped forever by no-op pokes.
      if (changed.rowCount) await touch(db, input.layer, now);
      const after = await load(db, accountId, input.room,
        input.layer);
      return view(accountId, input.room, ctx.revision,
        after.row, after.audience);
    });
  }

  async function close(access, data) {
    const input = exact(data, ["room", "layer"]);
    check(uuidOk(input.room) && uuidOk(input.layer));
    return run(access, async (db, accountId) => {
      const ctx = await context(db, accountId, input.room);
      const loaded = await load(db, accountId, input.room,
        input.layer);
      check(loaded.row.creator === accountId, "unavailable");
      await db.query(
        "DELETE FROM orbit_message_layers WHERE id=$1",
        [input.layer]);
      return { layer: input.layer, room: input.room,
        state: "closed", revision: ctx.revision };
    });
  }

  return { create, list, state, consent, revoke, close };
}
