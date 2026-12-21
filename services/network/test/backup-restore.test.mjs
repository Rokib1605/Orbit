// Destructive operations are restricted to fresh, randomly named test
// databases in the exact disposable GitHub Actions PostgreSQL service.
import assert from "node:assert/strict";
import test from "node:test";
import {randomUUID as uuid} from "node:crypto";
import {spawnSync} from "node:child_process";
import pg from "pg";
import {migrate,postgres} from "../database.mjs";
import {sessions} from "../sessions.mjs";

const container=process.env.ORBIT_PG_CONTAINER;
const real=process.env.ORBIT_TEST_DATABASE_URL;
test("restore an isolated server backup with events, sessions and revocations intact",{
  skip: !container && "requires disposable PostgreSQL CI container",
  timeout:60_000,
},async t=>{
  // Do not run these commands against caller-provided external services.
  assert.match(container,/^[a-f0-9]{12,64}$/);
  assert.equal(real,"postgresql://orbit_test:disposable-ci-only@127.0.0.1:5432/orbit_test");
  const suffix=uuid().replaceAll("-","");
  const schema="orbit_backup_"+suffix;
  const target="orbit_restore_"+suffix;
  const admin=new pg.Client({connectionString:real,connectionTimeoutMillis:5000});
  await admin.connect();
  let source,restored,createdSchema=false,createdDatabase=false;
  t.after(async()=>{
    try {
      await restored?.close();
      await source?.close();
      if(createdDatabase) await admin.query("DROP DATABASE "+target);
      if(createdSchema) await admin.query("DROP SCHEMA "+schema+" CASCADE");
    } finally {await admin.end();}
  });
  await admin.query("CREATE SCHEMA "+schema);
  createdSchema=true;
  await admin.query("CREATE DATABASE "+target+" TEMPLATE template0");
  createdDatabase=true;
  source=postgres(real,{schema});
  await migrate(source);
  const A=uuid(), B=uuid(), deviceA=uuid(), deviceB=uuid(), revoked=uuid(), room=uuid();
  await source.transaction(async db=>{
    for(const id of [A,B]) await db.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",[id,id]);
    for(const [id,account] of [[deviceA,A],[deviceB,B],[revoked,A]])
      await db.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[id,account]);
    await db.query("INSERT INTO orbit_friends VALUES($1,$2)",[A,B].sort());
  });
  const s=sessions(source);
  const pair=await s.issue({issuer:"test",subject:A,deviceId:deviceA});
  const b=await s.issue({issuer:"test",subject:B,deviceId:deviceB});
  const old=await s.issue({issuer:"test",subject:A,deviceId:revoked});
  await s.relationships.create(pair.access,{room,members:[B]});
  const packet={room,rev:1,clientId:uuid(),envelope:"YWJj"};
  const message=await s.delivery.send(pair.access,packet);
  await s.renameDevice(pair.access,deviceA,"Synthetic phone");
  await s.revokeDevice(pair.access,revoked);
  const rotated=await s.rotate(pair.refresh);
  // The client and server tools come from the same PG17 service image.
  // Archive bytes never leave process memory or the disposable CI runner.
  const archive=spawnSync("docker",["exec",container,"pg_dump","-U","orbit_test",
    "-d","orbit_test","--schema="+schema,"--format=custom","--no-owner","--no-privileges"],
    {timeout:20_000,maxBuffer:8*1024*1024});
  assert.equal(archive.status,0,"pg_dump failed");
  assert.ok(archive.stdout.length>0);
  const restore=spawnSync("docker",["exec","-i",container,"pg_restore","-U","orbit_test",
    "-d",target,"--exit-on-error","--no-owner","--no-privileges"],
    {input:archive.stdout,timeout:20_000,maxBuffer:8*1024*1024});
  assert.equal(restore.status,0,"pg_restore failed");
  const targetUrl=new URL(real);
  targetUrl.pathname="/"+target;
  restored=postgres(targetUrl.toString(),{schema});
  await migrate(restored); // migration ledger must restore cleanly
  const recovered=sessions(restored);
  assert.equal((await recovered.delivery.sync(b.access,{room,after:0})).events[0].id,message.event.id);
  assert.equal((await recovered.delivery.send(rotated.access,packet)).duplicate,true);
  assert.equal((await recovered.delivery.send(rotated.access,{...packet,clientId:uuid()})).event.seq,2);
  assert.equal((await recovered.devices(rotated.access)).find(d=>d.id===deviceA).label,"Synthetic phone");
  for(const access of [old.access,pair.access])
    await assert.rejects(recovered.delivery.sync(access,{room}),e=>e.code==="sign_in");
  await assert.rejects(recovered.rotate(old.refresh),e=>e.code==="sign_in");
  // Verify the restored database accepts new isolated writes while the source
  // still has exactly the backed-up history. No production restoration.
  assert.equal((await s.delivery.sync(b.access,{room})).events.length,1);
});
