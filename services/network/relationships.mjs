// Internal session-bound friend and room creation operations. No account
// lookup or acting-user field is exposed. No crypto ceremony yet.
import { createHash, randomBytes } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";
import { recordDigestChange } from "./since-left.mjs";

const uuid=v=>typeof v==="string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const fail=(code="invalid_request")=>{throw new NetworkFailure(code);};
const check=(v,code)=>{if(!v)fail(code);};
const hash=v=>createHash("sha256").update(v).digest("base64url");
const pair=(a,b)=>[a,b].sort();
const one=async(db,sql,args=[]) => (await db.query(sql,args)).rows[0];
// B4-B Z3: friend/membership counts were uncapped, so profile()
// and rooms() responses (rooms embeds every member id) grew
// without bound -- seeded probe: 501st friend accepted, 501
// rooms listed. Caps are enforced under the graph account locks
// accept/create/addMember already hold for every account whose
// count is checked, so the counts are exact (delivery.remove
// only ever lowers a membership count).
export const MAX_FRIENDS=500;
export const MAX_ACTIVE_MEMBERSHIPS=500;
// B6-B AB2: blocks were the uncapped graph list Z3 missed --
// profile() embeds every blocked id, and availability /
// presence / delivery sync load the whole block set per call
// (verified 502 blocks accepted, profile listing all 502).
// Same 500 bound as friends; re-blocking an already-blocked
// account stays idempotent at cap, unblock frees a slot.
export const MAX_BLOCKS=500;
const all=async(db,sql,args=[]) => (await db.query(sql,args)).rows;

export function relationships(database, resolve, clock=Date.now,
  options = {}) {
  // B57-C: options were destructured in the signature,
  // so a throwing getter / null crashed construction
  // raw. Snapshot each field exactly once; unreadable
  // or shapeless options keep every feature off.
  let digestEnabled = false;
  try {
    if (options && typeof options === "object" &&
        !Array.isArray(options)) {
      digestEnabled = options.digestEnabled === true;
    }
  } catch {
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
  // REV-03 finer-grained graph locks (docs/ADDA_LOCK_ORDERING.md):
  // the old single global lock serialized every invite/block/room
  // op for all users. Now each mutation locks only the accounts it
  // touches, as advisory locks in namespace 246187102 keyed by
  // hashtext(accountId), ALWAYS in sorted account-id order, before
  // any room/member row lock. Global order across modules:
  // graph account locks (sorted) -> room row -> member/friend/block
  // rows. No path takes these in reverse, so no deadlock cycle;
  // hashtext collisions only add harmless extra serialization.
  // After locking, the session is re-resolved so a session revoked
  // while waiting cannot act.
  async function lockAccounts(db,accounts,shared=false) {
    const ids=[...new Set(accounts)].sort();
    // Fail loud on a non-uuid lock key instead of handing an object
    // to the driver (see transaction() note below).
    check(ids.every(uuid));
    for (const id of ids)
      await db.query(shared
        ? "SELECT pg_advisory_xact_lock_shared(246187102, hashtext($1))"
        : "SELECT pg_advisory_xact_lock(246187102, hashtext($1))",[id]);
  }
  // accounts is ALWAYS (db,uid)=>ids (peek form reads roster/invite
  // before locking). A uid-only lambda here binds uid to the db
  // client: embedded PGlite coerced that object param to a string
  // and silently locked the wrong key, while the real pg driver
  // threw "Converting circular structure to JSON" (CI server job).
  async function transaction(access,accounts,work) {
    return transact(async db=>{
      const first=await resolveFn(db,access);
      const ids=await accounts(db,first.accountId);
      await lockAccounts(db,ids);
      const principal=await resolveFn(db,access);
      return work(db,principal.accountId);
    });
  }
  const blocked=(db,a,b)=>one(db,`SELECT actor FROM orbit_blocks
    WHERE (actor=$1 AND target=$2) OR (actor=$2 AND target=$1)`,[a,b]);
  const friend=(db,a,b)=>one(db,"SELECT a FROM orbit_friends WHERE a=$1 AND b=$2",pair(a,b));
  // B4-B Z3: every listed account must have a free active
  // membership slot in an open room (the rooms() listing set).
  async function checkMembershipSlots(db,ids) {
    const counts=await all(db,`SELECT x AS id,
        (SELECT count(*)::int FROM orbit_members m
           JOIN orbit_rooms r ON r.id=m.room_id AND NOT r.closed
          WHERE m.account_id=x AND m.active) AS n
      FROM unnest($1::uuid[]) AS x`,[ids]);
    check(counts.every(r=>r.n<MAX_ACTIVE_MEMBERSHIPS),"rate_limited");
  }
  async function profile(db,uid) {
    return {
      friends: (await all(db,`SELECT CASE WHEN a=$1 THEN b ELSE a END AS id
        FROM orbit_friends WHERE a=$1 OR b=$1 ORDER BY id`,[uid])).map(r=>r.id),
      blocked: (await all(db,"SELECT target AS id FROM orbit_blocks WHERE actor=$1 ORDER BY id",[uid])).map(r=>r.id),
    };
  }
  async function invalidate(db,uid,target) {
    for (const [issuer,recipient] of [[uid,target],[target,uid]]) {
      await db.query(`INSERT INTO orbit_cancelled_invites(hash,recipient)
        SELECT hash,$2 FROM orbit_invites WHERE issuer=$1 ON CONFLICT DO NOTHING`,[issuer,recipient]);
    }
  }
  // B8-B AD2: invite codes live 10 minutes, but expiry was
  // minted from the JS clock unchecked and accept only tested
  // expires_at > clock: a code minted while the clock was
  // stepped forward stayed acceptable for years after
  // correction (verified +10y code accepted, friendship
  // created), and a NaN clock fed Invalid Date to the DB.
  // Accept now also requires the remaining life to fit the
  // 10-minute window (+60 s skew); both paths fail closed on
  // a non-finite clock.
  const INVITE_TTL_MS=10*60_000;
  const saneNow=()=>{const now=clockFn();
    check(Number.isFinite(now),"unavailable");return now;};
  function invite(access) {
    return transaction(access,(_db,uid)=>[uid],async(db,uid)=>{
      const now=new Date(saneNow());
      // B11-B AG1: AD2 bounded accept, but the issuer cap here
      // counted every row: 12 invites minted while the clock was
      // stepped forward burned all 12 slots for years after
      // correction (verified invite_limit; accept already
      // refuses them, cleanup only reaps expires_at < now).
      // Reap future-dated own invites with the expired ones --
      // remaining life beyond the 10-minute TTL (+60 s skew) is
      // a broken clock, never an acceptable code.
      await db.query(`DELETE FROM orbit_invites WHERE issuer=$1
        AND (expires_at<=$2 OR expires_at>$3)`,
        [uid,now,new Date(+now+INVITE_TTL_MS+60_000)]);
      const {n}=await one(db,"SELECT count(*)::int AS n FROM orbit_invites WHERE issuer=$1",[uid]);
      check(n<12,"invite_limit");
      const code=randomBytes(32).toString("base64url"), expiresAt=new Date(+now+INVITE_TTL_MS);
      await db.query("INSERT INTO orbit_invites(hash,issuer,expires_at) VALUES($1,$2,$3)",[hash(code),uid,expiresAt]);
      return {code,expiresAt};
    });
  }
  function accept(access,code) {
    check(typeof code==="string" && /^[A-Za-z0-9_-]{43}$/.test(code));
    return transaction(access,async(db,uid)=>{
      const peek=await one(db,"SELECT issuer FROM orbit_invites WHERE hash=$1",[hash(code)]);
      return peek ? [uid,peek.issuer] : [uid];
    },async(db,uid)=>{
      const nowMs=saneNow();
      const i=await one(db,"SELECT * FROM orbit_invites WHERE hash=$1 AND expires_at>$2 FOR UPDATE",[hash(code),new Date(nowMs)]);
      check(i && i.issuer!==uid &&
        +i.expires_at-nowMs<=INVITE_TTL_MS+60_000,"invite_unavailable");
      check(!await blocked(db,uid,i.issuer) &&
        !await one(db,"SELECT hash FROM orbit_cancelled_invites WHERE hash=$1 AND recipient=$2",[i.hash,uid]),
        "invite_unavailable");
      // B4-B Z3: cap checked before burning the invite, so a
      // capped accept leaves the invite usable after an unfriend.
      // Already-friends re-accept keeps its old burn behaviour.
      if(!await friend(db,uid,i.issuer)) {
        const counts=await all(db,`SELECT x AS id,
            (SELECT count(*)::int FROM orbit_friends f WHERE f.a=x OR f.b=x) AS n
          FROM unnest($1::uuid[]) AS x`,[[uid,i.issuer]]);
        check(counts.every(r=>r.n<MAX_FRIENDS),"rate_limited");
      }
      await db.query("DELETE FROM orbit_invites WHERE hash=$1",[i.hash]);
      await db.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2) ON CONFLICT DO NOTHING",pair(uid,i.issuer));
      return profile(db,uid);
    });
  }
  function block(access,target) {
    check(uuid(target));
    return transaction(access,(_db,uid)=>[uid,target],async(db,uid)=>{
      // MB22: blocking must not require friendship (group co-members
      // and strangers can be blocked). Target must exist.
      check(target!==uid && await one(db,
        "SELECT id FROM orbit_accounts WHERE id=$1",[target]),"unavailable");
      // B6-B AB2: cap under the graph locks this transaction
      // already holds for uid, so the count is exact. Checked
      // before any mutation, so a capped block leaves the
      // friendship/direct room untouched.
      if (!await one(db,
          "SELECT 1 FROM orbit_blocks WHERE actor=$1 AND target=$2",
          [uid,target])) {
        const {n}=await one(db,
          "SELECT count(*)::int AS n FROM orbit_blocks WHERE actor=$1",
          [uid]);
        check(n<MAX_BLOCKS,"rate_limited");
      }
      await db.query("DELETE FROM orbit_friends WHERE a=$1 AND b=$2",pair(uid,target));
      await db.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2) ON CONFLICT DO NOTHING",[uid,target]);
      await invalidate(db,uid,target);
      // Retire the old thread. Row lock conflicts with concurrent sends,
      // so any later delivery observes the closed state. Group rooms survive.
      // REV-08A: closed_at stamped on first close only
      // (NOT closed guard + COALESCE keep it idempotent).
      await db.query(`UPDATE orbit_rooms SET closed=true,
        closed_at=COALESCE(closed_at,now()),revision=revision+1
        WHERE kind='direct' AND NOT closed AND
        id IN (SELECT left_member.room_id FROM orbit_members left_member
          JOIN orbit_members right_member ON left_member.room_id=right_member.room_id
          WHERE left_member.account_id=$1 AND right_member.account_id=$2
          AND left_member.active AND right_member.active)`,
        pair(uid,target));
      await db.query("DELETE FROM orbit_direct_pairs WHERE a=$1 AND b=$2",pair(uid,target));
      return profile(db,uid);
    });
  }
  function unblock(access,target) {
    check(uuid(target));
    return transaction(access,(_db,uid)=>[uid,target],async(db,uid)=>{
      // B14-B AJ3: unblock was not desired-state -- a
      // lost-response retry (or unblocking a never-blocked /
      // unknown account) failed unavailable, indistinguishable
      // from a genuine refusal (the AI5 addMember mirror).
      // Already-unblocked is the desired state: return the
      // profile unchanged. invalidate() runs only when a
      // block row actually went away, so a stray retry cannot
      // cancel invites minted after the real unblock. The
      // response is identical whether or not target exists,
      // so nothing about existence leaks.
      const removed=await one(db,"DELETE FROM orbit_blocks WHERE actor=$1 AND target=$2 RETURNING actor",[uid,target]);
      if (removed) await invalidate(db,uid,target);
      return profile(db,uid);
    });
  }
  async function roomInfo(db,id) {
    const r=await one(db,`SELECT id AS room,owner,kind,revision AS rev,last_seq AS seq
      FROM orbit_rooms WHERE id=$1 AND NOT closed`,[id]);
    if(!r)return;
    const members=(await all(db,`SELECT account_id AS id FROM orbit_members
      WHERE room_id=$1 AND active ORDER BY account_id`,[id])).map(m=>m.id);
    return {...r,members};
  }
  function create(access,data) {
    check(data && typeof data==="object" && !Array.isArray(data) &&
      Object.keys(data).length===2 && uuid(data.room) && Array.isArray(data.members) &&
      data.members.length>0 && data.members.length<=31 && data.members.every(uuid));
    return transaction(access,(_db,uid)=>[uid,...data.members],async(db,uid)=>{
      const members=[uid,...data.members].sort(), id=data.room;
      check(new Set(members).size===members.length);
      const existing=await one(db,"SELECT * FROM orbit_rooms WHERE id=$1 FOR UPDATE",[id]);
      if(existing) {
        const r=await roomInfo(db,id);
        // B20-B AP6: the rev===1 pin made an exact lost-response
        // create retry fail room_conflict after any revision
        // move (add/remove/transfer round-trip) although the
        // room exists with the same owner and roster -- the AI4
        // createGroup mirror. Owner + exact roster is the
        // identity; a closed room still conflicts (roomInfo
        // hides it) and a different roster still conflicts.
        check(r && r.owner===uid && r.members.join()===members.join(),"room_conflict");
        return r;
      }
      // A8: batched graph checks (was O(n^2) sequential queries
      // under the account locks: <=31 friend + <=496 block checks).
      const {n:friendCount}=await one(db,
        `SELECT count(*)::int AS n FROM orbit_friends
         WHERE (a=$1 AND b=ANY($2::uuid[])) OR (b=$1 AND a=ANY($2::uuid[]))`,
        [uid,data.members]);
      check(friendCount===data.members.length,"unavailable");
      check(!await one(db,
        `SELECT 1 FROM orbit_blocks
         WHERE actor=ANY($1::uuid[]) AND target=ANY($1::uuid[]) LIMIT 1`,
        [members]),"unavailable");
      // A10: bound rooms owned per account.
      const {n:owned}=await one(db,
        `SELECT count(*)::int AS n FROM orbit_rooms
         WHERE owner=$1 AND NOT closed`,[uid]);
      check(owned<100,"rate_limited");
      const direct=members.length===2;
      if(direct) {
        const r=await one(db,"SELECT room_id FROM orbit_direct_pairs WHERE a=$1 AND b=$2",members);
        if(r) {
          const info=await roomInfo(db,r.room_id);
          check(info,"room_conflict");
          return info;
        }
      }
      // After the idempotent existing-room/direct-pair returns
      // above: re-creating what already exists needs no new slot.
      await checkMembershipSlots(db,members);
      await db.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,$2,$3)",[id,direct?"direct":"group",uid]);
      for(const member of members)
        await db.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",[id,member]);
      if(direct)await db.query("INSERT INTO orbit_direct_pairs(a,b,room_id) VALUES($1,$2,$3)",[...members,id]);
      return roomInfo(db,id);
    });
  }
  function rooms(access) {
    return transact(async db=>{
      const {accountId}=await resolveFn(db,access);
      // A single statement provides a coherent membership snapshot. Message
      // sync still checks permissions and the current join floor.
      return all(db,`SELECT r.id AS room,r.kind,r.owner,r.revision AS rev,
        r.last_seq AS seq,m.joined_after AS floor,
        ARRAY(SELECT member.account_id FROM orbit_members member
              WHERE member.room_id=r.id AND member.active
              ORDER BY member.account_id) AS members
        FROM orbit_rooms r JOIN orbit_members m ON m.room_id=r.id
        WHERE NOT r.closed AND m.account_id=$1 AND m.active ORDER BY r.id`,[accountId]);
    });
  }
  function addMember(access,data) {
    check(data && Object.keys(data).length===3 && uuid(data.room) &&
      uuid(data.member) && Number.isInteger(data.rev));
    // Peek roster to lock every account the block-check touches;
    // the revision check inside fails safe (roster_changed) if the
    // roster moved between peek and lock.
    return transaction(access,async(db,uid)=>{
      const rows=await all(db,"SELECT account_id AS id FROM orbit_members WHERE room_id=$1 AND active",[data.room]);
      return [uid,data.member,...rows.map(r=>r.id)];
    },async(db,uid)=>{
      const r=await one(db,"SELECT * FROM orbit_rooms WHERE id=$1 AND NOT closed FOR UPDATE",[data.room]);
      check(r && r.kind==="group","unavailable");
      check(r.owner===uid,"unavailable");
      const existing=await one(db,"SELECT active FROM orbit_members WHERE room_id=$1 AND account_id=$2",[data.room,data.member]);
      // B13-B AI5: a lost-response retry could never succeed --
      // original rev -> roster_changed (the add itself bumped
      // it), refreshed rev -> room_conflict -- so the owner
      // could not distinguish success from a genuine conflict.
      // Already-active is the desired state: return the room
      // unchanged (no second revision bump), owner gate above
      // still enforced. A genuinely new add checks rev below.
      // B29-B AY2: the desired-state replay accepted ANY rev
      // (999 included), although a rev the client could never
      // have seen is a protocol error, not a retry (the B-F1 /
      // AP1 guard transferOwner already had for future revs).
      if(existing?.active) {
        check(data.rev>=1 && data.rev<=r.revision,"roster_changed");
        return roomInfo(db,data.room);
      }
      check(r.revision===data.rev,"roster_changed");
      check(await friend(db,uid,data.member),"unavailable");
      const members=(await all(db,"SELECT account_id AS id FROM orbit_members WHERE room_id=$1 AND active",[data.room])).map(m=>m.id);
      check(members.length<32,"room_full");
      await checkMembershipSlots(db,[data.member]);
      // A8: one batched block check against the whole roster.
      check(!await one(db,
        `SELECT 1 FROM orbit_blocks
         WHERE (actor=$1 AND target=ANY($2::uuid[]))
            OR (target=$1 AND actor=ANY($2::uuid[])) LIMIT 1`,
        [data.member,members]),"unavailable");
      // New member begins after current history (join floor).
      if (existing) {
        await db.query("UPDATE orbit_members SET active=true,joined_after=$3 WHERE room_id=$1 AND account_id=$2",
          [data.room,data.member,r.last_seq]);
      } else {
        await db.query("INSERT INTO orbit_members(room_id,account_id,joined_after) VALUES($1,$2,$3)",
          [data.room,data.member,r.last_seq]);
      }
      const bumped=await one(db,"UPDATE orbit_rooms SET revision=revision+1 WHERE id=$1 RETURNING revision",[data.room]);
      // B44-B F30: member joined (new or reactivated), same
      // transaction; already-active replay above writes none.
      if (digestEnabled === true)
        await recordDigestChange(db, { room: data.room,
          actor: uid, subject: data.member,
          kind: "member_joined", revision: bumped.revision });
      return roomInfo(db,data.room);
    });
  }
  function transferOwner(access,data) {
    check(data && Object.keys(data).length===3 && uuid(data.room) &&
      uuid(data.member) && Number.isInteger(data.rev));
    // Ownership transfer touches no friend/block invariant; the
    // room row lock serializes it against addMember. Locking the
    // pair anyway keeps one uniform order (accounts -> room).
    return transaction(access,(_db,uid)=>[uid,data.member],async(db,uid)=>{
      const r=await one(db,"SELECT * FROM orbit_rooms WHERE id=$1 AND NOT closed FOR UPDATE",[data.room]);
      check(r && r.kind==="group","unavailable");
      // B20-B AP1: transfer was not desired-state -- an exact
      // lost-response retry failed unavailable (caller no longer
      // owner, revision moved by the transfer itself), so the
      // ex-owner could not distinguish success from refusal (the
      // AI5/AM4 mirror). Already-owned-by-member is the desired
      // state: an active member gets the room unchanged, no
      // second bump; roomInfo is already visible to members via
      // rooms(). A future/bogus rev is a protocol error, not a
      // retry (B-F1 guard), and self-transfer still fails below.
      if (r.owner===data.member && data.member!==uid &&
          await one(db,"SELECT 1 FROM orbit_members WHERE room_id=$1 AND account_id=$2 AND active",[data.room,uid])) {
        // B29-B AY2: rev 0/negative is equally bogus here.
        check(data.rev>=1 && data.rev<=r.revision,"roster_changed");
        return roomInfo(db,data.room);
      }
      check(r.owner===uid && data.member!==uid,"unavailable");
      check(r.revision===data.rev,"roster_changed");
      check(await one(db,"SELECT 1 FROM orbit_members WHERE room_id=$1 AND account_id=$2 AND active",[data.room,data.member]),"unavailable");
      await db.query("UPDATE orbit_rooms SET owner=$2,revision=revision+1 WHERE id=$1",[data.room,data.member]);
      return roomInfo(db,data.room);
    });
  }
  return {
    invite,accept,block,unblock,create,rooms,addMember,transferOwner,
    // Shared graph lock: profile reads a coherent friends/blocked
    // pair without blocking other readers; mutations hold the
    // exclusive lock on this account and wait for readers.
    profile: access=>transact(async db=>{
      const {accountId}=await resolveFn(db,access);
      await lockAccounts(db,[accountId],true);
      return profile(db,accountId);
    }),
  };
}
