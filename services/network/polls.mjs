// Isolated B05 prototype. Polls retire on roster revision changes until a
// reviewed per-member history policy exists. No production plaintext polls.
import { randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";
import { syncMeetupReminders } from "./reminders.mjs";
import { recordDigestChange } from "./since-left.mjs";
const uuid = v => typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const check = (v, code = "invalid_request") => {if (!v) throw new NetworkFailure(code);};
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const exact = (v, required, optional = []) => {
  check(v && typeof v === "object" && !Array.isArray(v) &&
    required.every(k => Object.hasOwn(v, k)) &&
    Object.keys(v).every(k => required.includes(k) || optional.includes(k)));
};
// B-F5: reject control and bidi/format (Cf) characters so poll
// text cannot spoof direction or hide content (U+202E etc.).
const text = (v, max) => typeof v === "string" && v.trim().length > 0 &&
  [...v].length <= max && v.isWellFormed() &&
  !/[\u0000-\u001f\u007f\p{Cf}]/u.test(v);
// B1-A: remindersEnabled exact-true only (see meetups.mjs).
export function polls(database, resolve, clock = Date.now,
  options = {}) {
  // B57-C: options were destructured in the signature,
  // so a throwing getter / null crashed construction
  // raw. Snapshot each field exactly once; unreadable
  // or shapeless options keep every feature off.
  let remindersEnabled = false;
  let digestEnabled = false;
  try {
    if (options && typeof options === "object" &&
        !Array.isArray(options)) {
      remindersEnabled = options.remindersEnabled === true;
      digestEnabled = options.digestEnabled === true;
    }
  } catch {
    remindersEnabled = false;
    digestEnabled = false;
  }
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
    check(pinnedTx !== null, "unavailable");
    check(resolveFn !== null, "sign_in");
    return pinnedTx(fn);
  };
  // B57-C: a throwing / non-function clock crashed ops
  // raw; normalize to NaN so the existing finite-clock
  // guards fail closed.
  const clockFn = () => {
    try { return typeof clock === "function" ? clock() : NaN; }
    catch { return NaN; }
  };
  // B6-B AB6: polls was a broken-clock fail-open -- with a NaN
  // clock, closed() compared closes_at <= NaN (false), so an
  // expired poll read as open and accepted votes (verified),
  // and close() would stamp an Invalid Date. Fail closed
  // like the sibling services.
  const nowMs = () => {
    const now = clockFn();
    check(Number.isFinite(now), "unavailable");
    return now;
  };
  async function room(db, principal, id) {
    // Shared room lock serializes membership removal/closure with poll access.
    const r = await one(db, "SELECT * FROM orbit_rooms WHERE id=$1 AND kind='group' AND NOT closed FOR SHARE", [id]);
    check(r, "unavailable");
    check(await one(db, "SELECT 1 FROM orbit_members WHERE room_id=$1 AND account_id=$2 AND active", [id, principal.accountId]), "unavailable");
    return r;
  }
  // B10-B AF1: closesAt is capped at create to now+90 d, but a
  // poll created while the clock was stepped forward kept a
  // far-future closes_at after correction and stayed open /
  // votable (and burned a live-cap slot) for years (verified
  // +10 y). Remaining life beyond the whole 90 d cap (+60 s
  // skew) is a broken clock: the poll reads closed, votes are
  // refused, and it no longer counts toward the live cap.
  // Convert additionally refuses such a poll below, so votes
  // cast pre-fix cannot mint a meetup from a future poll.
  const MAX_POLL_MS = 90 * 86400_000 + 60_000;
  const futureDated = poll => poll.closes_at !== null &&
    +poll.closes_at - clockFn() > MAX_POLL_MS;
  const closed = poll => poll.closed_at !== null ||
    (poll.closes_at !== null &&
      (+poll.closes_at <= clockFn() || futureDated(poll)));
  async function results(db, poll, principal = null) {
    const {rows} = await db.query("SELECT option_index, count(*)::int AS n FROM orbit_poll_votes WHERE poll_id=$1 GROUP BY option_index", [poll.id]);
    const options = poll.options ?? [];
    const counts = options.map(() => 0);
    for (const r of rows) if (r.option_index < counts.length) counts[r.option_index] = r.n;
    // B-F5: return the caller's own vote so clients need not guess.
    let myVote = null;
    if (principal) {
      const mine = await one(db,
        "SELECT option_index FROM orbit_poll_votes WHERE poll_id=$1 AND account_id=$2",
        [poll.id, principal.accountId]);
      myVote = mine?.option_index ?? null;
    }
    return {id: poll.id, room: poll.room_id, rev: poll.revision, question: poll.question,
      options, counts, myVote, closed: closed(poll), closesAt: poll.closes_at};
  }
  async function create(credentials, data) {
    exact(data, ["poll", "room", "rev", "question", "options"], ["closesAt"]);
    check(uuid(data.poll) && uuid(data.room) && Number.isInteger(data.rev) && data.rev > 0 &&
      text(data.question, 300) && Array.isArray(data.options) && data.options.length >= 2 &&
      data.options.length <= 8 && data.options.every(o => text(o, 80)));
    // B30-B AZ1: options were NFC-normalized but the question
    // was not, so a retry in the other normalization form
    // id_conflicted against its own stored poll.
    const question = data.question.trim().normalize("NFC"), options = data.options.map(o => o.trim().normalize("NFC"));
    check(new Set(options.map(o => o.toLowerCase())).size === options.length);
    const deadline = data.closesAt ?? null;
    const now = nowMs();
    check(deadline === null || (Number.isSafeInteger(deadline) && deadline <= now + 90*86400_000));
    const closesAt = deadline === null ? null : new Date(deadline);
    return transact(async db => {
      const principal = await resolveFn(db, credentials);
      const r = await room(db, principal, data.room);
      // B16-B AL6: create was not desired-state across a roster
      // move -- the revision check ran before the poll-id
      // lookup, so an exact lost-response retry after a roster
      // bump failed roster_changed although the poll was
      // stored, pushing clients to mint a new poll UUID and
      // duplicate the poll (meetup create already replays
      // this way). An existing poll matching every field
      // exactly (creator included, so only its author can
      // replay it) returns its stored results; same id with
      // anything different is id_conflict. A genuinely new
      // poll keeps the revision check below.
      let poll = await one(db, "SELECT * FROM orbit_polls WHERE id=$1 FOR SHARE", [data.poll]);
      if (poll) {
        check(poll.room_id===data.room && poll.creator===principal.accountId &&
          poll.revision===data.rev && poll.question?.normalize("NFC")===question && JSON.stringify(poll.options)===JSON.stringify(options) &&
          (poll.closes_at === null ? null : +poll.closes_at) === deadline, "id_conflict");
        return results(db,poll,principal);
      }
      check(r.revision === data.rev, "roster_changed");
      // A stable client-generated poll UUID makes create retries idempotent.
      if (!poll) {
        // REV-07A: serialize creators per room so the live-cap
        // count below cannot TOCTOU past 100 (two creators both
        // counting 99 and both inserting). Advisory namespace
        // 246187108 is new (101 migrate, 102 graph, 103
        // account-device, 104 identity, 105 thumbprint, 106 device
        // activity, 107 scheduled); keyed by room id. Lock order:
        // session/device FOR SHARE (resolve) -> room FOR SHARE ->
        // 108 -> poll row. Only poll create takes 108 and it never
        // needs the room row FOR UPDATE, so a room writer waiting
        // on creators' SHARE locks cannot form a cycle: the 108
        // holder always progresses and commits. Idempotent retries
        // of an existing poll skip 108 entirely (checked above).
        // hashtext collisions only add harmless serialization.
        await db.query("SELECT pg_advisory_xact_lock(246187108, hashtext($1))",
          [data.room]);
        // A concurrent creator of this same UUID may have committed
        // while we waited on 108; re-check before counting so the
        // retry stays idempotent instead of hitting the cap.
        poll = await one(db, "SELECT * FROM orbit_polls WHERE id=$1 FOR SHARE", [data.poll]);
      }
      if (!poll) {
        // B-F5: bound live polls per room (plaintext retention is
        // capped by cleanup; creation cannot flood the room).
        // REV-07A: this count+insert now runs under the per-room
        // advisory lock above, so the 100 cap is exact.
        // B2-B W3: count only current-revision polls. Retired
        // (old-revision) polls are inaccessible and unclosable
        // (withPoll revision check), so counting them bricked
        // the room forever at 100 -- closes_at NULL never
        // expires and cleanup minimization keeps closed_at NULL.
        const { n } = await one(db,
          `SELECT count(*)::int AS n FROM orbit_polls
           WHERE room_id=$1 AND revision=$3 AND closed_at IS NULL
             AND (closes_at IS NULL OR
                  (closes_at>$2 AND closes_at<=$4))`,
          [data.room, new Date(now), data.rev,
           new Date(now + MAX_POLL_MS)]);
        check(n < 100, "rate_limited");
        check(deadline === null || deadline > now);
        poll = await one(db, `INSERT INTO orbit_polls(id,room_id,creator,question,options,closes_at,revision)
          VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING RETURNING *`,
          [data.poll,data.room,principal.accountId,question,JSON.stringify(options),closesAt,data.rev]);
        if (!poll) poll = await one(db, "SELECT * FROM orbit_polls WHERE id=$1 FOR SHARE", [data.poll]);
      }
      check(poll && poll.room_id===data.room && poll.creator===principal.accountId &&
        poll.revision===data.rev && poll.question?.normalize("NFC")===question && JSON.stringify(poll.options)===JSON.stringify(options) &&
        (poll.closes_at === null ? null : +poll.closes_at) === deadline, "id_conflict");
      return results(db,poll,principal);
    });
  }
  async function withPoll(credentials, data, mutating, work) {
    check(uuid(data.poll));
    nowMs(); // B6-B AB6: vote/close/get/convert fail closed
    return transact(async db => {
      const principal = await resolveFn(db, credentials);
      const ref = await one(db, "SELECT room_id FROM orbit_polls WHERE id=$1", [data.poll]);
      check(ref,"unavailable");
      const r = await room(db, principal, ref.room_id);
      const poll = await one(db, `SELECT * FROM orbit_polls WHERE id=$1 FOR ${mutating ? "UPDATE" : "SHARE"}`, [data.poll]);
      check(poll && poll.revision === r.revision, "unavailable");
      return work(db,poll,principal,r);
    });
  }
  async function vote(credentials,data) {
    exact(data,["poll","option"]);
    check(Number.isInteger(data.option));
    return withPoll(credentials,data,true,async(db,poll,principal)=>{
      // B15-B AK1: vote was not desired-state -- an exact
      // lost-response retry arriving after the poll closed
      // (deadline, explicit close, retention minimization)
      // failed unavailable although that vote was already
      // recorded, indistinguishable from a refused change.
      // Repeating the stored option returns the results
      // unchanged; changing it, or a first vote after close,
      // still fails unavailable exactly as before.
      if (closed(poll) || !Array.isArray(poll.options)) {
        const mine = await one(db,
          "SELECT option_index FROM orbit_poll_votes WHERE poll_id=$1 AND account_id=$2",
          [poll.id, principal.accountId]);
        check(mine && mine.option_index === data.option, "unavailable");
        return results(db,poll,principal);
      }
      check(data.option>=0 && data.option<poll.options.length);
      await db.query(`INSERT INTO orbit_poll_votes(poll_id,account_id,option_index) VALUES($1,$2,$3)
        ON CONFLICT(poll_id,account_id) DO UPDATE SET option_index=EXCLUDED.option_index`, [poll.id,principal.accountId,data.option]);
      return results(db,poll,principal);
    });
  }
  async function close(credentials,data) {
    exact(data,["poll"]);
    check(uuid(data.poll));
    nowMs();
    return transact(async db => {
      const principal = await resolveFn(db, credentials);
      const ref = await one(db, "SELECT room_id FROM orbit_polls WHERE id=$1", [data.poll]);
      check(ref,"unavailable");
      const r = await room(db, principal, ref.room_id);
      let poll = await one(db, "SELECT * FROM orbit_polls WHERE id=$1 FOR UPDATE", [data.poll]);
      check(poll,"unavailable");
      // B17-B AM4: close was not desired-state across a roster
      // move -- withPoll's revision check failed an exact
      // lost-response retry unavailable although the close was
      // stored (the AL6/AK1 mirror). Already-closed + creator
      // returns the stored results unchanged. Creator-only on
      // the retired path (AA1 leak guard): a later owner or
      // other member cannot read a retired poll through close,
      // and a never-closed retired poll stays unclosable.
      if (poll.revision !== r.revision) {
        check(poll.closed_at && poll.creator===principal.accountId,
          "unavailable");
        return results(db,poll,principal);
      }
      check(poll.creator===principal.accountId || r.owner===principal.accountId,"unavailable");
      if (!poll.closed_at) {
        poll=await one(db,"UPDATE orbit_polls SET closed_at=$2 WHERE id=$1 RETURNING *",[poll.id,new Date(clockFn())]);
        // B44-B F30: explicit close logs in-transaction;
        // deadline closes materialise lazily in digest_get.
        if (digestEnabled === true)
          await recordDigestChange(db, { room: poll.room_id,
            actor: principal.accountId, subject: poll.id,
            kind: "poll_closed", revision: poll.revision });
      }
      return results(db,poll,principal);
    });
  }
  async function get(credentials,data) {
    exact(data,["poll"]);
    return withPoll(credentials,data,false,
      (db,poll,principal) => results(db,poll,principal));
  }
  // MB07: convert a closed poll's winning option into a meetup.
  // Creator or room owner only; ties may pick any tied winner;
  // idempotent per poll.
  async function convert(credentials,data) {
    exact(data,["poll","option","startsAt"]);
    // B14-B AJ1: shape only here. The future window used to run
    // before the existing-conversion lookup, so an exact
    // lost-response retry arriving after startsAt failed
    // invalid_request instead of returning the stored meetup
    // as duplicate (the AI1 scheduled/meetup mirror). The
    // window now applies only to a genuinely new conversion,
    // after authz/closed checks and the replay lookup below.
    check(Number.isInteger(data.option) && Number.isSafeInteger(data.startsAt));
    check(uuid(data.poll));
    nowMs();
    return transact(async db=>{
      const principal = await resolveFn(db, credentials);
      const ref = await one(db, "SELECT room_id FROM orbit_polls WHERE id=$1", [data.poll]);
      check(ref,"unavailable");
      const r = await room(db, principal, ref.room_id);
      const poll = await one(db, "SELECT * FROM orbit_polls WHERE id=$1 FOR UPDATE", [data.poll]);
      check(poll,"unavailable");
      // B20-B AP2: convert was not desired-state across a roster
      // move or retention minimization -- withPoll's revision
      // check (and the options-array check below) failed an
      // exact lost-response retry unavailable although the
      // converted meetup was already stored (the AM4/AM5
      // mirror; AJ1 covered startsAt passing only). An existing
      // conversion matching option+startsAt replays duplicate
      // with no reminder re-sync. Retired polls replay
      // creator-only (AA1 leak guard, as AM4/AM5); a minimized
      // current-revision poll keeps creator-or-owner. A
      // never-converted retired/minimized poll stays unavailable
      // via the checks below.
      const existing = await one(db,
        "SELECT * FROM orbit_meetups WHERE poll_id=$1",[poll.id]);
      if (existing && (poll.revision !== r.revision ||
          !Array.isArray(poll.options))) {
        check(poll.revision === r.revision
          ? poll.creator===principal.accountId ||
            r.owner===principal.accountId
          : poll.creator===principal.accountId, "unavailable");
        check(!futureDated(poll),"unavailable");
        check(existing.option_index===data.option &&
          +existing.starts_at===data.startsAt,"id_conflict");
        return {id:existing.id,room:existing.room_id,poll:poll.id,
          option:existing.option_index,startsAt:existing.starts_at,
          cancelledAt:existing.cancelled_at ?? null,
          duplicate:true};
      }
      check(poll.revision === r.revision, "unavailable");
      check(poll.creator===principal.accountId || r.owner===principal.accountId,"unavailable");
      check(!futureDated(poll),"unavailable"); // B10-B AF1
      check(closed(poll),"unavailable");
      check(Array.isArray(poll.options),"unavailable");
      check(data.option>=0 && data.option<poll.options.length);
      // AUTONOMOUS-NEXT2-A: a converted meetup counts toward
      // the per-room upcoming cap meetup create enforces under
      // advisory 246187111 (meetups.mjs); take the same room
      // lock before inserting so convert-vs-create cannot
      // interleave past the cap. Lock order here is poll
      // FOR UPDATE -> 111 room; create never takes a poll row,
      // so no cycle.
      await db.query(
        "SELECT pg_advisory_xact_lock(246187111, hashtext($1))",
        [poll.room_id]);
      // B1-A cap counting (B0 drift #3): convert previously took
      // the 111 lock but never counted, so it could push a room
      // past the 50-upcoming cap meetup_create enforces. Count
      // under the same lock, but only for a genuinely new meetup:
      // an idempotent replay of an existing conversion must still
      // succeed at cap (and a cancelled conversion is not
      // recreated). Lock order unchanged: poll FOR UPDATE -> 111.
      // Poll row FOR UPDATE above serializes converts, so the
      // lookup taken before the 111 lock cannot go stale.
      let meetup = existing;
      let row = null;
      if (!meetup) {
        // AJ1: genuinely new conversion -- future window and
        // winner checks exactly as before (a replay above
        // skips both; votes cannot move after close, and the
        // stored option/startsAt equality below still guards
        // conflicting reuse with id_conflict).
        check(data.startsAt > clockFn() &&
          data.startsAt <= clockFn() + 90*86400_000);
        const res = await results(db,poll);
        check(res.counts[data.option] === Math.max(...res.counts) &&
          res.counts[data.option] > 0, "unavailable");
        const { n } = await one(db,
          `SELECT count(*)::int AS n FROM orbit_meetups
           WHERE room_id=$1 AND revision=$3
             AND cancelled_at IS NULL AND starts_at>$2
             AND starts_at<=$4`,
          // B10-B AF2: future-dated meetups do not burn cap slots.
          [poll.room_id, new Date(clockFn()), r.revision,
           new Date(clockFn() + 366 * 86400_000 + 60_000)]);
        check(n < 50, "rate_limited");
        row = await one(db,
          `INSERT INTO orbit_meetups(id,room_id,poll_id,option_index,starts_at,created_by,revision)
           VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(poll_id) DO NOTHING RETURNING *`,
          [randomUUID(),poll.room_id,poll.id,data.option,new Date(data.startsAt),principal.accountId,r.revision]);
        meetup = row ?? await one(db,
          "SELECT * FROM orbit_meetups WHERE poll_id=$1",[poll.id]);
      }
      check(meetup.option_index===data.option &&
        +meetup.starts_at===data.startsAt,"id_conflict");
      // B44-B F30: plan confirmed, only on the new conversion
      // (row), never on an idempotent replay.
      if (digestEnabled === true && row)
        await recordDigestChange(db, { room: meetup.room_id,
          actor: principal.accountId, subject: meetup.id,
          secondary: poll.id, kind: "plan_confirmed",
          revision: meetup.revision });
      if (remindersEnabled === true)
        await syncMeetupReminders(db, meetup.id, clockFn());
      return {id:meetup.id,room:meetup.room_id,poll:poll.id,
        option:meetup.option_index,startsAt:meetup.starts_at,
        cancelledAt:meetup.cancelled_at ?? null,
        duplicate:!row};
    });
  }
  return {create,vote,close,get,convert};
}
