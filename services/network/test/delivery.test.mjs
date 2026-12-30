import { randomUUID as uuid } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { migrate, postgres, schemaVersion } from "../database.mjs";
import { delivery } from "../delivery.mjs";

const real = process.env.ORBIT_TEST_DATABASE_URL;
if (real) {
  const url = new URL(real);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    throw new Error("Use a local disposable PostgreSQL test database");
}
// A disposable schema is created and dropped by this test only. Never
// point the runner at production. The local default is embedded PostgreSQL.
async function harness(t, seedRooms = true, legacy = false) {
  let open, cleanup;
  if (real) {
    const schema = "orbit_test_" + uuid().replaceAll("-", "");
    const admin = new pg.Client({connectionString:real, connectionTimeoutMillis:5000});
    await admin.connect();
    try { await admin.query("CREATE SCHEMA " + schema); }
    catch (e) { await admin.end(); throw e; }
    open = () => postgres(real,{schema});
    cleanup = async () => {
      try { await admin.query("DROP SCHEMA " + schema + " CASCADE"); }
      finally { await admin.end(); }
    };
  } else {
    // B75-C: disk dir retained (restart() reopens it);
    // only the 10s statement timeout is added, for parity
    // with postgres() and the in-memory fixture.
    const dir = await mkdtemp(join(tmpdir(),"orbit-pg-"));
    open = () => {
      const db = new PGlite(dir);
      return {transaction: work => db.transaction(async q => {
        await q.query("SET LOCAL statement_timeout = '10s'");
        return work(q);
      }), close: () => db.close()};
    };
    cleanup = () => rm(dir,{recursive:true,force:true});
  }
  let db = open();
  t.after(async () => {
    try { await db.close(); } finally { await cleanup(); }
  });
  if (legacy) {
    // Reconstruct the exact schema at the preceding checkpoint, before
    // relationship and direct-pair mappings existed.
    await db.transaction(async c=>{
      await c.query("CREATE TABLE orbit_migrations (version integer PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now())");
      for (const [i,file] of ["001-delivery.sql","002-sessions.sql"].entries()) {
        const sql=await readFile(new URL("../migrations/"+file,import.meta.url),"utf8");
        for(const statement of sql.split(";").filter(v=>v.trim())) await c.query(statement);
        await c.query("INSERT INTO orbit_migrations(version) VALUES($1)",[i+1]);
      }
    });
  } else {
    await migrate(db);
    await migrate(db);
  }
  const people = Array.from({length:6},()=>({accountId:uuid(),deviceId:uuid()}));
  const [a,b,c,d,e,x] = people;
  const group = uuid(), direct = uuid();
  await db.transaction(async c => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",[p.accountId,p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[p.deviceId,p.accountId]);
    }
    for (const [room,kind,members] of seedRooms ?
      [[group,"group",people.slice(0,5)],[direct,"direct",[a,b]]] : []) {
      await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,$2,$3)",[room,kind,a.accountId]);
      for (const p of members) await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",[room,p.accountId]);
    }
  });
  return {
    a,b,c,d,e,x,group,direct,
    get api() {return delivery(db);},
    transaction: work => db.transaction(work),
    upgrade: () => migrate(db),
    async restart() {await db.close(); db=open(); await migrate(db);},
  };
}
const packet = (room, rev=1) => ({room,rev,clientId:uuid(),envelope:Buffer.from("synthetic opaque packet").toString("base64url")});
const rejected = (code) => error => error.code === code;

test("network PostgreSQL migration, durable sequence, five participants and idempotent retries", async t => {
  const h=await harness(t), {a,b,c,d,e,group,direct}=h;
  const first=packet(group);
  const results=await Promise.all(Array.from({length:12},()=>h.api.send(a,first)));
  assert.equal(new Set(results.map(v=>v.event.id)).size,1);
  assert.equal(results.filter(v=>!v.duplicate).length,1);
  const reply={...packet(group),reply:results[0].event.id};
  const second=await h.api.send(b,reply);
  await assert.rejects(h.api.send(a,{...first,room:direct}),rejected("id_conflict"));
  await assert.rejects(h.api.send(a,{...first,envelope:"YWJj"}),rejected("id_conflict"));
  await assert.rejects(h.api.send(a,{...packet(direct),reply:results[0].event.id}),rejected("bad_reply"));
  const sameId=uuid();
  const race=await Promise.allSettled([
    h.api.send(a,{...packet(group),clientId:sameId}),
    h.api.send(a,{...packet(direct),clientId:sameId}),
  ]);
  assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(race.find(r=>r.status==="rejected").reason.code,"id_conflict");
  const others=await Promise.all([c,d,e].map(p=>h.api.send(p,packet(group))));
  assert.equal(new Set(others.map(r=>r.event.seq)).size,3);
  const firstPage=await h.api.sync(e,{room:group,limit:2});
  assert.equal(firstPage.next,2);
  assert.equal(firstPage.more,true);
  await h.restart();
  const again=await h.api.send(b,reply);
  assert.equal(again.event.id,second.event.id);
  assert.equal(again.duplicate,true);
  const rest=await h.api.sync(e,{room:group,after:firstPage.next});
  const all=firstPage.events.concat(rest.events);
  assert.deepEqual(all.map(v=>v.seq),Array.from({length:all.length},(_,i)=>i+1));
  for (const p of [a,b,c,d,e]) {
    const full=await h.api.sync(p,{room:group});
    assert.deepEqual(full.events,all);
    assert.equal(full.more,false);
  }
  const separate=await h.api.sync(a,{room:direct});
  assert.deepEqual(separate.events.map(e=>e.seq),separate.events.length?[1]:[]);
  assert.equal(rest.next,all.length);
  t.diagnostic(real?"PostgreSQL server with separate connections":"Embedded PostgreSQL; server concurrency is covered by separate CI");
});

test("five accounts converge on exactly 30 messages after 150 concurrent attempts and restart",async t=>{
  const h=await harness(t), people=[h.a,h.b,h.c,h.d,h.e];
  const intended=Array.from({length:30},(_,i)=>({sender:people[i%5],packet:packet(h.group)}));
  const results=await Promise.all(intended.flatMap(({sender,packet:p})=>
    Array.from({length:5},()=>h.api.send(sender,p))));
  assert.equal(results.filter(r=>!r.duplicate).length,30);
  assert.equal(new Set(results.map(r=>r.event.id)).size,30);
  await h.restart();
  const expected=(await h.api.sync(h.a,{room:h.group})).events;
  assert.equal(expected.length,30);
  assert.deepEqual(expected.map(e=>e.seq),Array.from({length:30},(_,i)=>i+1));
  for(const person of people) assert.deepEqual((await h.api.sync(person,{room:h.group})).events,expected);
});

test("authorization, current membership, invisible history and receipt monotonicity", async t => {
  const h=await harness(t),{a,b,c,d,e,x,group,direct}=h;
  const p=packet(group);
  const sent=await h.api.send(a,p);
  await h.api.send(b,packet(group));
  await assert.rejects(h.api.sync(x,{room:group}),rejected("unavailable"));
  await assert.rejects(h.api.send({...a,deviceId:x.deviceId},packet(group)),rejected("sign_in"));
  await assert.rejects(h.api.send(a,{...packet(group),sender:b.accountId}),rejected("invalid_request"));
  await assert.rejects(h.api.send(a,{...packet(group),envelope:"a!"}),rejected("invalid_request"));
  await assert.rejects(h.api.sync(a,{room:group,after:100}),rejected("cursor_ahead"));
  assert.equal((await h.api.read(b,{room:group,rev:1,through:2})).through,2);
  assert.equal((await h.api.read(b,{room:group,rev:1,through:1})).through,2);
  await assert.rejects(h.api.remove(b,{room:group,rev:1,member:c.accountId}),rejected("unavailable"));
  await assert.rejects(h.api.remove(a,{room:group,rev:1,member:a.accountId}),rejected("unavailable"));
  await assert.rejects(h.api.remove(a,{room:direct,rev:1,member:b.accountId}),rejected("unavailable"));
  assert.deepEqual(await h.api.remove(a,{room:group,rev:1,member:b.accountId}),{rev:2,closed:false});
  for (const action of [
    ()=>h.api.sync(b,{room:group}),()=>h.api.send(b,packet(group,2)),
    ()=>h.api.read(b,{room:group,rev:2,through:2}),
  ]) await assert.rejects(action(),rejected("unavailable"));
  // B-F1: replay of the same clientId after roster change returns
  // the original event as duplicate, not roster_changed.
  assert.equal((await h.api.send(a,p)).duplicate,true);
  await h.api.send(a,packet(group,2));
  // Simulate a future invite acceptance at sequence 3. A production add
  // operation must acquire the room lock and perform rekeying before sends.
  await h.transaction(async db=>{
    await db.query("UPDATE orbit_rooms SET revision=3 WHERE id=$1",[group]);
    await db.query("INSERT INTO orbit_members(room_id,account_id,joined_after) VALUES($1,$2,3)",[group,x.accountId]);
  });
  const empty=await h.api.sync(x,{room:group});
  assert.deepEqual(empty,{rev:3,floor:3,events:[],receipts:[],next:3,more:false});
  await assert.rejects(h.api.send(x,{...packet(group,3),reply:sent.event.id}),rejected("bad_reply"));
  await assert.rejects(h.api.read(x,{room:group,rev:3,through:3}),rejected("invalid_request"));
  await h.api.send(x,packet(group,3));
  const page=await h.api.sync(x,{room:group,after:0});
  assert.deepEqual(page.events.map(v=>v.seq),[4]);
  await h.transaction(db=>db.query("UPDATE orbit_devices SET revoked_at=now() WHERE id=$1",[c.deviceId]));
  await assert.rejects(h.api.sync(c,{room:group}),rejected("sign_in"));
  await assert.rejects(h.api.send(c,packet(group,3)),rejected("sign_in"));
  await h.api.remove(d,{room:group,rev:3,member:d.accountId});
  // Three active participants remain (a, e, x, plus revoked c is still a member).
  assert.deepEqual(await h.api.remove(a,{room:group,rev:4,member:c.accountId}),{rev:5,closed:false});
  // B2 (REV-03 review): dropping to 2 members no longer closes the
  // room; remaining pair keeps history/sync. Close only below 2.
  assert.deepEqual(await h.api.remove(e,{room:group,rev:5,member:e.accountId}),{rev:6,closed:false});
  assert.ok((await h.api.sync(a,{room:group})).events.length > 0);
});

test("send and member removal serialize without delivering a later event to a removed user", async t => {
  const h=await harness(t),{a,b,group}=h;
  const result=await Promise.allSettled([
    h.api.send(b,packet(group)),
    h.api.remove(a,{room:group,rev:1,member:b.accountId}),
  ]);
  assert.equal(result[1].status,"fulfilled");
  if (result[0].status==="rejected") assert.equal(result[0].reason.code,"unavailable");
  const after=await h.api.send(a,packet(group,2));
  assert.equal(after.event.seq,result[0].status==="fulfilled"?2:1);
  await assert.rejects(h.api.sync(b,{room:group}),rejected("unavailable"));
  await h.restart();
  const page=await h.api.sync(a,{room:group});
  assert.equal(page.next,after.event.seq);
  assert.equal(page.events.at(-1).rev,2);
});

test("session-bound delivery, token rotation, reuse detection and device revocation", async t => {
  const {sessions}=await import("../sessions.mjs");
  const h=await harness(t),{a,b,group}=h;
  let now=Date.now();
  const clock=()=>now;
  // Test fixture stands in for a verified external identity and device proof.
  const verify=p=>({issuer:"test",subject:p.accountId,deviceId:p.deviceId});
  let s=sessions({transaction:h.transaction},clock);
  const first=await s.issue(verify(a)), second=await s.issue(verify(b));
  await assert.rejects(s.issue({...verify(a),deviceId:b.deviceId}),rejected("sign_in"));
  await assert.rejects(s.delivery.sync(a,{room:group}),rejected("sign_in"));
  const p=packet(group);
  await s.delivery.send(first.access,p);
  assert.equal((await s.delivery.sync(second.access,{room:group})).events[0].sender,a.accountId);
  await assert.rejects(s.delivery.send(first.access,{...packet(group),sender:b.accountId}),rejected("invalid_request"));
  // Only hashes are stored; neither bearer token should appear in SQL output.
  const rows=await h.transaction(async db=>[
    ...(await db.query("SELECT * FROM orbit_sessions")).rows,
    ...(await db.query("SELECT * FROM orbit_refresh")).rows,
  ]);
  for (const value of [first.access,first.refresh,second.access,second.refresh])
    assert.ok(!JSON.stringify(rows).includes(value));
  now+=10*60_000;
  await assert.rejects(s.delivery.sync(first.access,{room:group}),rejected("sign_in"));
  const renewed=await s.rotate(first.refresh);
  assert.equal(+renewed.expiresAt,+first.expiresAt);
  await h.restart();
  s=sessions({transaction:h.transaction},clock);
  assert.equal((await s.delivery.sync(renewed.access,{room:group})).next,1);
  // REV-07: replaying the just-used token within the 10 s grace would
  // mint one grace pair (covered in rev07-a); advance past grace so
  // this asserts the original after-grace reuse-nukes-family rule.
  now+=11_000;
  await assert.rejects(s.rotate(first.refresh),rejected("sign_in"));
  await assert.rejects(s.delivery.send(renewed.access,packet(group)),rejected("sign_in"));
  await assert.rejects(s.rotate(renewed.refresh),rejected("sign_in"));
  const third=await s.issue(verify(a));
  await s.logout(third.access);
  await assert.rejects(s.delivery.sync(third.access,{room:group}),rejected("sign_in"));
  const fourth=await s.issue(verify(b));
  await h.transaction(db=>db.query("UPDATE orbit_devices SET revoked_at=now() WHERE id=$1",[b.deviceId]));
  await assert.rejects(s.delivery.sync(fourth.access,{room:group}),rejected("sign_in"));
  await assert.rejects(s.rotate(fourth.refresh),rejected("sign_in"));
  const fifth=await s.issue(verify(a));
  // REV-07 grace: concurrent same-token rotation = winner + exactly
  // one grace pair; a third presentation is reuse and nukes the
  // family, killing both pairs.
  const concurrent=await Promise.allSettled([s.rotate(fifth.refresh),s.rotate(fifth.refresh)]);
  assert.equal(concurrent.filter(r=>r.status==="fulfilled").length,2);
  await assert.rejects(s.rotate(fifth.refresh),rejected("sign_in"));
  for (const r of concurrent)
    await assert.rejects(s.delivery.sync(r.value.access,{room:group}),rejected("sign_in"));
  const sixth=await s.issue(verify(a));
  now+=24*60*60_000;
  await assert.rejects(s.rotate(sixth.refresh),rejected("sign_in"));
  await assert.rejects(s.delivery.sync(sixth.access,{room:group}),rejected("sign_in"));
});

test("session-bound invitations, direct-room convergence, blocking and group isolation", async t => {
  const {sessions}=await import("../sessions.mjs");
  const h=await harness(t,false),{a,b,c,d,x}=h;
  let now=Date.now();
  const s=sessions({transaction:h.transaction},()=>now);
  const issue=async p=>(await s.issue({issuer:"test",subject:p.accountId,deviceId:p.deviceId})).access;
  const [A,B,C,D,X]=await Promise.all([a,b,c,d,x].map(issue));
  const f=s.relationships;
  const connect=async(p,q)=>f.accept(q,(await f.invite(p)).code);
  const i=await f.invite(A);
  await assert.rejects(f.accept(A,i.code),rejected("invite_unavailable"));
  const race=await Promise.allSettled([f.accept(B,i.code),f.accept(X,i.code)]);
  assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(race.find(r=>r.status==="rejected").reason.code,"invite_unavailable");
  if (!(await f.profile(A)).friends.includes(b.accountId)) await connect(A,B);
  await connect(A,C);
  await connect(A,D);
  const same=await Promise.all([f.create(A,{room:uuid(),members:[b.accountId]}),
    f.create(B,{room:uuid(),members:[a.accountId]})]);
  assert.equal(same[0].room,same[1].room);
  const direct=same[0].room;
  const group=await f.create(A,{room:uuid(),members:[b.accountId,c.accountId,d.accountId]});
  assert.equal((await f.create(A,{room:group.room,members:[d.accountId,c.accountId,b.accountId]})).room,group.room);
  await assert.rejects(f.create(C,{room:group.room,members:[a.accountId,b.accountId]}),rejected("room_conflict"));
  const old=(await f.invite(B)).code;
  await s.delivery.send(B,packet(direct));
  await f.block(A,b.accountId);
  assert.ok((await f.profile(A)).blocked.includes(b.accountId));
  assert.ok(!(await f.rooms(B)).some(r=>r.room===direct));
  assert.ok((await f.rooms(B)).some(r=>r.room===group.room));
  await assert.rejects(s.delivery.sync(B,{room:direct}),rejected("unavailable"));
  await assert.rejects(s.delivery.send(A,packet(direct)),rejected("unavailable"));
  await assert.rejects(f.accept(A,old),rejected("invite_unavailable"));
  await assert.rejects(f.create(A,{room:uuid(),members:[b.accountId]}),rejected("unavailable"));
  await f.unblock(A,b.accountId);
  await assert.rejects(f.accept(A,old),rejected("invite_unavailable"));
  await connect(B,A);
  const fresh=await f.create(A,{room:uuid(),members:[b.accountId]});
  assert.notEqual(fresh.room,direct);
  assert.deepEqual((await s.delivery.sync(B,{room:fresh.room})).events,[]);
  const expiring=await f.invite(A);
  now+=10*60_000;
  await assert.rejects(f.accept(B,expiring.code),rejected("sign_in"));
  const newB=await issue(b);
  await assert.rejects(f.accept(newB,expiring.code),rejected("invite_unavailable"));
});

test("upgrade an existing session and direct thread from migration 002", async t => {
  const {sessions}=await import("../sessions.mjs");
  const h=await harness(t,true,true),{a,b,direct}=h;
  const s=sessions({transaction:h.transaction});
  const A=(await s.issue({issuer:"test",subject:a.accountId,deviceId:a.deviceId})).access;
  const B=(await s.issue({issuer:"test",subject:b.accountId,deviceId:b.deviceId})).access;
  // Insert a genuine legacy message through the old schema, before upgrading.
  const p=packet(direct), id=uuid();
  await h.transaction(async db=>{
    await db.query(`INSERT INTO orbit_events(room_id,seq,id,sender,device_id,client_id,revision,envelope)
      VALUES($1,1,$2,$3,$4,$5,1,$6)`,[direct,id,a.accountId,a.deviceId,p.clientId,p.envelope]);
    await db.query("UPDATE orbit_rooms SET last_seq=1 WHERE id=$1",[direct]);
    await db.query("INSERT INTO orbit_receipts(room_id,account_id,through) VALUES($1,$2,1)",[direct,b.accountId]);
  });
  await h.upgrade();
  await h.restart();
  const duplicate=await s.delivery.send(A,p);
  assert.equal(duplicate.event.id,id);
  assert.equal(duplicate.event.kind,"message");
  assert.equal(duplicate.duplicate,true);
  assert.equal((await s.delivery.sync(B,{room:direct})).events[0].id,id);
  assert.equal((await h.transaction(db=>db.query("SELECT through FROM orbit_private_reads WHERE room_id=$1 AND account_id=$2",[direct,b.accountId]))).rows[0].through,1);
  await s.relationships.accept(B,(await s.relationships.invite(A)).code);
  const existing=await s.relationships.create(B,{room:uuid(),members:[a.accountId]});
  assert.equal(existing.room,direct);
  await s.relationships.block(B,a.accountId);
  await assert.rejects(s.delivery.sync(A,{room:direct}),rejected("unavailable"));
  const versions=await h.transaction(db=>db.query("SELECT version FROM orbit_migrations ORDER BY version"));
  assert.deepEqual(versions.rows.map(v=>v.version),Array.from({length:schemaVersion},(_,i)=>i+1));
});

test("versioned network dispatch rejects unknown operations and binds actor to token", async t => {
  const {sessions}=await import("../sessions.mjs");
  const {rpc}=await import("../rpc.mjs");
  const h=await harness(t,false),{a,b}=h;
  const s=sessions({transaction:h.transaction}), dispatch=rpc(s);
  const issue=async p=>(await s.issue({issuer:"test",subject:p.accountId,deviceId:p.deviceId})).access;
  const A=await issue(a), B=await issue(b);
  const req=(op,data={})=>({version:1,op,data});
  assert.equal((await dispatch(A,{...req("rooms"),version:2})).body.error.code,"unsupported_version");
  assert.equal((await dispatch(A,req("issue"))).body.error.code,"unsupported_operation");
  assert.equal((await dispatch(A,req("friends",{uid:b.accountId}))).status,400);
  assert.equal((await dispatch("invalid",req("rooms"))).status,401);
  const i=(await dispatch(A,req("invite"))).body.result.code;
  assert.equal((await dispatch(B,req("accept",{code:i}))).status,200);
  const room=uuid();
  assert.equal((await dispatch(A,req("create",{room,members:[b.accountId]}))).status,200);
  assert.equal((await dispatch(B,req("send",{...packet(room),sender:a.accountId}))).status,400);
  assert.equal((await dispatch(B,req("send",packet(room)))).body.result.event.sender,b.accountId);
  await dispatch(B,req("logout"));
  assert.equal((await dispatch(B,req("sync",{room}))).status,401);
});

test("two Dart clients exercise versioned network transport over an isolated loopback", {
  skip: process.env.ORBIT_DART_CONTRACT !== "1",
}, async t => {
  const {sessions}=await import("../sessions.mjs");
  const {createNetworkServer}=await import("../http.mjs");
  const {spawn}=await import("node:child_process");
  const {once}=await import("node:events");
  const {fileURLToPath}=await import("node:url");
  const h=await harness(t,false),{a,b}=h;
  const s=sessions({transaction:h.transaction});
  const issue=p=>s.issue({issuer:"test",subject:p.accountId,deviceId:p.deviceId});
  const A=await issue(a), B=await issue(b);
  const server=createNetworkServer(s);
  const address=await server.listen();
  try {
    const script=fileURLToPath(new URL("../../../packages/network_dart/test/contract.dart",import.meta.url));
    const child=spawn("dart",[script],{stdio:["pipe","inherit","inherit"],timeout:45000});
    const exit=once(child,"exit");
    child.stdin.end(JSON.stringify({port:address.port,a:A.access,b:B.access,refresh:A.refresh,aid:a.accountId,bid:b.accountId,
      room:uuid(),otherRoom:uuid(),recoveryId:uuid(),heartId:uuid(),undoId:uuid(),clientId:uuid(),replyId:uuid(),editId:uuid(),deleteId:uuid()}));
    const [code]=await exit;
    assert.equal(code,0);
  } finally {await server.close();}
});
