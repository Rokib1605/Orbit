// B01 typing + presence: ephemeral, in-memory only, never persisted.
// Visibility is opt-in per account; typing expires after inactivity
// and clears on send/leave/disconnect (caller invokes clear()).
// REV-16 adversarial: an Infinity TTL made expiresAt Infinity,
// so opt-in online/typing visibility never expired (verified);
// string TTLs coerced. Sibling factories (calls, attachments,
// object-store) already validate numeric options — do the same.
const ttlOk = (v) => Number.isInteger(v) && v >= 1 && v <= 86_400_000;
export function presence({ typingTtlMs = 6000, presenceTtlMs = 45000 } = {}) {
  if (!ttlOk(typingTtlMs) || !ttlOk(presenceTtlMs))
    throw new Error("presence TTLs must be integers 1..86400000");
  const typing = new Map(); // room -> Map(accountId -> expiresAt)
  const online = new Map(); // accountId -> {expiresAt, visible}
  // B10-B AF5: the pure factory retained unbounded ids and
  // unbounded maps -- a 100k-char account/room id and 20,000
  // typing rooms were all kept (verified), and expired entries
  // are only reclaimed when that exact room/account is read
  // again, so write-only churn grew memory forever. Bound ids
  // like every other layer (<=128) and cap both maps, pruning
  // expired entries at capacity before dropping a new signal
  // (typing/presence is ephemeral; dropping beats OOM). The
  // session-bound service below is membership-bounded already.
  const idOk = (v) => typeof v === "string" && v.length >= 1 &&
    v.length <= 128;
  const MAX_PURE_ENTRIES = 10000;
  // Prune scans are throttled: at capacity, write churn must
  // not turn every insert into an O(cap) scan (quadratic).
  // Dropping an ephemeral signal for <=1 s is the cheaper fail.
  let lastPruneOnline = -Infinity, lastPruneTyping = -Infinity;
  // B25-B AU1: rooms (10000) x per-room typists (1000) capped
  // separately still retained up to 10M live typing entries.
  // Bound the total too; typing is ephemeral, dropping beats OOM.
  let typingEntries = 0;
  function pruneOnline(now) {
    if (!(now - lastPruneOnline >= 1000)) return;
    lastPruneOnline = now;
    for (const [id, entry] of online)
      if (!stampLive(entry.expiresAt, now, presenceTtlMs))
        online.delete(id);
  }
  function pruneTyping(now) {
    if (!(now - lastPruneTyping >= 1000)) return;
    lastPruneTyping = now;
    for (const [room, entries] of typing) {
      for (const [id, expiresAt] of entries)
        if (!stampLive(expiresAt, now, typingTtlMs)) {
          entries.delete(id); typingEntries--;
        }
      if (!entries.size) typing.delete(room);
    }
  }

  function setVisible(accountId, visible, now = Date.now()) {
    if (!idOk(accountId) || !Number.isFinite(now)) return;
    if (visible !== true) online.delete(accountId);
    else {
      if (!online.has(accountId) && online.size >= MAX_PURE_ENTRIES) {
        pruneOnline(now);
        if (online.size >= MAX_PURE_ENTRIES) return;
      }
      online.set(accountId, { expiresAt: now + presenceTtlMs, visible });
    }
  }
  // B3-B: a stamp further out than the whole TTL (clock stepped
  // forward at set time, then corrected) or a non-finite stamp
  // (NaN clock) is a broken clock, not presence: it previously
  // kept the account "online" for years / forever in the
  // service form below (verified). Fail closed like calls.
  const stampLive = (expiresAt, now, ttl) =>
    Number.isFinite(now) && Number.isFinite(expiresAt) &&
    expiresAt > now && expiresAt - now <= ttl;
  function heartbeat(accountId, now = Date.now()) {
    // B20-B AP5: a NaN clock read as expired and deleted the
    // entry; a broken-clock signal must not destroy live state.
    if (!Number.isFinite(now)) return;
    const entry = online.get(accountId);
    if (entry && stampLive(entry.expiresAt, now, presenceTtlMs))
      entry.expiresAt = now + presenceTtlMs;
    else online.delete(accountId);
  }
  function isOnline(accountId, now = Date.now()) {
    const entry = online.get(accountId);
    // Hidden or expired users never appear online from a cached session.
    return !!entry && entry.visible &&
      stampLive(entry.expiresAt, now, presenceTtlMs);
  }
  function setTyping(room, accountId, now = Date.now()) {
    if (!idOk(room) || !idOk(accountId) || !Number.isFinite(now)) return;
    let entries = typing.get(room);
    if (!entries?.has(accountId)) {
      // AU1 total cap (see typingEntries above), pruned first.
      if (typingEntries >= MAX_PURE_ENTRIES) {
        pruneTyping(now);
        entries = typing.get(room);
        if (typingEntries >= MAX_PURE_ENTRIES &&
            !entries?.has(accountId)) return;
      }
      if (!entries) {
        if (typing.size >= MAX_PURE_ENTRIES) {
          pruneTyping(now);
          if (typing.size >= MAX_PURE_ENTRIES) return;
        }
        entries = new Map();
        typing.set(room, entries);
      }
      if (!entries.has(accountId) && entries.size >= 1000) {
        for (const [id, expiresAt] of entries)
          if (!stampLive(expiresAt, now, typingTtlMs)) {
            entries.delete(id); typingEntries--;
          }
        if (entries.size >= 1000) return;
      }
      if (!entries.has(accountId)) typingEntries++;
    }
    entries.set(accountId, now + typingTtlMs);
  }
  function clearTyping(room, accountId) {
    const entries=typing.get(room);
    if (entries?.delete(accountId)) {
      typingEntries--;
      if (!entries.size) typing.delete(room);
    }
  }
  function typingIn(room, now = Date.now()) {
    // B20-B AP5: NaN read as expired for every entry and the
    // read deleted them; fail closed empty, delete nothing.
    if (!idOk(room) || !Number.isFinite(now)) return [];
    const roomMap = typing.get(room);
    if (!roomMap) return [];
    const active = [];
    for (const [accountId, expiresAt] of roomMap) {
      if (stampLive(expiresAt, now, typingTtlMs)) active.push(accountId);
      else { roomMap.delete(accountId); typingEntries--; }
    }
    if (!roomMap.size) typing.delete(room);
    return active.sort();
  }
  function disconnect(accountId) {
    online.delete(accountId);
    for (const room of typing.keys()) clearTyping(room,accountId);
  }
  return { setVisible, heartbeat, isOnline, setTyping, clearTyping, typingIn, disconnect };
}

// --- B01 session/device-bound room presence (pure factory above kept) ---
// Signals are tracked per account+device: logout, revocation or
// disconnect of one device clears only that device's signals, never
// another active device's. Visibility is opt-in; blocking hides
// signals in both directions, including shared groups.
import { NetworkFailure as PresenceFailure } from "./delivery.mjs";
const presenceUuid = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const presenceCheck = (c, code = "invalid_request") => {
  if (!c) throw new PresenceFailure(code);
};
const presenceOne = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];

export function presenceService(database, resolve, clock = Date.now, {
  typingTtlMs = 6000,
  presenceTtlMs = 45000,
} = {}) {
  if (!ttlOk(typingTtlMs) || !ttlOk(presenceTtlMs))
    throw new Error("presence TTLs must be integers 1..86400000");
  const typing = new Map(); // room -> account -> device -> expiresAt
  const online = new Map(); // account -> device -> {visible, expiresAt}
  // B3-B: see stampLive above. A non-finite clock must not mint
  // immortal signals, and a future-dated stamp must not survive
  // clock correction; sweep/roomState reclaim both.
  const stampLive = (expiresAt, now, ttl) =>
    Number.isFinite(now) && Number.isFinite(expiresAt) &&
    expiresAt > now && expiresAt - now <= ttl;
  const saneClock = () => {
    const now = clock();
    presenceCheck(Number.isFinite(now), "unavailable");
    return now;
  };

  async function authorizeRoom(db, principal, room) {
    presenceCheck(presenceUuid(room));
    const r = await presenceOne(db,
      "SELECT kind FROM orbit_rooms WHERE id=$1 AND NOT closed FOR SHARE", [room]);
    presenceCheck(r, "unavailable");
    const member = await presenceOne(db,
      "SELECT 1 FROM orbit_members WHERE room_id=$1 AND account_id=$2 AND active",
      [room, principal.accountId]);
    presenceCheck(member, "unavailable");
    if (r.kind === "direct") {
      const blocked = await presenceOne(db,
        `SELECT 1 FROM orbit_blocks b
         JOIN orbit_members m ON m.room_id=$1 AND m.active
         WHERE (b.actor=$2 AND b.target=m.account_id)
            OR (b.target=$2 AND b.actor=m.account_id) LIMIT 1`,
        [room, principal.accountId]);
      presenceCheck(!blocked, "unavailable");
    }
    return r.kind;
  }

  async function setPresence(access, data) {
    // B36-C BF1: snapshot visible/room once (BD2 rule). The
    // fields were re-read after the resolve/authorize awaits,
    // so mutating data in between stored a hidden presence
    // entry (AZ5 shape) or typing in a room that was never
    // authorized (roomState likewise read another room).
    const visible = data && typeof data === "object"
      ? data.visible : undefined;
    presenceCheck(typeof visible === "boolean" &&
      Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      // B30-B AZ5: visible:false stored a hidden entry until
      // expiry (the pure factory deletes); roomState paid a
      // device query for it per read and sweep later counted
      // removing a signal that was never visible. Delete it.
      if (!visible) {
        const devices = online.get(principal.accountId);
        devices?.delete(principal.deviceId);
        if (devices && !devices.size) online.delete(principal.accountId);
        return { visible: false };
      }
      if (!online.has(principal.accountId)) online.set(principal.accountId, new Map());
      online.get(principal.accountId).set(principal.deviceId, {
        visible, expiresAt: saneClock() + presenceTtlMs,
      });
      return { visible };
    });
  }

  async function setTyping(access, data) {
    const room = data && typeof data === "object" ? data.room : undefined;
    presenceCheck(presenceUuid(room) && Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      await authorizeRoom(db, principal, room);
      if (!typing.has(room)) typing.set(room, new Map());
      const roomMap = typing.get(room);
      if (!roomMap.has(principal.accountId)) roomMap.set(principal.accountId, new Map());
      roomMap.get(principal.accountId).set(
        principal.deviceId, saneClock() + typingTtlMs);
      return {};
    });
  }

  async function clearTyping(access, data) {
    const room = data && typeof data === "object" ? data.room : undefined;
    presenceCheck(presenceUuid(room) && Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      // B21-B AQ5: clearTyping required current membership,
      // so an exact lost-response retry (or clear-on-leave)
      // after leaving / room closure / a block failed
      // unavailable although clearing one's own device signal
      // is the desired state and can only lower state (the
      // AJ3 unblock mirror); it also made clearTyping a
      // membership oracle. Deleting only the caller's own
      // device entry needs no room access and leaks nothing:
      // the response is identical for every room id.
      const roomMap = typing.get(room);
      const devices = roomMap?.get(principal.accountId);
      devices?.delete(principal.deviceId);
      if (devices && !devices.size) roomMap.delete(principal.accountId);
      if (roomMap && !roomMap.size) typing.delete(room);
      return {};
    });
  }

  async function roomState(access, data) {
    const room = data && typeof data === "object" ? data.room : undefined;
    presenceCheck(presenceUuid(room) && Object.keys(data).length === 1);
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      await authorizeRoom(db, principal, room);
      // B20-B AP5: roomState was the one service read without
      // the finite-clock guard -- under NaN every stamp read
      // expired and the read DELETED live typing/online entries
      // for the room's members. Fail closed like setTyping.
      saneClock();
      const { rows: members } = await db.query(
        "SELECT account_id FROM orbit_members WHERE room_id=$1 AND active",
        [room]);
      const memberIds = new Set(members.map((m) => m.account_id));
      // B18-B AN3: AB2 capped blocks ISSUED per account, but
      // the received side is unbounded (600 strangers blocking
      // one account, each within their cap), and this loaded
      // the whole set per roomState. Only blocks against room
      // members can hide a signal here; scope to them (<=32).
      const { rows: blocks } = await db.query(
        `SELECT actor,target FROM orbit_blocks
         WHERE (actor=$1 AND target=ANY($2::uuid[]))
            OR (target=$1 AND actor=ANY($2::uuid[]))`,
        [principal.accountId, [...memberIds]]);
      const blockedIds = new Set(blocks.map((b) =>
        b.actor === principal.accountId ? b.target : b.actor));
      // One revocation snapshot for both signal types. Query only devices
      // with signals in this room, and bind each result to its owner.
      const roomMap = typing.get(room) ?? new Map();
      const candidates = new Set();
      for (const id of memberIds) {
        for (const device of roomMap.get(id)?.keys() ?? []) candidates.add(device);
        for (const device of online.get(id)?.keys() ?? []) candidates.add(device);
      }
      const active = new Map();
      if (candidates.size) {
        const { rows } = await db.query(
          `SELECT id, account_id FROM orbit_devices
           WHERE id=ANY($1::uuid[]) AND account_id=ANY($2::uuid[])
             AND revoked_at IS NULL`, [[...candidates], [...memberIds]]);
        for (const row of rows) active.set(row.id, row.account_id);
      }
      // A new device may have signalled during the query. Leave it for
      // the next snapshot, without exposing it or deleting its signal.
      const observedAt = saneClock();
      const typingNow = [];
      for (const [accountId, devices] of roomMap) {
        if (!memberIds.has(accountId)) { roomMap.delete(accountId); continue; }
        let live = false;
        for (const [deviceId, expiresAt] of devices) {
          if (!candidates.has(deviceId)) continue;
          if (!stampLive(expiresAt, observedAt, typingTtlMs) ||
              active.get(deviceId) !== accountId) {
            devices.delete(deviceId);
          } else live = true;
        }
        if (live && accountId !== principal.accountId &&
            !blockedIds.has(accountId)) typingNow.push(accountId);
      }
      const onlineNow = [];
      for (const accountId of memberIds) {
        if (blockedIds.has(accountId)) continue;
        const devices = online.get(accountId);
        if (!devices) continue;
        let live = false;
        for (const [deviceId, entry] of devices) {
          if (!candidates.has(deviceId)) continue;
          if (!stampLive(entry.expiresAt, observedAt, presenceTtlMs) ||
              active.get(deviceId) !== accountId) {
            devices.delete(deviceId);
          } else if (entry.visible) live = true;
        }
        if (live) onlineNow.push(accountId);
      }
      return { typing: typingNow.sort(), online: onlineNow.sort() };
    });
  }

  // Clear one device's signals (logout/revocation/disconnect).
  function disconnect(accountId, deviceId) {
    if (deviceId) {
      online.get(accountId)?.delete(deviceId);
      for (const roomMap of typing.values()) {
        roomMap.get(accountId)?.delete(deviceId);
      }
    } else {
      online.delete(accountId);
      for (const roomMap of typing.values()) roomMap.delete(accountId);
    }
  }
  // Remove expired signals and prune empty maps so idle rooms and
  // accounts do not accumulate. Returns entries removed.
  function sweep(now = clock()) {
    // B20-B AP5: sweep(NaN) deleted every signal (stampLive
    // false read as expired); a broken clock reclaims nothing.
    if (!Number.isFinite(now)) return 0;
    let removed = 0;
    for (const [accountId, devices] of online) {
      for (const [deviceId, entry] of devices)
        if (!stampLive(entry.expiresAt, now, presenceTtlMs)) {
          devices.delete(deviceId); removed++;
        }
      if (!devices.size) online.delete(accountId);
    }
    for (const [room, roomMap] of typing) {
      for (const [accountId, devices] of roomMap) {
        for (const [deviceId, expiresAt] of devices)
          if (!stampLive(expiresAt, now, typingTtlMs)) {
            devices.delete(deviceId); removed++;
          }
        if (!devices.size) roomMap.delete(accountId);
      }
      if (!roomMap.size) typing.delete(room);
    }
    return removed;
  }
  return { setPresence, setTyping, clearTyping, roomState, disconnect, sweep };
}
