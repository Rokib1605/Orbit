// B01 typing + presence: ephemeral, in-memory only, never persisted.
// Visibility is opt-in per account; typing expires after inactivity
// and clears on send/leave/disconnect (caller invokes clear()).
// REV-16 adversarial: an Infinity TTL made expiresAt Infinity,
// so opt-in online/typing visibility never expired (verified);
// string TTLs coerced. Sibling factories (calls, attachments,
// object-store) already validate numeric options — do the same.
const ttlOk = (v) => Number.isInteger(v) && v >= 1 && v <= 86_400_000;
export function presence(options = {}) {
  // B57-C: options were destructured in the signature, so
  // a throwing getter / null crashed raw instead of the
  // pinned TTL refusal. Snapshot each field exactly once;
  // unreadable/shapeless options fail the TTL check below.
  let typingTtlMs, presenceTtlMs;
  try {
    if (options && typeof options === "object" &&
        !Array.isArray(options)) {
      const typing = options.typingTtlMs;
      const present = options.presenceTtlMs;
      typingTtlMs = typing === undefined ? 6000 : typing;
      presenceTtlMs = present === undefined ? 45000 : present;
    }
  } catch { typingTtlMs = undefined; presenceTtlMs = undefined; }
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

export function presenceService(database, resolve, clock = Date.now,
  options = {}) {
  // B53-A BA53-3: options were destructured in the
  // signature, so a throwing inCall getter crashed
  // construction raw. Snapshot each field once; unreadable
  // inCall wiring becomes a probe that fails closed below
  // (opted-in members stay hidden), never a raw crash and
  // never an exposure. Absent inCall keeps today's
  // behaviour (nobody hidden, no pref query).
  const snapOpt = (field, dflt) => {
    try {
      const value = options[field];
      return value === undefined ? dflt : value;
    } catch { return undefined; }
  };
  const typingTtlMs = snapOpt("typingTtlMs", 6000);
  const presenceTtlMs = snapOpt("presenceTtlMs", 45000);
  let inCall = null, inCallUnreadable = false;
  try { inCall = options.inCall ?? null; }
  catch { inCallUnreadable = true; }
  const inCallFn = inCallUnreadable
    ? () => { throw new Error("inCall wiring unreadable"); }
    : typeof inCall === "function" ? inCall : null;
  // B53-A BA53-3: a throwing / non-boolean probe failed
  // OPEN (opted-in in-call members became visible). Only
  // exact false means not-in-call; anything unreadable
  // fails closed for members who opted to hide.
  const probeLive = (accountId) => {
    if (!inCallFn) return false;
    try {
      const live = inCallFn(accountId);
      return live === false ? false : true;
    } catch { return true; }
  };
  // B57-C: database.transaction was re-read per op, so
  // swapping it after wiring retargeted every op (verified
  // EVIL; sessions passes a frozen facade, direct
  // construction must pin too -- delivery/invisible-call
  // parity), and shapeless database/resolve crashed raw.
  // Pin transaction (intrinsic bind) + resolve exactly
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
    presenceCheck(pinnedTx !== null, "unavailable");
    presenceCheck(resolveFn !== null, "sign_in");
    return pinnedTx(fn);
  };
  // B57-C: a throwing / non-function clock crashed ops
  // raw; normalize to NaN so the existing finite-clock
  // guards fail closed.
  const clockFn = () => {
    try { return typeof clock === "function" ? clock() : NaN; }
    catch { return NaN; }
  };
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
    let now;
    try { now = clockFn(); } catch { now = NaN; }
    // B52-A BA52-1: finite-only let a past-Date-maximum
    // clock reach blindLive's query param as an Invalid
    // Date (raw RangeError from pg serialization) and mint
    // stamps past the Date range. Fail closed unavailable;
    // small epoch clocks stay usable (no wire date here).
    presenceCheck(Number.isFinite(now) &&
      now >= -8.64e15 && now + presenceTtlMs <= 8.64e15,
      "unavailable");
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
    return transact(async (db) => {
      const principal = await resolveFn(db, access);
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

  // B51-B F12: typing is suppressed for participants
  // while a blind round is live in the room (pending or
  // composing, unexpired) -- a typing signal inside a
  // round would leak exactly what blind typing hides.
  // Checked against the round table regardless of the
  // f12 flag, so rounds opened while the flag was on stay
  // suppressed if it is turned off mid-round.
  async function blindLive(db, principal, room, now) {
    const row = await presenceOne(db,
      `SELECT 1 FROM orbit_blind_rounds
       WHERE room_id=$1 AND state IN ('pending','composing')
         AND expires_at>$2
         AND (initiator=$3 OR peer=$3) LIMIT 1`,
      [room, new Date(now), principal.accountId]);
    return !!row;
  }

  async function setTyping(access, data) {
    const room = data && typeof data === "object" ? data.room : undefined;
    presenceCheck(presenceUuid(room) && Object.keys(data).length === 1);
    return transact(async (db) => {
      const principal = await resolveFn(db, access);
      await authorizeRoom(db, principal, room);
      if (await blindLive(db, principal, room, saneClock())) {
        // Suppressed: store nothing, and clear any entry
        // from before the round so it cannot reappear.
        const existing = typing.get(room);
        existing?.get(principal.accountId)
          ?.delete(principal.deviceId);
        return {};
      }
      // B53-A BA53-2: typing signalled while invisible in a
      // live call was stored, then reappeared inside its
      // TTL when the call ended or the pref flipped (the
      // blind-round leak above, F02 mirror). Suppress and
      // clear exactly like a live blind round. The pref
      // query runs only when the probe says in-call (or
      // fails closed), so idle typing pays nothing.
      if (probeLive(principal.accountId) &&
          await presenceOne(db,
            `SELECT 1 FROM orbit_invisible_call_prefs
             WHERE account_id=$1 AND invisible`,
            [principal.accountId])) {
        const existing = typing.get(room);
        existing?.get(principal.accountId)
          ?.delete(principal.deviceId);
        return {};
      }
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
    return transact(async (db) => {
      const principal = await resolveFn(db, access);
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
    return transact(async (db) => {
      const principal = await resolveFn(db, access);
      await authorizeRoom(db, principal, room);
      // B20-B AP5: roomState was the one service read without
      // the finite-clock guard -- under NaN every stamp read
      // expired and the read DELETED live typing/online entries
      // for the room's members. Fail closed like setTyping.
      const now = saneClock();
      const blind = await blindLive(db, principal, room, now);
      if (blind) typing.delete(room);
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
      // B52-B F02 invisible call: members who opted
      // invisible AND are in a live call hide online+typing
      // from other members (self still sees self; the call
      // peer knows via the call). Checked regardless of
      // the f02 flag (blind-round parity): a flag flip
      // mid-call must not expose them. Table exists from
      // migration 053; inCall absent = no hiding.
      const hiddenIds = new Set();
      if (inCallFn) {
        const { rows: prefs } = await db.query(
          `SELECT account_id FROM orbit_invisible_call_prefs
           WHERE invisible AND account_id=ANY($1::uuid[])`,
          [[...memberIds]]);
        for (const r of prefs) {
          if (r.account_id === principal.accountId) continue;
          // BA53-3: probeLive fails closed (see above).
          if (probeLive(r.account_id)) hiddenIds.add(r.account_id);
        }
      }
      // B94-B: device-activity was one query per live typing
      // entry AND again per online entry (the same device
      // re-checked), so a 16-member room all typing+online
      // cost 40 queries per room_state (measured, embedded).
      // Collect exactly the (account,device) pairs the loops
      // below would have checked -- live stamps only, typing
      // for members, online only when not blocked/hidden --
      // and resolve them in ONE batched query (PK lookup per
      // id). Purge/hide semantics are unchanged: expired or
      // revoked entries are deleted, blocked/hidden online
      // entries are left untouched by this read, and a
      // malformed adapter result fails closed (no pair is
      // active) rather than exposing a revoked device.
      const roomMap = typing.get(room) ?? new Map();
      const candidates = new Map(); // "account:device" -> [account, device]
      for (const [accountId, devices] of roomMap) {
        if (!memberIds.has(accountId)) continue;
        for (const [deviceId, expiresAt] of devices)
          if (stampLive(expiresAt, now, typingTtlMs))
            candidates.set(accountId + ":" + deviceId,
              [accountId, deviceId]);
      }
      for (const accountId of memberIds) {
        if (blockedIds.has(accountId) ||
            hiddenIds.has(accountId)) continue;
        const devices = online.get(accountId);
        if (!devices) continue;
        for (const [deviceId, entry] of devices)
          if (stampLive(entry.expiresAt, now, presenceTtlMs))
            candidates.set(accountId + ":" + deviceId,
              [accountId, deviceId]);
      }
      const activeDevices = new Set();
      if (candidates.size) {
        const pairs = [...candidates.values()];
        const { rows: deviceRows } = await db.query(
          `SELECT id, account_id FROM orbit_devices
           WHERE id=ANY($1::uuid[]) AND account_id=ANY($2::uuid[])
             AND revoked_at IS NULL`,
          [[...new Set(pairs.map((p) => p[1]))],
           [...new Set(pairs.map((p) => p[0]))]]);
        if (Array.isArray(deviceRows))
          for (const r of deviceRows)
            if (r && typeof r === "object")
              activeDevices.add(r.account_id + ":" + r.id);
      }
      const deviceActive = (accountId, deviceId) =>
        activeDevices.has(accountId + ":" + deviceId);

      const typingNow = [];
      for (const [accountId, devices] of roomMap) {
        if (!memberIds.has(accountId)) { roomMap.delete(accountId); continue; }
        let live = false;
        for (const [deviceId, expiresAt] of devices) {
          if (!stampLive(expiresAt, now, typingTtlMs) ||
              !deviceActive(accountId, deviceId)) {
            devices.delete(deviceId);
          } else live = true;
        }
        if (live && !blind && accountId !== principal.accountId &&
            !blockedIds.has(accountId) &&
            !hiddenIds.has(accountId)) typingNow.push(accountId);
      }
      const onlineNow = [];
      for (const accountId of memberIds) {
        if (blockedIds.has(accountId) ||
            hiddenIds.has(accountId)) continue;
        const devices = online.get(accountId);
        if (!devices) continue;
        let live = false;
        for (const [deviceId, entry] of devices) {
          if (!stampLive(entry.expiresAt, now, presenceTtlMs) ||
              !deviceActive(accountId, deviceId)) {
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
  function sweep(now = clockFn()) {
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
