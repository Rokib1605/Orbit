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
    const raw=new PGlite();
    db={transaction:work=>raw.transaction(work),close:()=>raw.close()};
  }
  t.after(async()=>{try{await db.close();}finally{await cleanup?.();}});
  await migrate(db);
  return db;
}
