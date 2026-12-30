// B46-B F10 Friendship Universe: consent backend first (Muse 2
// owns the render; contract b5-c-contracts F10), behind flag
// f10_universe (default OFF in every mode incl. lab, staging
// synthetic-ack opt-in only, production/unknown forced off in
// flags.mjs + startup-refused in config.mjs). 0/56 promoted.
//
// Each source is separately opt-in by its owner, default none,
// revoke instant/retroactive at next fetch: node (friend node
// presence), availability (durable orbit_availability status
// only -- process-local availability is never scraped, so the
// field appears only when f09_durable_availability persisted
// it), meetup (soonest upcoming meetup the viewer is already
// RSVP-eligible for, creator-consented; id + startsAt only, no
// title/location). Mood is excluded: F20 shipped own-only with
// no sharing opt-in, so no mood source exists here. Room nodes
// are the viewer's own active group memberships (reveals no
// new membership); friend nodes require friendship + node
// consent covering the viewer. No message content, last-seen,
// activity counts, node size/brightness by interaction, or
// suggested-friend discovery. No display-name store exists, so
// label is null and clients resolve names locally. Consent and
// appearance rows are server-readable plaintext metadata until
// P01 + P03 + P06 promotion. Appearance overrides are viewer-
// local prefs, never visible to the person/room overridden.
import { NetworkFailure } from "./delivery.mjs";
import { inQuietHours } from "./availability.mjs";

const uuid = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
const snap = (read) => {
  try { return read(); }
  catch (e) { if (e?.code) throw e; check(false); }
};
const exactKeys = (data, keys) => {
  check(data && typeof data === "object" && !Array.isArray(data));
  check(Object.keys(data).every((k) => keys.includes(k)));
};
export const UNIVERSE_SOURCES = Object.freeze(
  ["node", "availability", "meetup"]);
export const UNIVERSE_APPEARANCES = Object.freeze(
  ["default", "mint", "lilac", "gold", "sky", "rose"]);
export const UNIVERSE_NODE_CAP = 500;
const ROOMS_CAP = 100;

export function universeService(database, resolve, clock = Date.now) {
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
    // B65-A BA65-2: shapeless/throwing clock wiring
    // crashed raw; broken clock is NaN -> unavailable
    // (parity with the other B64-B services).
    let now;
    try { now = clock(); } catch { now = NaN; }
    check(Number.isFinite(now), "unavailable");
    return now;
  };
  const consentOf = async (db, owner, source) => {
    const row = await one(db,
      `SELECT scope, version, client_id, updated_at
       FROM orbit_universe_consents
       WHERE owner=$1 AND source=$2`, [owner, source]);
    if (!row) return { source, scope: "none", rooms: [],
      version: 0, updatedAt: null };
    const { rows } = await db.query(
      `SELECT room_id FROM orbit_universe_consent_rooms
       WHERE owner=$1 AND source=$2 ORDER BY room_id`,
      [owner, source]);
    return { source, scope: row.scope,
      rooms: rows.map((r) => r.room_id), version: row.version,
      clientId: row.client_id, updatedAt: row.updated_at };
  };
  const pub = ({ clientId, ...rest }) => rest;

  // {source, scope, rooms?, clientId} -> {consent, duplicate}.
  // rooms required (1..100, owner active member of each) iff
  // scope "rooms", forbidden otherwise. Same clientId replay:
  // same shape duplicate, different shape id_conflict.
  async function consentSet(access, data) {
    const input = snap(() => {
      exactKeys(data, ["source", "scope", "rooms", "clientId"]);
      return { source: data.source, scope: data.scope,
        rooms: data.rooms === undefined ? null : data.rooms,
        clientId: data.clientId };
    });
    check(UNIVERSE_SOURCES.includes(input.source) &&
      ["none", "friends", "rooms"].includes(input.scope) &&
      uuid(input.clientId));
    let rooms = [];
    if (input.scope === "rooms") {
      check(Array.isArray(input.rooms) &&
        input.rooms.length >= 1 && input.rooms.length <= ROOMS_CAP &&
        input.rooms.every(uuid));
      rooms = [...new Set(input.rooms)].sort();
      check(rooms.length === input.rooms.length);
    } else check(input.rooms === null);
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const me = principal.accountId;
      // Serialize this account's consent writes (117 new;
      // resolve -> 117, no other path takes 117).
      await db.query(
        "SELECT pg_advisory_xact_lock(246187117, hashtext($1))",
        [me]);
      const existing = await consentOf(db, me, input.source);
      if (existing.clientId === input.clientId) {
        check(existing.scope === input.scope &&
          JSON.stringify(existing.rooms) ===
            JSON.stringify(rooms), "id_conflict");
        return { consent: pub(existing), duplicate: true };
      }
      if (rooms.length) {
        const { n } = await one(db,
          `SELECT count(*)::int AS n FROM orbit_members m
           JOIN orbit_rooms r ON r.id=m.room_id AND NOT r.closed
           WHERE m.account_id=$1 AND m.active
             AND m.room_id = ANY($2::uuid[])`, [me, rooms]);
        check(n === rooms.length, "unavailable");
      }
      if (existing.scope === input.scope &&
          JSON.stringify(existing.rooms) === JSON.stringify(rooms)) {
        // BA47-5: a no-op set still spends its clientId, else the
        // same id could be reused for a different shape instead
        // of id_conflict. Version/updatedAt stay put (no-op);
        // an explicit first "none" inserts its row at version 1.
        if (existing.version === 0) {
          const row = await one(db,
            `INSERT INTO orbit_universe_consents
               (owner, source, scope, version, client_id)
             VALUES ($1,$2,$3,1,$4)
             RETURNING version, updated_at`,
            [me, input.source, input.scope, input.clientId]);
          return { consent: { source: input.source,
            scope: input.scope, rooms, version: row.version,
            updatedAt: row.updated_at }, duplicate: false };
        }
        await db.query(
          `UPDATE orbit_universe_consents SET client_id=$3
           WHERE owner=$1 AND source=$2`,
          [me, input.source, input.clientId]);
        return { consent: pub(existing), duplicate: false };
      }
      const row = await one(db,
        `INSERT INTO orbit_universe_consents
           (owner, source, scope, version, client_id)
         VALUES ($1,$2,$3,1,$4)
         ON CONFLICT (owner, source) DO UPDATE SET
           scope=EXCLUDED.scope,
           version=orbit_universe_consents.version+1,
           client_id=EXCLUDED.client_id,
           updated_at=clock_timestamp()
         RETURNING version, updated_at`,
        [me, input.source, input.scope, input.clientId]);
      await db.query(
        `DELETE FROM orbit_universe_consent_rooms
         WHERE owner=$1 AND source=$2`, [me, input.source]);
      for (const room of rooms)
        await db.query(
          `INSERT INTO orbit_universe_consent_rooms
             (owner, source, room_id) VALUES ($1,$2,$3)`,
          [me, input.source, room]);
      return { consent: { source: input.source, scope: input.scope,
        rooms, version: row.version, updatedAt: row.updated_at },
        duplicate: false };
    });
  }

  // Owner-only: who opted out is never disclosed to anyone else.
  async function consentList(access) {
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const consents = [];
      for (const source of UNIVERSE_SOURCES)
        consents.push(pub(await consentOf(db,
          principal.accountId, source)));
      return { consents };
    });
  }

  // {} -> {asOf, nodes, truncated}. Server-filtered by consent
  // + friendship/membership + block at fetch time; never a
  // client-filtered superset. Deterministic id order, no
  // ranking. Bounded 500 nodes.
  async function view(access) {
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const me = principal.accountId;
      const now = nowMs();
      const blocked = new Set((await db.query(
        `SELECT CASE WHEN actor=$1 THEN target ELSE actor END AS id
         FROM orbit_blocks WHERE actor=$1 OR target=$1`,
        [me])).rows.map((r) => r.id));
      const appearance = new Map((await db.query(
        `SELECT kind, target, appearance
         FROM orbit_universe_appearance WHERE viewer=$1`,
        [me])).rows.map((r) => [r.kind + ":" + r.target,
          r.appearance]));
      // Covers(viewer): friends scope needs friendship (checked
      // by the friend join below); rooms scope needs a listed
      // room both are active members of.
      const covers = (scope, rooms, sharedRooms) =>
        scope === "friends" ||
        (scope === "rooms" &&
          rooms.some((r) => sharedRooms.has(r)));
      const myRooms = (await db.query(
        `SELECT r.id, r.revision FROM orbit_rooms r
         JOIN orbit_members m ON m.room_id=r.id AND m.active
         WHERE m.account_id=$1 AND r.kind='group' AND NOT r.closed
         ORDER BY r.id`, [me])).rows;
      const myRoomIds = new Set(myRooms.map((r) => r.id));
      const nodes = [];
      // Room nodes (own memberships) + creator-consented meetup.
      for (const room of myRooms) {
        const node = { kind: "room", id: room.id, label: null };
        // Friends scope needs creator friendship, rooms scope
        // needs the creator still an active member of the
        // listed room (BA47-1: departed creator stops covering,
        // friend-node parity), and a blocked
        // creator never shows -- filtered in SQL so an
        // ineligible sooner meetup cannot shadow a later one.
        const meetup = await one(db,
          `SELECT m.id, m.starts_at
           FROM orbit_meetups m
           JOIN orbit_universe_consents c
             ON c.owner=m.created_by AND c.source='meetup'
           WHERE m.room_id=$1 AND m.revision=$2
             AND m.cancelled_at IS NULL AND m.starts_at>$3
             AND NOT EXISTS (SELECT 1 FROM orbit_blocks bl
               WHERE (bl.actor=$4 AND bl.target=m.created_by)
                  OR (bl.actor=m.created_by AND bl.target=$4))
             AND ((c.scope='friends' AND EXISTS
               (SELECT 1 FROM orbit_friends fr
                WHERE (fr.a=$4 AND fr.b=m.created_by)
                   OR (fr.a=m.created_by AND fr.b=$4)))
               OR (c.scope='rooms' AND EXISTS
               (SELECT 1 FROM orbit_universe_consent_rooms cr
                WHERE cr.owner=m.created_by AND cr.source='meetup'
                  AND cr.room_id=$1)
                 AND EXISTS
               (SELECT 1 FROM orbit_members cm
                WHERE cm.room_id=$1
                  AND cm.account_id=m.created_by AND cm.active)))
           ORDER BY m.starts_at, m.id LIMIT 1`,
          [room.id, room.revision, new Date(now), me]);
        if (meetup) node.meetup = { id: meetup.id,
          startsAt: meetup.starts_at };
        const look = appearance.get("room:" + room.id);
        if (look && look !== "default") node.appearance = look;
        nodes.push(node);
      }
      // Friend nodes: friendship + node consent covering viewer.
      // Batched (3 queries total, not per-friend) at 500 cap.
      const friends = (await db.query(
        `SELECT CASE WHEN a=$1 THEN b ELSE a END AS id
         FROM orbit_friends WHERE a=$1 OR b=$1 ORDER BY id`,
        [me])).rows.map((r) => r.id)
        .filter((id) => !blocked.has(id));
      const consents = new Map();
      if (friends.length) {
        for (const row of (await db.query(
          `SELECT owner, source, scope FROM orbit_universe_consents
           WHERE owner = ANY($1::uuid[])`, [friends])).rows)
          consents.set(row.owner + ":" + row.source,
            { scope: row.scope, rooms: [] });
        for (const row of (await db.query(
          `SELECT owner, source, room_id
           FROM orbit_universe_consent_rooms
           WHERE owner = ANY($1::uuid[])`, [friends])).rows)
          consents.get(row.owner + ":" + row.source)
            ?.rooms.push(row.room_id);
      }
      const sharedBy = new Map();
      if (friends.length && myRoomIds.size)
        for (const row of (await db.query(
          `SELECT account_id, room_id FROM orbit_members
           WHERE account_id = ANY($1::uuid[]) AND active
             AND room_id = ANY($2::uuid[])`,
          [friends, [...myRoomIds]])).rows) {
          if (!sharedBy.has(row.account_id))
            sharedBy.set(row.account_id, new Set());
          sharedBy.get(row.account_id).add(row.room_id);
        }
      const availBy = new Map();
      if (friends.length)
        for (const row of (await db.query(
          `SELECT account_id, status, expires_at, quiet_start,
             quiet_end FROM orbit_availability
           WHERE account_id = ANY($1::uuid[])`, [friends])).rows)
          availBy.set(row.account_id, row);
      const consentFor = (id, source) =>
        consents.get(id + ":" + source) ??
        { scope: "none", rooms: [] };
      for (const id of friends) {
        const shared = sharedBy.get(id) ?? new Set();
        const nodeConsent = consentFor(id, "node");
        if (!covers(nodeConsent.scope, nodeConsent.rooms, shared))
          continue;
        const node = { kind: "friend", id, label: null };
        const availConsent = consentFor(id, "availability");
        if (covers(availConsent.scope, availConsent.rooms, shared)) {
          const row = availBy.get(id);
          if (row?.status && +row.expires_at > now)
            node.availability = inQuietHours(now,
              row.quiet_start, row.quiet_end)
              ? "quiet" : row.status;
        }
        const look = appearance.get("friend:" + id);
        if (look && look !== "default") node.appearance = look;
        nodes.push(node);
      }
      return { asOf: new Date(now),
        nodes: nodes.slice(0, UNIVERSE_NODE_CAP),
        truncated: nodes.length > UNIVERSE_NODE_CAP };
    });
  }

  // {kind, target, appearance, expectedVersion?} -> override.
  // Target must be a friend (friend; BA47-2: blocked either way
  // collapses to unavailable, no friendship oracle) or own
  // active group room (room), else unavailable. No-op replay
  // never conflicts.
  async function appearanceSet(access, data) {
    const input = snap(() => {
      exactKeys(data, ["kind", "target", "appearance",
        "expectedVersion"]);
      return { kind: data.kind, target: data.target,
        appearance: data.appearance,
        expectedVersion: data.expectedVersion };
    });
    check(["friend", "room"].includes(input.kind) &&
      uuid(input.target) &&
      UNIVERSE_APPEARANCES.includes(input.appearance) &&
      (input.expectedVersion === undefined ||
        (Number.isInteger(input.expectedVersion) &&
          input.expectedVersion >= 0)));
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const me = principal.accountId;
      await db.query(
        "SELECT pg_advisory_xact_lock(246187117, hashtext($1))",
        [me]);
      const ok = input.kind === "friend"
        ? await one(db, `SELECT 1 FROM orbit_friends
            WHERE ((a=$1 AND b=$2) OR (a=$2 AND b=$1))
            AND NOT EXISTS (SELECT 1 FROM orbit_blocks bl
              WHERE (bl.actor=$1 AND bl.target=$2)
                 OR (bl.actor=$2 AND bl.target=$1))`,
            [me, input.target])
        : await one(db, `SELECT 1 FROM orbit_members m
            JOIN orbit_rooms r ON r.id=m.room_id AND NOT r.closed
            WHERE m.room_id=$2 AND m.account_id=$1 AND m.active
              AND r.kind='group'`, [me, input.target]);
      check(ok, "unavailable");
      const existing = await one(db,
        `SELECT appearance, version FROM orbit_universe_appearance
         WHERE viewer=$1 AND kind=$2 AND target=$3 FOR UPDATE`,
        [me, input.kind, input.target]);
      const current = existing?.appearance ?? "default";
      const version = existing?.version ?? 0;
      if (input.appearance === current)
        return { kind: input.kind, target: input.target,
          appearance: current, version };
      check(input.expectedVersion === undefined ||
        input.expectedVersion === version, "id_conflict");
      const row = existing
        ? await one(db, `UPDATE orbit_universe_appearance
            SET appearance=$4, version=version+1,
              updated_at=clock_timestamp()
            WHERE viewer=$1 AND kind=$2 AND target=$3
            RETURNING version`,
            [me, input.kind, input.target, input.appearance])
        : await one(db, `INSERT INTO orbit_universe_appearance
            (viewer, kind, target, appearance) VALUES ($1,$2,$3,$4)
            RETURNING version`,
            [me, input.kind, input.target, input.appearance]);
      return { kind: input.kind, target: input.target,
        appearance: input.appearance, version: row.version };
    });
  }

  async function appearanceList(access) {
    return transact(async (db) => {
      const principal = await resolve(db, access);
      const { rows } = await db.query(
        `SELECT kind, target, appearance, version
         FROM orbit_universe_appearance WHERE viewer=$1
         ORDER BY kind, target`, [principal.accountId]);
      return { appearances: rows };
    });
  }

  return { consentSet, consentList, view, appearanceSet,
    appearanceList };
}
