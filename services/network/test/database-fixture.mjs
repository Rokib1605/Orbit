import {randomUUID as uuid} from "node:crypto";
import pg from "pg";
import {PGlite} from "@electric-sql/pglite";
import {migrate,postgres} from "../database.mjs";

export async function testDatabase(t) {
  const real=process.env.ORBIT_TEST_DATABASE_URL;
  let db,cleanup;
  if (real) {
    if (!["127.0.0.1","localhost","[::1]"].includes(new URL(real).hostname))
      throw new Error("Use only a disposable local PostgreSQL instance");
    const schema="orbit_test_"+uuid().replaceAll("-","");
    const admin=new pg.Client({connectionString:real,connectionTimeoutMillis:5000});
    await admin.connect();
    try {await admin.query("CREATE SCHEMA "+schema);}
    catch(e) {await admin.end();throw e;}
    db=postgres(real,{schema});
    cleanup=async()=>{try{await admin.query("DROP SCHEMA "+schema+" CASCADE");}finally{await admin.end();}};
  } else {
    // Fresh in-memory database per test. The delivery restart harness
    // intentionally retains its separate disk-backed PGlite data directory.
    // B75-C: in-memory disposable embedded database (no
    // per-test disk dir on the small /tmp tmpfs, no rm
    // cleanup), with the same 10s statement_timeout
    // setting postgres() enforces on real PG (pool
    // default + SET LOCAL in transaction()), so embedded
    // runs see identical timeout configuration. PGlite
    // cannot interrupt a running WASM statement (probed:
    // pg_sleep/busy query ran past a 1s local timeout),
    // so enforcement remains a real-PG property; this is
    // configuration parity, not an embedded kill switch.
    // Disk restart persistence is retained where it is
    // the subject under test (delivery.test.mjs harness,
    // b75-c-privacy-embedded BC75-4), not here.
    const raw=new PGlite();
    db={transaction:work=>raw.transaction(async q=>{
      await q.query("SET LOCAL statement_timeout = '10s'");
      return work(q);
    }),close:()=>raw.close()};
    cleanup=async()=>{};
  }
  t.after(async()=>{try{await db.close();}finally{await cleanup?.();}});
  await migrate(db);
  return db;
}
