// Isolated B05 prototype. Polls retire on roster revision changes until a
// reviewed per-member history policy exists. No production plaintext polls.
import { randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";
const uuid = v => typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const check = (v, code = "invalid_request") => {if (!v) throw new NetworkFailure(code);};
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const exact = (v, required, optional = []) => {
  check(v && typeof v === "object" && !Array.isArray(v) &&
    required.every(k => Object.hasOwn(v, k)) &&
    Object.keys(v).every(k => required.includes(k) || optional.includes(k)));
};
const text = (v, max) => typeof v === "string" && v.trim().length > 0 &&
  [...v].length <= max && !v.includes("\0") && v.isWellFormed();
export function polls(database, resolve, clock = Date.now) {
  async function room(db, principal, id) {
    // Shared room lock serializes membership removal/closure with poll access.
    const r = await one(db, "SELECT * FROM orbit_rooms WHERE id=$1 AND kind='group' AND NOT closed FOR SHARE", [id]);
    check(r, "unavailable");
    check(await one(db, "SELECT 1 FROM orbit_members WHERE room_id=$1 AND account_id=$2 AND active", [id, principal.accountId]), "unavailable");
    return r;
  }
  const closed = poll => poll.closed_at !== null || (poll.closes_at !== null && +poll.closes_at <= clock());
  async function results(db, poll) {
    const {rows} = await db.query("SELECT option_index, count(*)::int AS n FROM orbit_poll_votes WHERE poll_id=$1 GROUP BY option_index", [poll.id]);
    const counts = poll.options.map(() => 0);
    for (const r of rows) counts[r.option_index] = r.n;
    return {id: poll.id, room: poll.room_id, rev: poll.revision, question: poll.question,
      options: poll.options, counts, closed: closed(poll), closesAt: poll.closes_at};
  }
  async function create(credentials, data) {
    exact(data, ["poll", "room", "rev", "question", "options"], ["closesAt"]);
    check(uuid(data.poll) && uuid(data.room) && Number.isInteger(data.rev) && data.rev > 0 &&
      text(data.question, 300) && Array.isArray(data.options) && data.options.length >= 2 &&
      data.options.length <= 8 && data.options.every(o => text(o, 80)));
    const question = data.question.trim(), options = data.options.map(o => o.trim().normalize("NFC"));
    check(new Set(options.map(o => o.toLowerCase())).size === options.length);
    const deadline = data.closesAt ?? null;
    check(deadline === null || (Number.isSafeInteger(deadline) && deadline <= clock() + 90*86400_000));
    const closesAt = deadline === null ? null : new Date(deadline);
    return database.transaction(async db => {
      const principal = await resolve(db, credentials);
      const r = await room(db, principal, data.room);
      check(r.revision === data.rev, "roster_changed");
      // A stable client-generated poll UUID makes create retries idempotent.
      let poll = await one(db, "SELECT * FROM orbit_polls WHERE id=$1 FOR SHARE", [data.poll]);
      if (!poll) {
        check(deadline === null || deadline > clock());
        poll = await one(db, `INSERT INTO orbit_polls(id,room_id,creator,question,options,closes_at,revision)
          VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING RETURNING *`,
          [data.poll,data.room,principal.accountId,question,JSON.stringify(options),closesAt,data.rev]);
        if (!poll) poll = await one(db, "SELECT * FROM orbit_polls WHERE id=$1 FOR SHARE", [data.poll]);
      }
      check(poll && poll.room_id===data.room && poll.creator===principal.accountId &&
        poll.revision===data.rev && poll.question===question && JSON.stringify(poll.options)===JSON.stringify(options) &&
        (poll.closes_at === null ? null : +poll.closes_at) === deadline, "id_conflict");
      return results(db,poll);
    });
  }
  async function withPoll(credentials, data, mutating, work) {
    check(uuid(data.poll));
    return database.transaction(async db => {
      const principal = await resolve(db, credentials);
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
      check(!closed(poll),"unavailable");
      check(data.option>=0 && data.option<poll.options.length);
      await db.query(`INSERT INTO orbit_poll_votes(poll_id,account_id,option_index) VALUES($1,$2,$3)
        ON CONFLICT(poll_id,account_id) DO UPDATE SET option_index=EXCLUDED.option_index`, [poll.id,principal.accountId,data.option]);
      return results(db,poll);
    });
  }
  async function close(credentials,data) {
    exact(data,["poll"]);
    return withPoll(credentials,data,true,async(db,poll,principal,r)=>{
      check(poll.creator===principal.accountId || r.owner===principal.accountId,"unavailable");
      if (!poll.closed_at) poll=await one(db,"UPDATE orbit_polls SET closed_at=$2 WHERE id=$1 RETURNING *",[poll.id,new Date(clock())]);
      return results(db,poll);
    });
  }
  async function get(credentials,data) {
    exact(data,["poll"]);
    return withPoll(credentials,data,false,results);
  }
  // MB07: convert a closed poll's winning option into a meetup.
  // Creator or room owner only; ties may pick any tied winner;
  // idempotent per poll.
  async function convert(credentials,data) {
    exact(data,["poll","option","startsAt"]);
    check(Number.isInteger(data.option) && Number.isSafeInteger(data.startsAt) &&
      data.startsAt > clock() && data.startsAt <= clock() + 90*86400_000);
    return withPoll(credentials,data,true,async(db,poll,principal,r)=>{
      check(poll.creator===principal.accountId || r.owner===principal.accountId,"unavailable");
      check(closed(poll),"unavailable");
      const res = await results(db,poll);
      check(data.option>=0 && data.option<poll.options.length);
      check(res.counts[data.option] === Math.max(...res.counts) &&
        res.counts[data.option] > 0, "unavailable");
      const row = await one(db,
        `INSERT INTO orbit_meetups(id,room_id,poll_id,option_index,starts_at,created_by)
         VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(poll_id) DO NOTHING RETURNING *`,
        [randomUUID(),poll.room_id,poll.id,data.option,new Date(data.startsAt),principal.accountId]);
      const meetup = row ?? await one(db,
        "SELECT * FROM orbit_meetups WHERE poll_id=$1",[poll.id]);
      check(meetup.option_index===data.option &&
        +meetup.starts_at===data.startsAt,"id_conflict");
      return {id:meetup.id,room:meetup.room_id,poll:poll.id,
        option:meetup.option_index,startsAt:meetup.starts_at,
        duplicate:!row};
    });
  }
  return {create,vote,close,get,convert};
}
