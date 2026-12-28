// REV13 (PR #17) tests hand-ported onto B35 union (B36-D).
// One adaptation: union database.mjs URL allowlist already refuses
// options/statement_timeout params but with its own error message,
// so the URL test accepts either message. PG-gated test skips on
// embedded PGlite (no ORBIT_TEST_DATABASE_URL).
import assert from "node:assert/strict";
import test from "node:test";
import {randomUUID as uuid} from "node:crypto";
import {postgres,schemaVersion} from "../database.mjs";
import {testDatabase} from "./database-fixture.mjs";
import {sessions} from "../sessions.mjs";

test("database URL cannot override application-owned schema or statement timeout",()=>{
  for (const url of [
    "postgresql://localhost/test?options=-c%20search_path%3Dpublic",
    "postgresql://localhost/test?statement_timeout=0",
    "https://localhost/test",
  ]) assert.throws(()=>postgres(url,{schema:"orbit_test"}),/Invalid (PostgreSQL URL|connection string)/);
});

test("direct PostgreSQL snapshot keeps fixture schema and ten-second server timeout",{
  skip: !process.env.ORBIT_TEST_DATABASE_URL
},async t=>{
  const db=await testDatabase(t);
  assert.equal(typeof db.snapshot,"function");
  const {rows:[row]}=await db.snapshot("SELECT current_schema() AS schema,current_setting('statement_timeout') AS timeout");
  assert.match(row.schema,/^orbit_test_[a-f0-9]+$/);
  assert.equal(row.timeout,"10s");
  assert.equal((await db.snapshot("SELECT COUNT(*)::int AS n FROM orbit_migrations")).rows[0].n,schemaVersion);
  // A failed statement cannot poison the pooled connection for later work.
  await assert.rejects(db.snapshot("SELECT * FROM nonexistent_review_relation"));
  assert.equal((await db.snapshot("SELECT 1 AS n")).rows[0].n,1);
});

test("fresh activity skips redundant probes but stale or absent activity retains lock discipline",async t=>{
  const db=await testDatabase(t),accountId=uuid(),deviceId=uuid();
  await db.transaction(async c=>{
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",[accountId,accountId]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[deviceId,accountId]);
  });
  let now=Date.now(),sql=[];
  const instrumented={
    transaction:work=>db.transaction(c=>work({
      query:(statement,params)=>{sql.push(statement);return c.query(statement,params);}
    })),
  };
  const service=sessions(instrumented,()=>now),p=await service.issue({issuer:"test",subject:accountId,deviceId});
  const readActivity=()=>db.transaction(async c=>+(await c.query("SELECT last_seen_at FROM orbit_devices WHERE id=$1",[deviceId])).rows[0].last_seen_at);
  sql=[];
  await service.scope(p.access);
  assert.ok(sql.some(x=>x.includes("pg_try_advisory_xact_lock")));
  assert.ok(sql.some(x=>x.includes("SKIP LOCKED")));
  assert.equal(await readActivity(),now);
  sql=[];
  now+=60_000; // exact threshold still fresh
  await service.scope(p.access);
  assert.equal(sql.length,2); // session + device, both FOR SHARE
  assert.ok(sql.every(x=>x.includes("FOR SHARE")));
  assert.equal(await readActivity(),now-60_000);
  sql=[];
  now++;
  await service.scope(p.access);
  assert.ok(sql.some(x=>x.includes("pg_try_advisory_xact_lock")));
  assert.ok(sql.some(x=>x.includes("SKIP LOCKED")));
  assert.equal(await readActivity(),now);
});

test("admission uses one snapshot when available, fallback transaction otherwise, and never writes",async t=>{
  const db=await testDatabase(t),accountId=uuid(),deviceId=uuid();
  await db.transaction(async c=>{
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",[accountId,accountId]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[deviceId,accountId]);
  });
  const regular=sessions(db),pair=await regular.issue({issuer:"test",subject:accountId,deviceId});
  let snapshots=0,transactions=0;
  const withSnapshot=sessions({
    snapshot:(sql,params)=>{
      snapshots++;assert.match(sql,/^SELECT /);assert.doesNotMatch(sql,/FOR (SHARE|UPDATE)|UPDATE orbit/);
      return db.snapshot?.(sql,params) ?? db.transaction(c=>c.query(sql,params));
    },
    transaction:work=>{transactions++;return db.transaction(work);}
  });
  assert.deepEqual(await withSnapshot.admissionIdentity(pair.access),{accountId,deviceId});
  assert.equal(snapshots,1);assert.equal(transactions,0);
  assert.equal(await withSnapshot.admissionIdentity("malformed"),null);
  assert.equal(snapshots,1);
  assert.deepEqual(await sessions({transaction:work=>db.transaction(work)}).admissionIdentity(pair.access),{accountId,deviceId});
  assert.equal(await db.transaction(async c=>(await c.query("SELECT last_seen_at FROM orbit_devices WHERE id=$1",[deviceId])).rows[0].last_seen_at),null);
});
