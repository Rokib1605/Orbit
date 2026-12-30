// B50-B F01 Live Thoughts: mutual-opt-in live drafts in direct
// rooms, behind flag f01_live_thoughts (default OFF in every
// mode incl. lab, staging synthetic-ack opt-in only, production/
// unknown forced off in flags.mjs + startup-refused in
// config.mjs). Contract b3-c-contracts section 3. 0/56 promoted.
//
// Consent is explicit, per room+account+device, and short: an
// opt-in lasts 10 minutes (re-consent to extend) and binds to
// the room revision, so a roster change, block, room closure or
// device change ends the session. Nothing is shared one-sided:
// until BOTH parties hold a live consent, the non-consenting
// side sees state "off" (their peer's opt-in is not an oracle),
// publishing is unavailable, and no draft is served. Either
// side revokes instantly and unilaterally; revoke deletes the
// consent row and clears both in-memory drafts.
//
// NO-PERSIST RULE (contract hard requirement): draft text lives
// ONLY in this process's memory map below. It is never written
// to the database (migration 050 has no text column), logs,
// metrics or backups, expires 30 s after the last update, and
// is never queued/replayed server-side (seq is a client
// monotonic counter; stale seq is id_conflict, not a replay
// queue). Drafts are server-readable PLAINTEXT in lab only,
// labelled as such; promotion is P02 MLS-encrypted ephemeral
// frames with no plaintext fallback, plus the no-persist audit
// and timing/size threat model. Typing presence (b01) is not
// consent and is never repurposed here. Groups are not offered
// in v1 (contract default). Sending still goes through the
// ordinary send path with a fresh clientId; a live draft never
// auto-sends. Already-seen text cannot be unseen (client copy).
import { NetworkFailure } from "./delivery.mjs";

const uuid = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
const snap = (read) => {
  try { return read(); }
  // B51-A BA51-2: pulse parity -- only genuine
  // NetworkFailure propagates, never a fake {code}.
  catch (e) { if (e instanceof NetworkFailure) throw e; check(false); }
};
export const THOUGHT_CONSENT_MS = 10 * 60000;
export const THOUGHT_DRAFT_TTL_MS = 30000;
export const THOUGHT_MAX_CHARS = 2000;
// Contract rate cap: at most 4 draft updates per second.
const MIN_UPDATE_GAP_MS = 250;
const MAX_DRAFT_ROOMS = 10000;
// Draft grammar: verbatim text (spaces/newlines meaningful, no
// trim), NFC-normalised, capped in code points, no control
// characters except newline and no Cf format characters.
const draftText = (v) => typeof v === "string" &&
  [...v].length <= THOUGHT_MAX_CHARS && v.isWellFormed() &&
  !/[\u0000-\u0009\u000b-\u001f\u007f\p{Cf}]/u.test(v);

export function liveThoughtsService(database, resolve,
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
  // room -> account -> {seq, text, at, rev}. Memory only.
  const drafts = new Map();
  const nowMs = () => {
    let now;
    try { now = clock(); } catch { now = NaN; }
    // B51-A BA51-3: |now| <= 8.64e15 alone let the Date
    // maximum through, then now+consent overflowed Date
    // (raw RangeError) / left pg timestamptz range. Pulse
    // BA49-2 parity: only YYYY-range instants (whose
    // consent expiry also stays in range) are usable.
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15 &&
      new Date(now).getUTCFullYear() >= 1000 &&
      new Date(now + THOUGHT_CONSENT_MS).getUTCFullYear() <= 9999,
      "unavailable");
    return now;
  };
  // Snapshot the principal once (pulse BA49-3 parity): a
  // flipping accountId/deviceId getter must not consent one
  // account/device and publish as another.
  const resolveSnap = async (db, access) => {
    const raw = await resolve(db, access);
    let accountId, deviceId;
    try { accountId = raw?.accountId; deviceId = raw?.deviceId; }
    catch { accountId = null; deviceId = null; }
    check(uuid(accountId) && uuid(deviceId), "sign_in");
    return { accountId, deviceId };
  };
  // Lock order: resolve -> room FOR SHARE (serializes roster/
  // closure with consent access) -> 124 (namespace 246187124,
  // new; 121 pulse, 122 echo, 123 wrapped) keyed by room
  // serializes both parties' opt-in/revoke/update in a room.
  const lock = (db, room) => db.query(
    "SELECT pg_advisory_xact_lock(246187124, hashtext($1))",
    [room]);

  // Direct, open room where the caller is an active member and
  // exactly one peer is active. Group/non-member/closed/unknown
  // all collapse to unavailable. Block is reported separately:
  // state collapses it to "off", opt-in/update refuse.
  async function context(db, principal, room) {
    const r = await one(db,
      `SELECT revision FROM orbit_rooms
       WHERE id=$1 AND kind='direct' AND NOT closed FOR SHARE`,
      [room]);
    check(r, "unavailable");
    const { rows } = await db.query(
      `SELECT account_id FROM orbit_members
       WHERE room_id=$1 AND active ORDER BY account_id`, [room]);
    const members = rows.map((m) => m.account_id);
    check(members.includes(principal.accountId) &&
      members.length === 2, "unavailable");
    const peer = members.find((id) => id !== principal.accountId);
    const blocked = await one(db,
      `SELECT 1 FROM orbit_blocks
       WHERE (actor=$1 AND target=$2)
          OR (actor=$2 AND target=$1)`,
      [principal.accountId, peer]);
    return { revision: r.revision, peer, blocked: !!blocked };
  }
  // Live consents for both sides. Own consent must be on this
  // device; peer consent's device must not be revoked. Both
  // must bind to the current room revision and be unexpired.
  async function consents(db, principal, room, ctx, now) {
    const { rows } = await db.query(
      `SELECT c.account_id, c.device_id, c.expires_at
       FROM orbit_thought_consents c
       JOIN orbit_devices d ON d.id=c.device_id
         AND d.account_id=c.account_id AND d.revoked_at IS NULL
       WHERE c.room_id=$1 AND c.revision=$2
         AND c.expires_at > $3`,
      [room, ctx.revision, new Date(now)]);
    const own = rows.find((c) =>
      c.account_id === principal.accountId &&
      c.device_id === principal.deviceId);
    const peer = rows.find((c) => c.account_id === ctx.peer);
    return { own: own ?? null, peer: peer ?? null };
  }
  const roomField = (data, keys) => snap(() => {
    check(data && typeof data === "object" && !Array.isArray(data));
    check(Object.keys(data).length === keys.length &&
      keys.every((k) => Object.hasOwn(data, k)));
    return Object.fromEntries(keys.map((k) => [k, data[k]]));
  });
  const validRoomRev = (input) => {
    check(uuid(input.room));
    check(Number.isSafeInteger(input.rev) && input.rev > 0);
  };
  function pruneDrafts(now) {
    for (const [room, byAccount] of drafts) {
      for (const [account, d] of byAccount)
        if (now - d.at >= THOUGHT_DRAFT_TTL_MS)
          byAccount.delete(account);
      if (!byAccount.size) drafts.delete(room);
    }
  }

  // {room, rev} -> {room, rev, state: waiting|active,
  // expiresAt}. Opt-in (or re-consent extending the window)
  // for this account+device only.
  async function optIn(access, data) {
    const input = roomField(data, ["room", "rev"]);
    validRoomRev(input);
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const ctx = await context(db, principal, input.room);
      check(!ctx.blocked, "unavailable");
      check(ctx.revision === input.rev, "roster_changed");
      await lock(db, input.room);
      const now = nowMs();
      const expiresAt = new Date(now + THOUGHT_CONSENT_MS);
      await db.query(
        `INSERT INTO orbit_thought_consents
           (room_id, account_id, device_id, revision,
            created_at, expires_at)
         VALUES($1,$2,$3,$4,$5,$6)
         ON CONFLICT(room_id, account_id) DO UPDATE
           SET device_id=EXCLUDED.device_id,
               revision=EXCLUDED.revision,
               created_at=EXCLUDED.created_at,
               expires_at=EXCLUDED.expires_at`,
        [input.room, principal.accountId, principal.deviceId,
          input.rev, new Date(now), expiresAt]);
      const { peer } = await consents(db, principal, input.room,
        ctx, now);
      return { room: input.room, rev: input.rev,
        state: peer ? "active" : "waiting",
        expiresAt: expiresAt.toISOString() };
    });
  }

  // {room} -> {room, state: off|waiting|active, expiresAt,
  // peerDraft: {seq, text}|null}. Poll surface: peerDraft is
  // served only while both consents are live and the draft is
  // younger than 30 s; every other case is null with no oracle
  // for why (peer declined/expired/revoked/blocked look alike
  // from a non-consenting side: state "off").
  async function state(access, data) {
    const input = roomField(data, ["room"]);
    check(uuid(input.room));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const ctx = await context(db, principal, input.room);
      await lock(db, input.room);
      const now = nowMs();
      const off = { room: input.room, state: "off",
        expiresAt: null, peerDraft: null };
      if (ctx.blocked) return off;
      const { own, peer } = await consents(db, principal,
        input.room, ctx, now);
      if (!own) return off;
      const base = { room: input.room,
        expiresAt: new Date(own.expires_at).toISOString() };
      if (!peer)
        return { ...base, state: "waiting", peerDraft: null };
      pruneDrafts(now);
      const draft = drafts.get(input.room)?.get(ctx.peer);
      return { ...base, state: "active",
        peerDraft: draft && draft.rev === ctx.revision &&
            draft.text !== ""
          ? { seq: draft.seq, text: draft.text } : null };
    });
  }

  // {room, rev, seq, text} -> {room, seq, duplicate}. Requires
  // mutual live consent. seq is the client's monotonic counter
  // for this session: exact replay is duplicate, same seq with
  // different text or any stale seq is id_conflict (a queued
  // stale draft must never replay into a later session), and
  // distinct updates closer than 250 ms are rate_limited.
  // Empty text clears the peer view. Nothing is persisted.
  async function update(access, data) {
    const input = roomField(data, ["room", "rev", "seq", "text"]);
    validRoomRev(input);
    check(Number.isSafeInteger(input.seq) && input.seq > 0);
    check(draftText(input.text));
    const text = input.text.normalize("NFC");
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const ctx = await context(db, principal, input.room);
      check(!ctx.blocked, "unavailable");
      check(ctx.revision === input.rev, "roster_changed");
      await lock(db, input.room);
      const now = nowMs();
      const { own, peer } = await consents(db, principal,
        input.room, ctx, now);
      check(own && peer, "unavailable");
      pruneDrafts(now);
      let byAccount = drafts.get(input.room);
      const existing = byAccount?.get(principal.accountId);
      if (existing && existing.rev === input.rev) {
        check(input.seq >= existing.seq, "id_conflict");
        if (input.seq === existing.seq) {
          check(existing.text === text, "id_conflict");
          return { room: input.room, seq: input.seq,
            duplicate: true };
        }
        check(now - existing.at >= MIN_UPDATE_GAP_MS,
          "rate_limited");
      }
      if (!byAccount) {
        check(drafts.size < MAX_DRAFT_ROOMS, "rate_limited");
        byAccount = new Map();
        drafts.set(input.room, byAccount);
      }
      byAccount.set(principal.accountId,
        { seq: input.seq, text, at: now, rev: input.rev });
      return { room: input.room, seq: input.seq,
        duplicate: false };
    });
  }

  // {room} -> {room, revoked}. Instant, unilateral, idempotent.
  // Membership is deliberately not required (a removed/blocked
  // party can still end their consent; the response reveals
  // nothing about the room). Clears both drafts: the session
  // is over for both sides.
  async function revoke(access, data) {
    const input = roomField(data, ["room"]);
    check(uuid(input.room));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      await lock(db, input.room);
      const row = await one(db,
        `DELETE FROM orbit_thought_consents
         WHERE room_id=$1 AND account_id=$2 RETURNING room_id`,
        [input.room, principal.accountId]);
      drafts.delete(input.room);
      return { room: input.room, revoked: !!row };
    });
  }

  return { optIn, state, update, revoke };
}
