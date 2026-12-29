// B51-B F12 Blind Typing: mutual-opt-in blind rounds in
// direct rooms, behind flag f12_blind_typing (default OFF
// in every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). Contract b3-c-contracts
// section 4. 0/56 promoted.
//
// Round model: blind_open by one side creates a pending
// round (the peer learns only that a round is open, the
// one allowed leak), blind_open by the peer is their
// consent and starts a 5-minute composing window. Each
// side blind_commits one envelope into escrow; the peer
// learns at most that a side has committed (no envelope,
// no length, no typing signal -- presence.mjs suppresses
// typing for participants while a round is live). When
// both have committed, reveal is atomic in one
// transaction: both envelopes enter the ordered room log
// as normal message events (commit clientIds, first
// committer first) or neither does, and the escrow rows
// are deleted. Either side blind_revokes instantly and
// unilaterally; revoke, timeout, block, roster change or
// device revocation discards BOTH drafts -- neither is
// revealed or sent, and a commit queued offline into a
// dead round is unavailable, never a late reveal. One
// live round per room (partial unique index); a second
// distinct open is id_conflict. Consent is device-bound
// like F01: a second device that did not consent sees
// state off and cannot commit (revoke is account-wide,
// ending consent is always allowed). Direct rooms only
// in v1 (two drafts, two parties).
//
// Lab escrow envelopes are server-readable base64
// PLAINTEXT, labelled as such: the round is blind to the
// peer through this API, not to the server, and base64 is
// not encryption. Promotion is the P02 hard gate (MLS
// commit/reveal with padding/size caps, no plaintext
// fallback) plus the timing side-channel threat model and
// unrevealed-payload deletion proof. No inference, no
// biometrics, no draft-length or per-keystroke signal is
// exposed to the peer at any point.
import { randomUUID } from "node:crypto";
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
  catch (e) {
    // B52-A BA52-1: only genuine NetworkFailure propagates;
    // a fake {code} getter is pinned invalid_request, never
    // caller-chosen (BA51-2 parity).
    if (e instanceof NetworkFailure) throw e;
    check(false);
  }
};
export const BLIND_ROUND_MS = 5 * 60000;
// Same envelope bound as send (contract section 4.3).
const envelopeOk = (v) => typeof v === "string" &&
  v.length > 0 && v.length <= 16384 &&
  /^[A-Za-z0-9_-]+$/.test(v) &&
  Buffer.from(v, "base64url").toString("base64url") === v;

export function blindTypingService(database, resolve,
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
    // B52-A BA52-1: |now| <= 8.64e15 alone let the Date
    // maximum through, then now+round overflowed Date (raw
    // RangeError) / left pg timestamptz range. Live-thoughts
    // BA51-3 parity: only YYYY-range instants (whose round
    // expiry also stays in range) are usable.
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15 &&
      new Date(now).getUTCFullYear() >= 1000 &&
      new Date(now + BLIND_ROUND_MS).getUTCFullYear() <= 9999,
      "unavailable");
    return now;
  };
  // Snapshot the principal once (F01 parity): a flipping
  // accountId/deviceId getter must not consent one
  // account/device and commit as another.
  const resolveSnap = async (db, access) => {
    const raw = await resolve(db, access);
    let accountId, deviceId;
    try { accountId = raw?.accountId; deviceId = raw?.deviceId; }
    catch { accountId = null; deviceId = null; }
    check(uuid(accountId) && uuid(deviceId), "sign_in");
    return { accountId, deviceId };
  };
  // Lock order: resolve -> room FOR UPDATE (serializes
  // reveal with ordinary send appends) -> 125 (namespace
  // 246187125, new; 124 thoughts) keyed by room serializes
  // both parties' open/commit/revoke in a room.
  const lock = (db, room) => db.query(
    "SELECT pg_advisory_xact_lock(246187125, hashtext($1))",
    [room]);

  // Direct, open room where the caller is an active member
  // and exactly one peer is active. Group/non-member/
  // closed/unknown collapse to unavailable.
  async function context(db, principal, room) {
    const r = await one(db,
      `SELECT revision, last_seq FROM orbit_rooms
       WHERE id=$1 AND kind='direct' AND NOT closed FOR UPDATE`,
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
    return { revision: r.revision, lastSeq: r.last_seq, peer,
      blocked: !!blocked };
  }
  const latestRound = (db, room) => one(db,
    `SELECT * FROM orbit_blind_rounds WHERE room_id=$1
     ORDER BY created_seq DESC LIMIT 1`, [room]);
  // Discard a live round: escrow deleted first, then the
  // tombstone flips, both guarded so a racing cleanup
  // discard makes this a no-op instead of a double reveal.
  async function discard(db, round, now) {
    await db.query(
      "DELETE FROM orbit_blind_commits WHERE round_id=$1",
      [round.id]);
    const row = await one(db,
      `UPDATE orbit_blind_rounds
       SET state='discarded', terminal_at=$2
       WHERE id=$1 AND state IN ('pending','composing')
       RETURNING id`, [round.id, new Date(now)]);
    if (row) { round.state = "discarded";
      round.terminal_at = new Date(now); }
    return round;
  }
  // Lazy terminalization: a live round dies on expiry,
  // roster change, block, participant change or consenting
  // device revocation. Returns the (possibly discarded)
  // latest round.
  async function settle(db, principal, room, ctx, now) {
    const round = await latestRound(db, room);
    if (!round || !["pending", "composing"].includes(round.state))
      return round ?? null;
    let dead = now >= +round.expires_at ||
      round.revision !== ctx.revision || ctx.blocked ||
      ![round.initiator, round.peer].includes(principal.accountId) ||
      (round.initiator !== principal.accountId &&
        round.initiator !== ctx.peer) ||
      (round.peer !== principal.accountId &&
        round.peer !== ctx.peer);
    if (!dead) {
      const devices = [round.initiator_device,
        round.peer_device].filter(Boolean);
      const revoked = await one(db,
        `SELECT 1 FROM orbit_devices
         WHERE id = ANY($1::uuid[]) AND revoked_at IS NOT NULL`,
        [devices]);
      dead = !!revoked;
    }
    return dead ? discard(db, round, now) : round;
  }
  const exact = (data, keys) => snap(() => {
    check(data && typeof data === "object" && !Array.isArray(data));
    check(Object.keys(data).length === keys.length &&
      keys.every((k) => Object.hasOwn(data, k)));
    return Object.fromEntries(keys.map((k) => [k, data[k]]));
  });
  const validRoomRev = (input) => {
    check(uuid(input.room));
    check(Number.isSafeInteger(input.rev) && input.rev > 0);
  };
  const roleOf = (round, principal) =>
    round.initiator === principal.accountId ? "initiator"
      : round.peer === principal.accountId ? "peer" : null;
  const deviceBound = (round, principal) => {
    const role = roleOf(round, principal);
    if (role === "initiator")
      return round.initiator_device === principal.deviceId;
    if (role === "peer" && round.peer_device)
      return round.peer_device === principal.deviceId;
    return role === "peer"; // invited, not yet consented
  };
  const revealedEvents = (round) => [
    { id: round.initiator_event_id, seq: round.initiator_seq,
      sender: round.initiator,
      clientId: round.initiator_commit_client_id },
    { id: round.peer_event_id, seq: round.peer_seq,
      sender: round.peer,
      clientId: round.peer_commit_client_id },
  ].sort((x, y) => x.seq - y.seq);
  const openResult = (room, round, state, duplicate) => ({
    room, round: round.id, rev: round.revision, state,
    expiresAt: new Date(round.expires_at).toISOString(),
    duplicate });

  // {room, rev, clientId} -> {room, round, rev,
  // state: waiting_peer|composing, expiresAt, duplicate}.
  // First open creates the pending round, peer open is
  // consent and starts the composing clock. Exact replay
  // (same clientId, same device) is duplicate; a second
  // distinct open while a round is live, or clientId reuse
  // across rounds, is id_conflict.
  async function open(access, data) {
    const input = exact(data, ["room", "rev", "clientId"]);
    validRoomRev(input);
    check(uuid(input.clientId));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const ctx = await context(db, principal, input.room);
      await lock(db, input.room);
      const now = nowMs();
      const round = await settle(db, principal, input.room,
        ctx, now);
      check(!ctx.blocked, "unavailable");
      check(ctx.revision === input.rev, "roster_changed");
      if (round && ["pending", "composing"].includes(round.state)) {
        const role = roleOf(round, principal);
        check(role, "unavailable");
        const ownClient = role === "initiator"
          ? round.initiator_client_id : round.peer_client_id;
        if (ownClient === input.clientId &&
            deviceBound(round, principal))
          return openResult(input.room, round,
            round.state === "pending" ? "waiting_peer"
              : "composing", true);
        if (role === "peer" && round.state === "pending" &&
            !round.peer_client_id) {
          const reused = await one(db,
            `SELECT 1 FROM orbit_blind_rounds
             WHERE (initiator=$1 AND initiator_client_id=$2)
                OR (peer=$1 AND peer_client_id=$2)`,
            [principal.accountId, input.clientId]);
          check(!reused, "id_conflict");
          const expiresAt = new Date(now + BLIND_ROUND_MS);
          const updated = await one(db,
            `UPDATE orbit_blind_rounds SET state='composing',
               peer_device=$2, peer_client_id=$3, expires_at=$4
             WHERE id=$1 AND state='pending' RETURNING *`,
            [round.id, principal.deviceId, input.clientId,
             expiresAt]);
          check(updated, "unavailable");
          return openResult(input.room, updated, "composing",
            false);
        }
        check(false, "id_conflict");
      }
      // Fresh round: clientId must be fresh for this account
      // (retry of a terminal open is a visible conflict,
      // never a silent second round under one clientId).
      const reused = await one(db,
        `SELECT 1 FROM orbit_blind_rounds
         WHERE (initiator=$1 AND initiator_client_id=$2)
            OR (peer=$1 AND peer_client_id=$2)`,
        [principal.accountId, input.clientId]);
      check(!reused, "id_conflict");
      const created = await one(db,
        `INSERT INTO orbit_blind_rounds
           (id, room_id, revision, initiator, initiator_device,
            initiator_client_id, peer, state, created_at,
            expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9)
         RETURNING *`,
        [randomUUID(), input.room, input.rev,
         principal.accountId, principal.deviceId,
         input.clientId, ctx.peer, new Date(now),
         new Date(now + BLIND_ROUND_MS)]);
      return openResult(input.room, created, "waiting_peer",
        false);
    });
  }

  // {room} -> {room, round, rev, state, expiresAt,
  // ownCommitted, peerCommitted, events}. Poll surface.
  // A non-consenting second device sees off with no round
  // id. Revealed events are the same for both sides.
  async function state(access, data) {
    const input = exact(data, ["room"]);
    check(uuid(input.room));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const ctx = await context(db, principal, input.room);
      await lock(db, input.room);
      const now = nowMs();
      const round = await settle(db, principal, input.room,
        ctx, now);
      const off = { room: input.room, round: null, rev: null,
        state: "off", expiresAt: null, ownCommitted: false,
        peerCommitted: false, events: null };
      if (!round || !roleOf(round, principal) ||
          !deviceBound(round, principal))
        return off;
      const { rows: commits } = await db.query(
        `SELECT account_id FROM orbit_blind_commits
         WHERE round_id=$1`, [round.id]);
      const committed = new Set(commits.map((c) => c.account_id));
      const view = round.state === "pending"
        ? (roleOf(round, principal) === "initiator"
            ? "waiting_peer" : "invited")
        : round.state;
      return { room: input.room, round: round.id,
        rev: round.revision, state: view,
        expiresAt: ["pending", "composing"].includes(round.state)
          ? new Date(round.expires_at).toISOString() : null,
        ownCommitted: committed.has(principal.accountId),
        peerCommitted: committed.has(ctx.peer),
        events: round.state === "revealed"
          ? revealedEvents(round) : null };
    });
  }

  // {room, round, rev, clientId, envelope} -> {room, round,
  // state: committed|revealed, duplicate, events}. Second
  // commit reveals atomically. Replay rules mirror send:
  // exact replay duplicate (including after reveal),
  // different payload under one clientId id_conflict, a
  // second distinct commit id_conflict, dead round
  // unavailable.
  async function commit(access, data) {
    const input = exact(data,
      ["room", "round", "rev", "clientId", "envelope"]);
    validRoomRev(input);
    check(uuid(input.round) && uuid(input.clientId));
    check(envelopeOk(input.envelope));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const ctx = await context(db, principal, input.room);
      await lock(db, input.room);
      const now = nowMs();
      const round = await settle(db, principal, input.room,
        ctx, now);
      check(round && round.id === input.round, "unavailable");
      const role = roleOf(round, principal);
      check(role && deviceBound(round, principal) &&
        round.peer_device, "unavailable");
      if (round.state === "revealed") {
        const ownClient = role === "initiator"
          ? round.initiator_commit_client_id
          : round.peer_commit_client_id;
        // Exact replay compares against the revealed
        // message envelope itself: the tombstone stores no
        // second copy of the draft.
        const ownEvent = await one(db,
          `SELECT envelope FROM orbit_events WHERE id=$1`,
          [role === "initiator" ? round.initiator_event_id
            : round.peer_event_id]);
        check(ownClient === input.clientId &&
          ownEvent?.envelope === input.envelope, "id_conflict");
        return { room: input.room, round: round.id,
          state: "revealed", duplicate: true,
          events: revealedEvents(round) };
      }
      check(round.state === "composing" && !ctx.blocked,
        "unavailable");
      check(ctx.revision === input.rev, "roster_changed");
      // Reveal inserts message events: an MLS-suspended
      // room refuses commits up front rather than escrowing
      // drafts it cannot reveal (delivery parity).
      const mls = await one(db,
        "SELECT suspended FROM orbit_mls_groups WHERE room_id=$1",
        [input.room]);
      check(!mls?.suspended, "unavailable");
      const { rows: commits } = await db.query(
        `SELECT * FROM orbit_blind_commits WHERE round_id=$1`,
        [round.id]);
      const own = commits.find(
        (c) => c.account_id === principal.accountId);
      if (own) {
        check(own.client_id === input.clientId &&
          own.envelope === input.envelope, "id_conflict");
        return { room: input.room, round: round.id,
          state: "committed", duplicate: true, events: null };
      }
      // The commit clientId becomes the revealed message
      // clientId: it must not already name an event or
      // another escrow row for this sender.
      const clash = await one(db,
        `SELECT 1 FROM orbit_events
         WHERE sender=$1 AND client_id=$2
         UNION ALL
         SELECT 1 FROM orbit_blind_commits
         WHERE account_id=$1 AND client_id=$2 LIMIT 1`,
        [principal.accountId, input.clientId]);
      check(!clash, "id_conflict");
      await db.query(
        `INSERT INTO orbit_blind_commits
           (round_id, account_id, device_id, client_id,
            envelope, committed_at)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [round.id, principal.accountId, principal.deviceId,
         input.clientId, input.envelope, new Date(now)]);
      const peerCommit = commits.find(
        (c) => c.account_id === ctx.peer);
      if (!peerCommit)
        return { room: input.room, round: round.id,
          state: "committed", duplicate: false, events: null };
      // Atomic reveal: first committer first, both message
      // events + room cursor + escrow delete + tombstone in
      // this transaction, or none of it.
      check(ctx.lastSeq <= 2147483645, "room_full");
      const ordered = [
        { accountId: ctx.peer, deviceId: peerCommit.device_id,
          clientId: peerCommit.client_id,
          envelope: peerCommit.envelope },
        { accountId: principal.accountId,
          deviceId: principal.deviceId,
          clientId: input.clientId, envelope: input.envelope },
      ];
      const events = [];
      for (const [i, entry] of ordered.entries()) {
        const event = await one(db,
          `INSERT INTO orbit_events
             (room_id, seq, id, sender, device_id, client_id,
              revision, envelope, reply, kind, target,
              reaction, reaction_active)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,NULL,'message',NULL,
             NULL,NULL)
           RETURNING id, seq`,
          [input.room, ctx.lastSeq + 1 + i, randomUUID(),
           entry.accountId, entry.deviceId, entry.clientId,
           round.revision, entry.envelope]);
        events.push({ id: event.id, seq: event.seq,
          sender: entry.accountId, clientId: entry.clientId });
      }
      await db.query(
        "UPDATE orbit_rooms SET last_seq=$2 WHERE id=$1",
        [input.room, ctx.lastSeq + 2]);
      await db.query(
        "DELETE FROM orbit_blind_commits WHERE round_id=$1",
        [round.id]);
      const byRole = (r) => events.find((e) =>
        e.sender === (r === "initiator" ? round.initiator
          : round.peer));
      const updated = await one(db,
        `UPDATE orbit_blind_rounds SET state='revealed',
           terminal_at=$2,
           initiator_event_id=$3, initiator_seq=$4,
           initiator_commit_client_id=$5,
           peer_event_id=$6, peer_seq=$7,
           peer_commit_client_id=$8
         WHERE id=$1 AND state='composing' RETURNING id`,
        [round.id, new Date(now),
         byRole("initiator").id, byRole("initiator").seq,
         byRole("initiator").clientId,
         byRole("peer").id, byRole("peer").seq,
         byRole("peer").clientId]);
      // A racing cleanup discard won: roll everything back
      // (events included) rather than reveal into a dead
      // round.
      check(updated, "unavailable");
      return { room: input.room, round: round.id,
        state: "revealed", duplicate: false, events };
    });
  }

  // {room} -> {room, revoked}. Instant, unilateral,
  // idempotent, account-wide (any device may end consent).
  // Membership is deliberately not required for a
  // participant; a non-participant discards nothing and
  // learns nothing.
  async function revoke(access, data) {
    const input = exact(data, ["room"]);
    check(uuid(input.room));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      await lock(db, input.room);
      const now = nowMs();
      const round = await latestRound(db, input.room);
      if (!round || !["pending", "composing"].includes(round.state) ||
          !roleOf(round, principal))
        return { room: input.room, revoked: false };
      await discard(db, round, now);
      return { room: input.room, revoked: true };
    });
  }

  return { open, state, commit, revoke };
}
