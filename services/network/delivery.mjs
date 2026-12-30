// Internal, isolated delivery core. The caller MUST verify the account session
// and device before constructing the principal. No listener, public routes,
// identity enrolment, encryption implementation or real user data in this slice.
import { randomUUID } from "node:crypto";

const uuid = v => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const number = (v, min = 0, max = 2147483647) =>
  Number.isInteger(v) && v >= min && v <= max;
const envelope = v => typeof v === "string" && v.length > 0 && v.length <= 16384 &&
  /^[A-Za-z0-9_-]+$/.test(v) && Buffer.from(v, "base64url").toString("base64url") === v;

export class NetworkFailure extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const check = (condition, code = "invalid_request") => {
  if (!condition) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const selectEvent = `id, room_id AS room, seq, sender,
    device_id AS "deviceId", client_id AS "clientId", revision AS rev,
    envelope, reply, kind, target, reaction,
    reaction_active AS "reactionActive", created_at AS at`;
// B40-B IQ-09/F14 live reactions: closed enum frozen here per
// contract (names, not emoji codepoints, so BN/EN labels and
// TalkBack text are stable). Adding a reaction is a contract
// change: enum + migration CHECK + BN/EN labels together.
export const REACTIONS = Object.freeze(
  ["heart", "laugh", "wow", "sad", "thanks"]);
// Non-reaction events keep their exact pre-F14 wire shape:
// reaction/reactionActive appear only on kind "reaction".
const present = (event) => {
  if (event && event.kind !== "reaction") {
    const { reaction, reactionActive, ...rest } = event;
    return rest;
  }
  return event;
};
const fields = (data, required, optional = []) => {
  check(data && typeof data === "object" && !Array.isArray(data) &&
    required.every(k => Object.hasOwn(data, k)) &&
    Object.keys(data).every(k => required.includes(k) || optional.includes(k)));
};
// B52-A BA52-2: append-path input reads (fields, destructure,
// envelope) had no snapshot guard, so a throwing getter
// escaped raw or with a caller-chosen fake {code} instead of
// pinned invalid_request (blind BA52-1 / BA51-2 parity).
// Only genuine NetworkFailure propagates.
const snapInput = (read) => {
  try { return read(); }
  catch (e) {
    if (e instanceof NetworkFailure) throw e;
    check(false);
  }
};

export function delivery(database, resolve = async (_db, principal) => principal,
  options = {}) {
  // B55-C: options were destructured in the signature (a
  // throwing digestEnabled getter crashed construction raw,
  // verified) and database.transaction/resolve were re-read
  // per op, so swapping transaction after wiring retargeted
  // append/sync/history/read/remove (verified EVIL; sessions
  // passes a frozen facade, direct construction must pin too
  // -- attachments/calls parity). Snapshot the option exactly
  // once (unreadable/shapeless = digest off, never raw) and
  // pin transaction (intrinsic bind) + resolve; shapeless
  // wiring refuses pinned instead of crashing raw.
  let digestEnabled = false;
  try {
    if (options && typeof options === "object" &&
        !Array.isArray(options))
      digestEnabled = options.digestEnabled === true;
  } catch { digestEnabled = false; }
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
    check(pinnedTx !== null, "unavailable");
    check(resolveFn !== null, "sign_in");
    return pinnedTx(fn);
  };
  // B18-B AN3: received blocks are unbounded (AB2 caps only
  // issued), and sync/history loaded the account's whole
  // block set per page to hide heart/unheart from blocked
  // senders. Only senders on this page can be hidden; scope
  // the load to them (<= page limit).
  async function blockedAmong(db, accountId, events) {
    const senders = [...new Set(events
      .filter((e) => e.kind === "heart" || e.kind === "unheart" ||
        e.kind === "reaction" || e.kind === "interactive_result")
      .map((e) => e.sender))];
    if (!senders.length) return new Set();
    const { rows } = await db.query(
      `SELECT CASE WHEN actor=$1 THEN target ELSE actor END AS other
       FROM orbit_blocks
       WHERE (actor=$1 AND target=ANY($2::uuid[]))
          OR (target=$1 AND actor=ANY($2::uuid[]))`,
      [accountId, senders]);
    return new Set(rows.map((r) => r.other));
  }
  // B48-B F11: one shared redaction mapper for sync, history
  // and history_jump -- parity by construction, never a copy.
  // Join-floor targets, compacted envelopes and blocked-sender
  // heart/unheart/reaction events become hidden stubs that
  // preserve seq continuity; pre-join reply ids are nulled.
  async function presentPage(db, accountId, floor, rows) {
    const blockedSet = await blockedAmong(db, accountId, rows);
    return rows.map(({target_seq, reply_seq, ...event}) => {
      if (target_seq !== null && target_seq <= floor)
        return {room: event.room, seq: event.seq, rev: event.rev, kind: "hidden"};
      if (event.envelope === null)
        return {room: event.room, seq: event.seq, rev: event.rev, kind: "hidden"};
      if ((event.kind === "heart" || event.kind === "unheart" ||
           event.kind === "reaction" ||
           event.kind === "interactive_result") &&
          blockedSet.has(event.sender))
        return {room: event.room, seq: event.seq, rev: event.rev, kind: "hidden"};
      if (reply_seq !== null && reply_seq <= floor) event.reply = null;
      return present(event);
    });
  }
  async function authorize(db, rawPrincipal, room, write = false) {
    // B49-A BA49-3: snapshot the principal once -- a flipping
    // accountId getter must not pass the device check as one
    // account and then take another's membership/floor (a
    // pre-join leak in history_jump). Callers use the
    // returned snapshot for every later read/write.
    let principal;
    try {
      principal = { accountId: rawPrincipal?.accountId,
        deviceId: rawPrincipal?.deviceId };
    } catch { principal = {}; }
    check(uuid(principal.accountId) && uuid(principal.deviceId), "sign_in");
    check(uuid(room));
    const device = await one(db, `SELECT id FROM orbit_devices
      WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL FOR SHARE`,
      [principal.deviceId, principal.accountId]);
    check(device, "sign_in");
    // B1 (REV-03 review): membership pre-check BEFORE the room lock
    // so a non-member/removed member who knows the room UUID cannot
    // queue on FOR UPDATE ahead of legitimate sends. The pre-check
    // is only a fast reject; membership is re-verified after the
    // lock, which remains the authoritative check.
    const pre = await one(db, `SELECT 1 FROM orbit_members
      WHERE room_id=$1 AND account_id=$2 AND active`, [room, principal.accountId]);
    check(pre, "unavailable");
    const r = await one(db, `SELECT * FROM orbit_rooms
      WHERE id=$1 AND NOT closed ${write ? "FOR UPDATE" : "FOR SHARE"}`, [room]);
    check(r, "unavailable");
    const member = await one(db, `SELECT joined_after FROM orbit_members
      WHERE room_id=$1 AND account_id=$2 AND active`, [room, principal.accountId]);
    check(member, "unavailable");
    return { r, member, principal };
  }

  async function send(credentials, data) {
    return append(credentials, data, "message");
  }

  async function edit(credentials, data) {
    return append(credentials, data, "edit");
  }

  async function deleteMessage(credentials, data) {
    return append(credentials, data, "delete");
  }

  async function heart(credentials, data) {
    const {active,packet} = snapInput(() => {
      fields(data, ["room","rev","clientId","target","active"]);
      const {active,...packet}=data;
      return {active,packet};
    });
    check(typeof active==="boolean");
    return append(credentials,packet,active ? "heart" : "unheart");
  }

  // B40-B F14 reaction_set (flag f14_reactions, default OFF;
  // rpc gates it, this service never widens it). Exact fields
  // {room, rev, clientId, target, reaction, active}; reaction
  // is the closed REACTIONS enum, never free text/emoji. One
  // active reaction per account per target: setting another
  // replaces it in the seq fold, active:false removes the
  // current one, active:false for a non-current reaction is a
  // no-op returning the latest state event (pinned in tests,
  // never removes a different reaction). Legacy heart/unheart
  // fold as reaction "heart" in the same state machine, so the
  // two ops converge instead of double-counting. Reaction
  // choice is server-readable plaintext metadata until P02.
  async function reactionSet(credentials, data) {
    const {reaction,active,packet} = snapInput(() => {
      fields(data,
        ["room","rev","clientId","target","reaction","active"]);
      const {reaction,active,...packet}=data;
      return {reaction,active,packet};
    });
    check(REACTIONS.includes(reaction) && typeof active==="boolean");
    return append(credentials,packet,"reaction",{reaction,active});
  }

  // B51-B F19 interactive messages (flag f19_interactive,
  // default OFF; rpc gates sending/responding, receiving
  // via sync/history works flag-off so rollback never
  // blanks history). The versioned payload {v, kind,
  // fallback, ...} lives INSIDE the opaque envelope: the
  // server never parses, validates or executes it (no
  // server-interpreted payload path for P02 to un-build),
  // unknown v/kind rendering is the client's fallback card.
  // Lab envelopes are server-readable base64 plaintext
  // until P02 moves the payload inside the MLS envelope.
  // One result per account per interactive target in v1
  // (no kind allows change, pinned in tests).
  async function interactiveSend(credentials, data) {
    return append(credentials, data, "interactive");
  }

  async function interactiveRespond(credentials, data) {
    return append(credentials, data, "interactive_result");
  }

  async function append(credentials, data, kind, reactionState = null) {
    const { room, rev, clientId, reply, target, packet } =
      snapInput(() => {
        if (kind === "message" || kind === "interactive") {
          fields(data, ["room", "rev", "clientId", "envelope"],
            ["reply"]);
        } else if (kind === "edit" ||
            kind === "interactive_result") {
          fields(data,
            ["room", "rev", "clientId", "envelope", "target"]);
        } else {
          fields(data, ["room", "rev", "clientId", "target"]);
        }
        const { room, rev, clientId, reply = null,
          target = null } = data;
        // Markers are synthetic metadata. Never accept user
        // content on these operations.
        const marker = {delete:"dGVsZXRlZA",heart:"aGVhcnQ",
          unheart:"dW5oZWFydA"};
        const packet = kind === "reaction"
          ? (reactionState.active ? "cmVhY3Rpb24" : "dW5yZWFjdGlvbg")
          : marker[kind] ?? data.envelope;
        return { room, rev, clientId, reply, target, packet };
      });
    check(number(rev, 1) && uuid(clientId) && envelope(packet) &&
      (reply === null || uuid(reply)) &&
      (kind === "message" || kind === "interactive"
        ? target === null : uuid(target)));
    return transact(async db => {
      const rawPrincipal = await resolveFn(db, credentials);
      const { r, member, principal } =
        await authorize(db, rawPrincipal, room, true);
      // B-F1: idempotent replay is resolved BEFORE revision and
      // MLS-suspension checks. A send whose response was lost, then
      // retried after a roster change, must return duplicate:true
      // for the original event instead of roster_changed (which
      // pushed clients to mint a new clientId and duplicate).
      // Membership + join floor are already verified by authorize.
      const key = [principal.accountId, clientId];
      const prior = () => one(db, `SELECT ${selectEvent} FROM orbit_events
        WHERE sender=$1 AND client_id=$2`, key);
      const replay = event => {
        check(event.room === room &&
          event.deviceId === principal.deviceId && event.envelope === packet &&
          event.reply === reply && event.kind === kind &&
          event.target === target && event.seq > member.joined_after &&
          // F14: the marker encodes only active, so an exact
          // replay must also match the reaction choice; reusing
          // a clientId for a different reaction (or across the
          // heart/reaction_set ops) is id_conflict, never a
          // silent state change.
          (event.reaction ?? null) === (reactionState?.reaction ?? null) &&
          (event.reactionActive ?? null) ===
            (reactionState?.active ?? null), "id_conflict");
        return { event: present(event), duplicate: true };
      };
      const existing = await prior();
      if (existing) {
        // Replay is only for a revision the client could have seen:
        // the original rev (lost response, roster moved since) or
        // the current rev. A future/bogus rev is a protocol error,
        // not a retry — fail closed. (CI Dart contract exercise
        // asserts roster_changed for rev 9 on a rev-1 room; B-F1
        // replay-before-check initially broke that in both jobs.)
        check(rev <= r.revision, "roster_changed");
        return replay(existing);
      }
      check(r.revision === rev, "roster_changed");
      // Fail closed while an MLS group for this room is suspended
      // (e.g. device revoked, rekey pending): no new message/edit
      // envelopes until the rekey commit clears suspension. Deletes
      // and reactions remain allowed. Rooms without MLS state are
      // unaffected (lab/synthetic path; CP02 gate still applies).
      if (kind === "message" || kind === "edit" ||
          kind === "interactive" ||
          kind === "interactive_result") {
        const mls = await one(db,
          "SELECT suspended FROM orbit_mls_groups WHERE room_id=$1", [room]);
        check(!mls?.suspended, "unavailable");
      }
      if (reply !== null) {
        check(await one(db, "SELECT id FROM orbit_events WHERE room_id=$1 AND id=$2 AND seq>$3 AND kind IN ('message','interactive') AND NOT EXISTS (SELECT 1 FROM orbit_events d WHERE d.room_id=$1 AND d.target=$2 AND d.kind='delete')",
          [room, reply, member.joined_after]), "bad_reply");
      }
      if (kind !== "message" && kind !== "interactive") {
        // Any active member may react/respond to a visible
        // message. Only its original author may edit or
        // delete it. F19: interactive is message-like for
        // heart/reaction/delete/reply, edit stays
        // message-only (payload integrity), and a result
        // targets an interactive event only.
        const original = await one(db,
          "SELECT sender,kind FROM orbit_events WHERE room_id=$1 AND id=$2 AND seq>$3",
          [room, target, member.joined_after]);
        check(original && (kind === "interactive_result"
          ? original.kind === "interactive"
          : kind === "edit" ? original.kind === "message"
          : ["message", "interactive"].includes(original.kind)),
          "unavailable");
        if (kind === "edit" || kind === "delete")
          check(original.sender === principal.accountId, "unavailable");
        {
          const deleted = await one(db,
            "SELECT id FROM orbit_events WHERE room_id=$1 AND target=$2 AND kind='delete'",
            [room, target]);
          check(!deleted, "unavailable");
        }
        // B6-B AB3: heart/unheart had no state check, so every
        // fresh clientId appended another reaction event
        // (verified seq 2,3,4 for three identical hearts) --
        // unbounded event/seq growth at heart's 120/min and
        // sync pages full of duplicate reactions. The room
        // FOR UPDATE lock above serializes appends, so the
        // latest reaction state is exact: a repeat of the
        // current state returns that event as duplicate
        // instead of appending. Only within the join floor:
        // after a rejoin the old reaction is below the floor
        // and a fresh one must append to be visible. A first
        // unheart with no prior heart still appends once
        // (there is no event to return); repeats dedupe.
        // B9-B AE5: edit had no state check (the AB3 heart
        // mirror): every fresh clientId re-appended the
        // identical edit (verified seq 2,3,4), unbounded
        // event/seq growth at edit's 60/min and sync pages of
        // duplicate edits. The room FOR UPDATE lock serializes
        // appends, so the latest edit is exact: repeating the
        // current envelope returns it as duplicate. Editing
        // back to an older envelope still appends (it differs
        // from the latest). Only within the join floor, like
        // hearts: after a rejoin the old edit is invisible.
        if (kind === "edit") {
          const latest = await one(db, `SELECT ${selectEvent}
            FROM orbit_events WHERE room_id=$1 AND target=$2
              AND sender=$3 AND kind='edit'
            ORDER BY seq DESC LIMIT 1`,
            [room, target, principal.accountId]);
          if (latest && latest.envelope === packet &&
              latest.seq > member.joined_after)
            return { event: present(latest), duplicate: true };
        }
        if (kind === "interactive_result") {
          // B51-B F19: one result per account per target.
          // Repeating the same answer under a fresh
          // clientId returns the existing result (AB3
          // growth guard parity); a changed answer is
          // id_conflict, never a silent overwrite. Only
          // within the join floor, like hearts.
          const latest = await one(db, `SELECT ${selectEvent}
            FROM orbit_events WHERE room_id=$1 AND target=$2
              AND sender=$3 AND kind='interactive_result'
            ORDER BY seq DESC LIMIT 1`,
            [room, target, principal.accountId]);
          if (latest && latest.seq > member.joined_after) {
            check(latest.envelope === packet, "id_conflict");
            return { event: present(latest), duplicate: true };
          }
        }
        if (kind === "heart" || kind === "unheart" ||
            kind === "reaction") {
          // B40-B F14: heart/unheart and reaction events are
          // one state machine per (sender, target): heart folds
          // as {heart,true}, unheart as {heart,false}. A
          // request that would not change the folded state
          // returns the latest state event as duplicate instead
          // of appending (AB3 growth guard, widened): repeat of
          // the current reaction, removal while already
          // inactive, and removal naming a non-current reaction
          // (no-op, never clears a different reaction). A
          // first removal with no prior state still appends
          // once (heart parity: there is no event to return).
          const desired = kind === "reaction" ? reactionState
            : { reaction: "heart", active: kind === "heart" };
          const latest = await one(db, `SELECT ${selectEvent}
            FROM orbit_events WHERE room_id=$1 AND target=$2
              AND sender=$3
              AND kind IN ('heart','unheart','reaction')
            ORDER BY seq DESC LIMIT 1`,
            [room, target, principal.accountId]);
          if (latest && latest.seq > member.joined_after) {
            const current = latest.kind === "reaction"
              ? { reaction: latest.reaction,
                  active: latest.reactionActive }
              : { reaction: "heart",
                  active: latest.kind === "heart" };
            const noop = desired.active === false
              ? (!current.active ||
                 desired.reaction !== current.reaction)
              : (current.active &&
                 desired.reaction === current.reaction);
            if (noop) return { event: present(latest), duplicate: true };
          }
        }
      }
      check(r.last_seq < 2147483647, "room_full");
      const seq = r.last_seq + 1;
      const event = await one(db, `INSERT INTO orbit_events(
        room_id,seq,id,sender,device_id,client_id,revision,envelope,reply,kind,target,reaction,reaction_active)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        ON CONFLICT(sender,client_id) DO NOTHING RETURNING ${selectEvent}`,
        [room,seq,randomUUID(),principal.accountId,principal.deviceId,clientId,rev,packet,reply,kind,target,
         reactionState?.reaction ?? null, reactionState?.active ?? null]);
      // Cross-room requests with the same ID can race. ON CONFLICT waits
      // for the winning transaction. Never increment the losing room cursor.
      if (!event) {
        const winner = await prior();
        check(winner, "id_conflict");
        return replay(winner);
      }
      await db.query("UPDATE orbit_rooms SET last_seq=$2 WHERE id=$1", [room, seq]);
      return { event: present(event), duplicate: false };
    });
  }

  async function sync(credentials, data) {
    // B55-C: fields/destructure had no snapshot guard here
    // (append parity B52-A): a throwing getter escaped raw.
    const { room, after = 0, limit = 50 } = snapInput(() => {
      fields(data, ["room"], ["after", "limit"]);
      return { room: data.room, after: data.after,
        limit: data.limit };
    });
    check(number(after) && number(limit, 1, 100));
    return transact(async db => {
      const rawPrincipal = await resolveFn(db, credentials);
      const { r, member, principal } =
        await authorize(db, rawPrincipal, room);
      check(after <= r.last_seq, "cursor_ahead");
      const floor = member.joined_after, start = Math.max(after, floor);
      const { rows } = await db.query(`SELECT ${selectEvent},
        (SELECT original.seq FROM orbit_events original WHERE original.room_id=e.room_id AND original.id=e.target) AS target_seq,
        (SELECT original.seq FROM orbit_events original WHERE original.room_id=e.room_id AND original.id=e.reply) AS reply_seq
        FROM orbit_events e WHERE room_id=$1 AND seq>$2 ORDER BY seq LIMIT $3`,
        [room, start, limit]);
      // An edit may be newer than the join floor while its original is not.
      // Preserve sequence continuity without leaking old content or target IDs.
      // B-F3: block means hide. Receipts from blocked pairs and
      // heart/unheart events from a blocked sender are not served
      // to the other party in a shared group (presence/inbox
      // already hide blocked pairs; sync previously leaked read
      // progress and reactions live).
      const events = await presentPage(
        db, principal.accountId, floor, rows);
      const next = events.at(-1)?.seq ?? start;
      // Include current read progress even when no new event was sent.
      // Hide pre-join reads and never jump past this page.
      const {rows:receipts}=await db.query(`SELECT x.account_id AS "accountId",
          LEAST(x.through,$3::int) AS through
        FROM orbit_receipts x JOIN orbit_members m USING(room_id,account_id)
        LEFT JOIN orbit_chat_prefs p ON p.account_id=x.account_id AND p.room_id=x.room_id
        WHERE x.room_id=$1 AND m.active AND COALESCE(p.read_receipts,true)
          AND LEAST(x.through,$3::int)>GREATEST($2::int,m.joined_after)
          AND NOT EXISTS (SELECT 1 FROM orbit_blocks bl
            WHERE (bl.actor=$4 AND bl.target=x.account_id)
               OR (bl.target=$4 AND bl.actor=x.account_id))
        ORDER BY x.account_id`, [room,floor,next,principal.accountId]);
      return { rev: r.revision, floor, events, next, receipts, more: next < r.last_seq };
    });
  }

  async function read(credentials, data) {
    const { room, rev, through } = snapInput(() => {
      fields(data, ["room", "rev", "through"]);
      return { room: data.room, rev: data.rev,
        through: data.through };
    });
    check(number(rev,1) && number(through,1));
    return transact(async db => {
      const rawPrincipal = await resolveFn(db, credentials);
      const { r, member, principal } =
        await authorize(db, rawPrincipal, room, true);
      // B15-B AK6: read was not desired-state -- an exact
      // lost-response retry arriving after a roster change
      // failed roster_changed although the cursor was already
      // recorded (the B-F1 send-replay mirror). A through at
      // or below the stored private cursor replays unchanged,
      // but only when nothing would be published by running
      // the full path: receipts disabled, or the published
      // receipt already covers it. A future/bogus rev is a
      // protocol error, not a retry (B-F1 guard), and an
      // advancing read keeps every check below.
      if (rev <= r.revision) {
        const stored = await one(db,
          `SELECT pr.through AS private_through,
                  rc.through AS receipt_through,
                  p.read_receipts
           FROM orbit_private_reads pr
           LEFT JOIN orbit_receipts rc ON rc.room_id=pr.room_id
             AND rc.account_id=pr.account_id
           LEFT JOIN orbit_chat_prefs p ON p.room_id=pr.room_id
             AND p.account_id=pr.account_id
           WHERE pr.room_id=$1 AND pr.account_id=$2`,
          [room, principal.accountId]);
        if (stored && stored.private_through >= through &&
            ((stored.read_receipts === false) ||
             (stored.receipt_through ?? 0) >= through))
          return { through: stored.private_through };
      }
      check(r.revision === rev, "roster_changed");
      check(through > member.joined_after && through <= r.last_seq);
      const pref = await one(db, `SELECT read_receipts FROM orbit_chat_prefs
        WHERE account_id=$1 AND room_id=$2`, [principal.accountId, room]);
      const personal = await one(db, `INSERT INTO orbit_private_reads(room_id,account_id,through)
        VALUES($1,$2,$3) ON CONFLICT(room_id,account_id)
        DO UPDATE SET through=GREATEST(orbit_private_reads.through,EXCLUDED.through)
        RETURNING through`, [room, principal.accountId, through]);
      if (pref && !pref.read_receipts) return personal;
      // Publish only the explicitly acknowledged progress, not a later
      // private cursor recorded during a disabled-receipts interval.
      await one(db, `INSERT INTO orbit_receipts(room_id,account_id,through)
        VALUES($1,$2,$3) ON CONFLICT(room_id,account_id)
        DO UPDATE SET through=GREATEST(orbit_receipts.through,EXCLUDED.through)
        RETURNING through`, [room, principal.accountId, through]);
      return personal;
    });
  }

  async function remove(credentials, data) {
    const { room, rev, member } = snapInput(() => {
      fields(data, ["room", "rev", "member"]);
      return { room: data.room, rev: data.rev,
        member: data.member };
    });
    check(number(rev,1) && uuid(member));
    return transact(async db => {
      const rawPrincipal = await resolveFn(db, credentials);
      let principal;
      try {
        principal = { accountId: rawPrincipal?.accountId,
          deviceId: rawPrincipal?.deviceId };
      } catch { principal = {}; }
      // B16-B AL2: remove/leave was not desired-state -- an
      // exact lost-response retry could never succeed: the
      // removal itself bumped the revision (original rev ->
      // roster_changed), a refreshed rev hit the already-
      // inactive member row (unavailable), and a self-leave
      // retry failed authorize()'s active-membership check
      // outright, all indistinguishable from a refused removal
      // (the AI5 addMember mirror). Already-inactive is the
      // desired state: the owner, or the leaver themself, gets
      // the current {rev, closed} unchanged, no second bump.
      // Guards: device must be live (authorize's sign_in check,
      // replicated since authorize cannot run for a leaver),
      // group rooms only, never the owner, a future/bogus rev
      // is a protocol error not a retry (B-F1/AK6 guard), and
      // anyone else falls through to the existing checks and
      // errors exactly as before. The room row is locked
      // FOR UPDATE and the inactive state re-verified under
      // it, so a concurrent re-add cannot be replayed over;
      // the unlocked pre-read only decides whether to try, so
      // a non-member who knows the room UUID still cannot
      // queue on the room lock ahead of legitimate sends (B1).
      check(uuid(principal?.accountId) && uuid(principal?.deviceId),
        "sign_in");
      check(uuid(room));
      const prior = await one(db,
        `SELECT r.kind,r.owner,r.revision,r.closed,m.active
         FROM orbit_rooms r
         JOIN orbit_members m ON m.room_id=r.id AND m.account_id=$2
         WHERE r.id=$1`, [room, member]);
      if (prior && !prior.active && prior.kind === "group" &&
          member !== prior.owner &&
          (principal.accountId === prior.owner ||
           principal.accountId === member)) {
        const device = await one(db, `SELECT id FROM orbit_devices
          WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL FOR SHARE`,
          [principal.deviceId, principal.accountId]);
        check(device, "sign_in");
        const r = await one(db,
          "SELECT * FROM orbit_rooms WHERE id=$1 FOR UPDATE", [room]);
        const m = await one(db,
          `SELECT active FROM orbit_members
           WHERE room_id=$1 AND account_id=$2`, [room, member]);
        if (r && m && !m.active && r.kind === "group" &&
            member !== r.owner &&
            (principal.accountId === r.owner ||
             principal.accountId === member)) {
          check(rev <= r.revision, "roster_changed");
          return { rev: r.revision, closed: r.closed };
        }
      }
      const { r } = await authorize(db, principal, room, true);
      check(r.revision === rev, "roster_changed");
      check(r.kind === "group" && member !== r.owner &&
        (principal.accountId === r.owner || principal.accountId === member), "unavailable");
      const updated = await one(db, `UPDATE orbit_members SET active=false
        WHERE room_id=$1 AND account_id=$2 AND active RETURNING account_id`, [room, member]);
      check(updated, "unavailable");
      await db.query("DELETE FROM orbit_receipts WHERE room_id=$1 AND account_id=$2", [room,member]);
      const { n } = await one(db, "SELECT count(*)::int AS n FROM orbit_members WHERE room_id=$1 AND active", [room]);
      // B12-B AH5: removal (owner removes, or self-leave) never
      // touched MLS state -- the removed account's devices
      // stayed on the roster, the group stayed unsuspended and
      // append()'s suspension gate let remaining members keep
      // sending envelopes a removed roster device could still
      // decrypt once MLS is real (verified suspended=false,
      // no rekey queued; device revocation already queues
      // this via queueDeviceRevocation, member removal was
      // the missing mirror). Queue a device_removed rekey per
      // roster device and suspend, in the same transaction.
      // Only when the room stays open: a closing room's group
      // is unreachable and a pending rekey there would strand
      // forever (B4-B Z1). Lock order: room FOR UPDATE (held
      // by authorize) -> group -> roster rows, matching
      // queueDeviceRevocation's g-before-m order.
      if (n >= 2) {
        const group = await one(db,
          "SELECT room_id FROM orbit_mls_groups WHERE room_id=$1 FOR UPDATE",
          [room]);
        if (group) {
          const { rows: roster } = await db.query(
            `SELECT device_id FROM orbit_mls_members
             WHERE room_id=$1 AND account_id=$2
               AND removed_epoch IS NULL ORDER BY device_id FOR UPDATE`,
            [room, member]);
          for (const { device_id } of roster)
            await db.query(
              `INSERT INTO orbit_mls_rekey_queue(id,room_id,device_id,reason)
               VALUES($1,$2,$3,'device_removed')
               ON CONFLICT (room_id,device_id,reason)
                 WHERE status='pending' DO NOTHING`,
              [randomUUID(), room, device_id]);
          if (roster.length)
            await db.query(
              "UPDATE orbit_mls_groups SET suspended=true WHERE room_id=$1",
              [room]);
        }
      }
      // B2: a group that drops to 2 members stays open and readable
      // (close only below 2). Previously n<3 permanently destroyed
      // history/sync for the remaining pair when one trio member left.
      const closed = n < 2;
      // REV-08A: stamp closed_at (migration 030) on first close
      // only. authorize() already required NOT closed, and the
      // CASE keeps any pre-existing stamp and never clears it on
      // a stays-open removal, so the stamp is idempotent.
      const row = await one(db, `UPDATE orbit_rooms SET revision=revision+1,closed=$2,
          closed_at=CASE WHEN $2 AND closed_at IS NULL THEN now()
                         ELSE closed_at END
        WHERE id=$1 RETURNING revision AS rev,closed`, [room,closed]);
      // B44-B F30: member left/removed, same transaction;
      // already-inactive replay above writes none. Imported
      // lazily: since-left.mjs imports NetworkFailure from
      // here, so a top-level cycle would bind it uninitialised
      // depending on entry order.
      if (digestEnabled === true) {
        const { recordDigestChange } = await import("./since-left.mjs");
        await recordDigestChange(db, { room,
          actor: principal.accountId, subject: member,
          kind: "member_left", revision: row.rev });
      }
      return row;
    });
  }

  // MB14 backward history pagination. Same join-floor redaction as
  // sync, newest first, cursor is a seq (never a timestamp).
  async function history(credentials, data) {
    const { room, before = null, limit = 50 } = snapInput(() => {
      fields(data, ["room"], ["before", "limit"]);
      return { room: data.room, before: data.before,
        limit: data.limit };
    });
    check((before === null || number(before, 1)) && number(limit, 1, 100));
    return transact(async db => {
      const rawPrincipal = await resolveFn(db, credentials);
      const { r, member, principal } =
        await authorize(db, rawPrincipal, room);
      const floor = member.joined_after;
      const upper = before === null ? r.last_seq + 1 : before;
      check(upper <= r.last_seq + 1, "cursor_ahead");
      const { rows } = await db.query(`SELECT ${selectEvent},
        (SELECT original.seq FROM orbit_events original WHERE original.room_id=e.room_id AND original.id=e.target) AS target_seq,
        (SELECT original.seq FROM orbit_events original WHERE original.room_id=e.room_id AND original.id=e.reply) AS reply_seq
        FROM orbit_events e WHERE room_id=$1 AND seq>$2 AND seq<$3
        ORDER BY seq DESC LIMIT $4`, [room, floor, upper, limit + 1]);
      const more = rows.length > limit;
      const page = await presentPage(
        db, principal.accountId, floor, rows.slice(0, limit));
      return { rev: r.revision, floor, events: page,
        nextBefore: more ? page.at(-1).seq : null, more };
    });
  }


  // B48-B F11 Message Time Travel (flag p3_memory reuse,
  // synthetic-only, plus the core gate in flags.mjs; rpc gates
  // it, this service never widens it). {room, at} where at is
  // exactly one of {seq} (safe integer >=1) or {date}
  // (Asia/Dhaka calendar date YYYY-MM-DD, calendar round-trip,
  // no time-of-day in v1) -> {rev, floor, resolvedSeq, events,
  // next, more}: an ascending sync-shaped page (50, pinned;
  // no limit field in the contract shape) anchored at the
  // first visible seq at or after the target. Membership and
  // join floor are verified by authorize() BEFORE resolution,
  // in that order, and every resolution query is floor-scoped,
  // so a pre-join target resolves to the floor boundary
  // indistinguishable from "nothing before floor" and a
  // non-member/removed member/closed room is unavailable,
  // exactly as history. seq > last_seq+1 is cursor_ahead;
  // a future date (or seq == last_seq+1) is an empty page
  // with resolvedSeq null, never cursor_ahead (dates are not
  // cursors). Redaction is presentPage, shared with sync/
  // history. Creates no rows; migration 047 is index-only.
  // Envelopes are lab plaintext-labelled until P02, exactly
  // as history serves them; jump never widens that gate.
  async function historyJump(credentials, data) {
    const input = (() => {
      try {
        check(data && typeof data === "object" &&
          !Array.isArray(data));
        check(Object.keys(data).length === 2 &&
          Object.hasOwn(data, "room") &&
          Object.hasOwn(data, "at"));
        const at = data.at;
        check(at && typeof at === "object" && !Array.isArray(at));
        const keys = Object.keys(at);
        check(keys.length === 1 &&
          (keys[0] === "seq" || keys[0] === "date"));
        return { room: data.room,
          seq: keys[0] === "seq" ? at.seq : null,
          date: keys[0] === "date" ? at.date : null };
      } catch (e) {
        // B51-A BA51-2: only genuine NetworkFailure
        // propagates; a fake {code} getter is pinned
        // invalid_request, never caller-chosen.
        if (e instanceof NetworkFailure) throw e;
        check(false);
      }
    })();
    const { room } = input;
    let dateStart = null;
    if (input.seq !== null) {
      check(Number.isSafeInteger(input.seq) && input.seq >= 1);
    } else {
      check(typeof input.date === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(input.date));
      const [y, m, d] = input.date.split("-").map(Number);
      const probe = new Date(0);
      probe.setUTCFullYear(y, m - 1, d);
      probe.setUTCHours(0, 0, 0, 0);
      check(y >= 1 && probe.getUTCFullYear() === y &&
        probe.getUTCMonth() === m - 1 &&
        probe.getUTCDate() === d);
      // Dhaka midnight that date (UTC+6, no DST).
      dateStart = `${input.date}T00:00:00+06:00`;
    }
    return transact(async db => {
      const rawPrincipal = await resolveFn(db, credentials);
      const { r, member, principal } =
        await authorize(db, rawPrincipal, room);
      const floor = member.joined_after;
      let resolvedSeq = null;
      if (input.seq !== null) {
        check(input.seq <= r.last_seq + 1, "cursor_ahead");
        const start = Math.max(input.seq, floor + 1);
        if (start <= r.last_seq) {
          const row = await one(db,
            `SELECT min(seq) AS seq FROM orbit_events
             WHERE room_id=$1 AND seq>=$2`, [room, start]);
          resolvedSeq = row?.seq ?? null;
        }
      } else {
        // B49-A BA49-4: date resolution anchors at the first
        // VISIBLE (non-stub) event at/after the date. Hidden
        // stubs (compacted, blocked-sender reaction, pre-join
        // target) carry no timestamp in sync/history, so
        // resolving to one would let date binary-search
        // pinpoint its Dhaka date -- a metadata oracle the
        // stub exists to withhold. Seq jumps are unchanged:
        // the seq is already known from sync continuity.
        const row = await one(db,
          `SELECT min(e.seq) AS seq FROM orbit_events e
           WHERE e.room_id=$1 AND e.seq>$2
             AND e.created_at >= $3::timestamptz
             AND e.envelope IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM orbit_events original
               WHERE original.room_id=e.room_id
                 AND original.id=e.target AND original.seq<=$2)
             AND NOT (e.kind IN
               ('heart','unheart','reaction','interactive_result')
               AND EXISTS (SELECT 1 FROM orbit_blocks bl
                 WHERE (bl.actor=$4 AND bl.target=e.sender)
                    OR (bl.target=$4 AND bl.actor=e.sender)))`,
          [room, floor, dateStart, principal.accountId]);
        resolvedSeq = row?.seq ?? null;
      }
      if (resolvedSeq === null)
        return { rev: r.revision, floor, resolvedSeq: null,
          events: [], next: r.last_seq, more: false };
      const { rows } = await db.query(`SELECT ${selectEvent},
        (SELECT original.seq FROM orbit_events original WHERE original.room_id=e.room_id AND original.id=e.target) AS target_seq,
        (SELECT original.seq FROM orbit_events original WHERE original.room_id=e.room_id AND original.id=e.reply) AS reply_seq
        FROM orbit_events e WHERE room_id=$1 AND seq>=$2
        ORDER BY seq LIMIT $3`, [room, resolvedSeq, 51]);
      const more = rows.length > 50;
      const events = await presentPage(
        db, principal.accountId, floor, rows.slice(0, 50));
      return { rev: r.revision, floor, resolvedSeq, events,
        next: events.at(-1)?.seq ?? resolvedSeq - 1, more };
    });
  }

  return { send, edit, delete: deleteMessage, heart, reactionSet,
    interactiveSend, interactiveRespond,
    sync, history, historyJump, read, remove };
}
