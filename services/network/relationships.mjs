// Internal session-bound friend and room creation operations. No account
// lookup or acting-user field is exposed. No crypto ceremony yet.
import { createHash, randomBytes } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const uuid=v=>typeof v==="string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const fail=(code="invalid_request")=>{throw new NetworkFailure(code);};
const check=(v,code)=>{if(!v)fail(code);};
const hash=v=>createHash("sha256").update(v).digest("base64url");
const pair=(a,b)=>[a,b].sort();
const one=async(db,sql,args=[]) => (await db.query(sql,args)).rows[0];
const all=async(db,sql,args=[]) => (await db.query(sql,args)).rows;

export function relationships(database, resolve, clock=Date.now) {
  async function transaction(access,work) {
    return database.transaction(async db=>{
      // Serialize relationship and room creation mutations in the small pilot
      // core. Delivery itself remains per-room. Replace this single graph
      // lock with an ordered finer-grained policy before load testing.
      await db.query("SELECT pg_advisory_xact_lock(246187102)");
      const principal=await resolve(db,access);
      return work(db,principal.accountId);
    });
  }
  const blocked=(db,a,b)=>one(db,`SELECT actor FROM orbit_blocks
    WHERE (actor=$1 AND target=$2) OR (actor=$2 AND target=$1)`,[a,b]);
  const friend=(db,a,b)=>one(db,"SELECT a FROM orbit_friends WHERE a=$1 AND b=$2",pair(a,b));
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
  function invite(access) {
    return transaction(access,async(db,uid)=>{
      const now=new Date(clock());
      await db.query("DELETE FROM orbit_invites WHERE expires_at<=$1",[now]);
      const {n}=await one(db,"SELECT count(*)::int AS n FROM orbit_invites WHERE issuer=$1",[uid]);
      check(n<12,"invite_limit");
      const code=randomBytes(32).toString("base64url"), expiresAt=new Date(+now+10*60_000);
      await db.query("INSERT INTO orbit_invites(hash,issuer,expires_at) VALUES($1,$2,$3)",[hash(code),uid,expiresAt]);
      return {code,expiresAt};
    });
  }
  function accept(access,code) {
    check(typeof code==="string" && /^[A-Za-z0-9_-]{43}$/.test(code));
    return transaction(access,async(db,uid)=>{
      const i=await one(db,"SELECT * FROM orbit_invites WHERE hash=$1 AND expires_at>$2",[hash(code),new Date(clock())]);
      check(i && i.issuer!==uid,"invite_unavailable");
      check(!await blocked(db,uid,i.issuer) &&
        !await one(db,"SELECT hash FROM orbit_cancelled_invites WHERE hash=$1 AND recipient=$2",[i.hash,uid]),
        "invite_unavailable");
      await db.query("DELETE FROM orbit_invites WHERE hash=$1",[i.hash]);
      await db.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2) ON CONFLICT DO NOTHING",pair(uid,i.issuer));
      return profile(db,uid);
    });
  }
  function block(access,target) {
    check(uuid(target));
    return transaction(access,async(db,uid)=>{
      // MB22: blocking must not require friendship (group co-members
      // and strangers can be blocked). Target must exist.
      check(target!==uid && await one(db,
        "SELECT id FROM orbit_accounts WHERE id=$1",[target]),"unavailable");
      await db.query("DELETE FROM orbit_friends WHERE a=$1 AND b=$2",pair(uid,target));
      await db.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2) ON CONFLICT DO NOTHING",[uid,target]);
      await invalidate(db,uid,target);
      // Retire the old thread. Row lock conflicts with concurrent sends,
      // so any later delivery observes the closed state. Group rooms survive.
      await db.query(`UPDATE orbit_rooms SET closed=true,revision=revision+1
        WHERE kind='direct' AND NOT closed AND
        id IN (SELECT left_member.room_id FROM orbit_members left_member
          JOIN orbit_members right_member ON left_member.room_id=right_member.room_id
          WHERE left_member.account_id=$1 AND right_member.account_id=$2
          AND left_member.active AND right_member.active)`,pair(uid,target));
      await db.query("DELETE FROM orbit_direct_pairs WHERE a=$1 AND b=$2",pair(uid,target));
      return profile(db,uid);
    });
  }
  function unblock(access,target) {
    check(uuid(target));
    return transaction(access,async(db,uid)=>{
      check(await one(db,"DELETE FROM orbit_blocks WHERE actor=$1 AND target=$2 RETURNING actor",[uid,target]),"unavailable");
      await invalidate(db,uid,target);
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
    return transaction(access,async(db,uid)=>{
      const members=[uid,...data.members].sort(), id=data.room;
      check(new Set(members).size===members.length);
      const existing=await one(db,"SELECT * FROM orbit_rooms WHERE id=$1 FOR UPDATE",[id]);
      if(existing) {
        const r=await roomInfo(db,id);
        check(r && r.owner===uid && r.rev===1 && r.members.join()===members.join(),"room_conflict");
        return r;
      }
      for (const member of data.members) check(await friend(db,uid,member),"unavailable");
      for(let i=0;i<members.length;i++) for(let j=i+1;j<members.length;j++)
        check(!await blocked(db,members[i],members[j]),"unavailable");
      const direct=members.length===2;
      if(direct) {
        const r=await one(db,"SELECT room_id FROM orbit_direct_pairs WHERE a=$1 AND b=$2",members);
        if(r) {
          const info=await roomInfo(db,r.room_id);
          check(info,"room_conflict");
          return info;
        }
      }
      await db.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,$2,$3)",[id,direct?"direct":"group",uid]);
      for(const member of members)
        await db.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",[id,member]);
      if(direct)await db.query("INSERT INTO orbit_direct_pairs(a,b,room_id) VALUES($1,$2,$3)",[...members,id]);
      return roomInfo(db,id);
    });
  }
  function rooms(access) {
    return database.transaction(async db=>{
      const {accountId}=await resolve(db,access);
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
    return transaction(access,async(db,uid)=>{
      const r=await one(db,"SELECT * FROM orbit_rooms WHERE id=$1 AND NOT closed FOR UPDATE",[data.room]);
      check(r && r.kind==="group","unavailable");
      check(r.owner===uid,"unavailable");
      check(r.revision===data.rev,"roster_changed");
      check(await friend(db,uid,data.member),"unavailable");
      const existing=await one(db,"SELECT active FROM orbit_members WHERE room_id=$1 AND account_id=$2",[data.room,data.member]);
      check(!existing?.active,"room_conflict");
      const members=(await all(db,"SELECT account_id AS id FROM orbit_members WHERE room_id=$1 AND active",[data.room])).map(m=>m.id);
      check(members.length<32,"room_full");
      for (const m of members) check(!await blocked(db,m,data.member),"unavailable");
      // New member begins after current history (join floor).
      if (existing) {
        await db.query("UPDATE orbit_members SET active=true,joined_after=$3 WHERE room_id=$1 AND account_id=$2",
          [data.room,data.member,r.last_seq]);
      } else {
        await db.query("INSERT INTO orbit_members(room_id,account_id,joined_after) VALUES($1,$2,$3)",
          [data.room,data.member,r.last_seq]);
      }
      await db.query("UPDATE orbit_rooms SET revision=revision+1 WHERE id=$1",[data.room]);
      return roomInfo(db,data.room);
    });
  }
  function transferOwner(access,data) {
    check(data && Object.keys(data).length===3 && uuid(data.room) &&
      uuid(data.member) && Number.isInteger(data.rev));
    return transaction(access,async(db,uid)=>{
      const r=await one(db,"SELECT * FROM orbit_rooms WHERE id=$1 AND NOT closed FOR UPDATE",[data.room]);
      check(r && r.kind==="group","unavailable");
      check(r.owner===uid && data.member!==uid,"unavailable");
      check(r.revision===data.rev,"roster_changed");
      check(await one(db,"SELECT 1 FROM orbit_members WHERE room_id=$1 AND account_id=$2 AND active",[data.room,data.member]),"unavailable");
      await db.query("UPDATE orbit_rooms SET owner=$2,revision=revision+1 WHERE id=$1",[data.room,data.member]);
      return roomInfo(db,data.room);
    });
  }
  return {
    invite,accept,block,unblock,create,rooms,addMember,transferOwner,
    profile: access=>transaction(access,profile),
  };
}
