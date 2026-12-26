#!/usr/bin/env node
// Disposable, synthetic, loopback-only PostgreSQL load driver. A new random
// schema is used per run; no production credentials, content or endpoints.
// Example: ADDA_DISPOSABLE_LOAD_ACK=1 ORBIT_TEST_DATABASE_URL=postgresql://...@127.0.0.1:55432/postgres \
//   node scripts/load-soak-pg.mjs --clients 500 --duration 30 --interval-ms 10000 --json out.json
import { randomUUID as uuid } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { testDatabase } from "../services/network/test/database-fixture.mjs";
import { sessions } from "../services/network/sessions.mjs";
import { createNetworkServer } from "../services/network/http.mjs";

function options(argv) {
  const allowed = new Set(["clients","duration","interval-ms","json"]);
  const values = {};
  for (let i=0; i<argv.length; i+=2) {
    const name=argv[i].replace(/^--/, "");
    if (!argv[i].startsWith("--") || !allowed.has(name) || Object.hasOwn(values,name) ||
        argv[i+1]===undefined || argv[i+1].startsWith("--")) throw Error("Invalid load option");
    values[name]=argv[i+1];
  }
  const bound=(key,fallback,min,max)=>{
    const value=Number(values[key]??fallback);
    if (!Number.isSafeInteger(value) || value<min || value>max) throw Error("Invalid "+key);
    return value;
  };
  const clients=bound("clients",50,2,500),durationS=bound("duration",30,5,600);
  const intervalMs=bound("interval-ms",10000,2100,60000);
  if (intervalMs>=durationS*1000) throw Error("Duration must exceed client interval");
  return {clients,durationS,intervalMs,json:values.json};
}
function requireDisposable() {
  if (process.env.ADDA_DISPOSABLE_LOAD_ACK!=="1" || !process.env.ORBIT_TEST_DATABASE_URL ||
      (process.env.ADDA_MODE && process.env.ADDA_MODE!=="lab")) throw Error("Disposable lab database and explicit acknowledgment required");
  const url=new URL(process.env.ORBIT_TEST_DATABASE_URL);
  if (!["postgres:","postgresql:"].includes(url.protocol) ||
      !["127.0.0.1","localhost","[::1]"].includes(url.hostname)) throw Error("Refusing non-loopback PostgreSQL");
}
function stats(values) {
  if (!values.length) return {n:0};
  const ordered=values.slice().sort((a,b)=>a-b);
  const q=(p)=>Math.round(ordered[Math.min(ordered.length-1,Math.floor(p*ordered.length))]*10)/10;
  return {n:ordered.length,p50:q(.5),p95:q(.95),p99:q(.99),max:q(1)};
}
async function run() {
  const {clients,durationS,intervalMs,json}=options(process.argv.slice(2));
  requireDisposable();
  const cleanup=[];
  let server, timer;
  try {
    const db=await testDatabase({after:fn=>cleanup.push(fn)});
    const person=Array.from({length:clients},()=>({accountId:uuid(),deviceId:uuid()}));
    const rooms=[];
    for (let i=0;i<clients;i+=16) {
      // A trailing singleton is merged into the previous room (max 17).
      const members=person.slice(i,i+16);
      if (members.length===1 && rooms.length) rooms.at(-1).members.push(members[0]);
      else rooms.push({id:uuid(),members});
    }
    const roomByAccount=new Map(rooms.flatMap(r=>r.members.map(p=>[p.accountId,r.id])));
    await db.transaction(async c=>{
      for (const p of person) {
        await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",[p.accountId,p.accountId]);
        await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[p.deviceId,p.accountId]);
      }
      for (const r of rooms) {
        await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",[r.id,r.members[0].accountId]);
        for (const p of r.members) await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",[r.id,p.accountId]);
      }
    });
    const s=sessions(db),tokens=[];
    for (const p of person) tokens.push((await s.issue({issuer:"test",subject:p.accountId,deviceId:p.deviceId})).access);
    server=createNetworkServer(s,{host:"127.0.0.1",port:0});
    const {port}=await server.listen();
    const base=`http://127.0.0.1:${port}`;
    const samples={send:[],sync:[],typing_set:[],room_state:[]},errors={};
    let limited=0,attempted=0;
    const error=(key)=>errors[key]=(errors[key]??0)+1;
    async function request(access,op,data) {
      attempted++;
      const started=performance.now();
      try {
        const response=await fetch(base+"/v1/rpc",{method:"POST",signal:AbortSignal.timeout(15000),headers:{"content-type":"application/json",authorization:`Bearer ${access}`},body:JSON.stringify({version:1,op,data})});
        const body=await response.json();
        if (body?.error?.code==="rate_limited") {limited++;return null;}
        if (!response.ok || body?.error) {error(op+":"+(body?.error?.code??response.status));return null;}
        samples[op].push(performance.now()-started);
        return body.result;
      } catch {error(op+":network");return null;}
    }
    const envelope=Buffer.from("synthetic load packet").toString("base64url");
    const start=performance.now(),deadline=start+durationS*1000,cpu0=process.cpuUsage();
    let peakRss=process.memoryUsage().rss;
    const observe=()=>{peakRss=Math.max(peakRss,process.memoryUsage().rss);};
    timer=setInterval(observe,1000);
    const cycles=Array(clients).fill(0);
    await Promise.all(person.map(async (p,i)=>{
      const room=roomByAccount.get(p.accountId),access=tokens[i];
      let cursor=0;
      await sleep(Math.floor(i*intervalMs/clients));
      while (performance.now()<deadline) {
        const cycle=performance.now();
        await request(access,"typing_set",{room});
        await request(access,"send",{room,rev:1,clientId:uuid(),envelope});
        const page=await request(access,"sync",{room,after:cursor,limit:50});
        if (page && Number.isInteger(page.next)) cursor=page.next;
        await request(access,"room_state",{room});
        cycles[i]++;
        const delay=Math.min(intervalMs-(performance.now()-cycle),deadline-performance.now());
        if (delay>0) await sleep(delay);
      }
    }));
    clearInterval(timer);timer=null;observe();
    const elapsedMs=Math.round(performance.now()-start),cpu=process.cpuUsage(cpu0);
    const successful=Object.values(samples).reduce((n,v)=>n+v.length,0);
    const report={synthetic:true,loopbackOnly:true,database:"real disposable PostgreSQL",clients,rooms:rooms.length,durationS,intervalMs,elapsedMs,attemptedRpc:attempted,successfulRpc:successful,rateLimited:limited,errors,clientsExercised:cycles.filter(n=>n>0).length,minCycles:Math.min(...cycles),rpcPerSecond:Math.round(successful*10000/elapsedMs)/10,latencyMs:Object.fromEntries(Object.entries(samples).map(([k,v])=>[k,stats(v)])),applicationPeakRssMb:Math.round(peakRss/1048576),applicationCpuMs:Math.round((cpu.user+cpu.system)/1000)};
    console.log(JSON.stringify(report,null,2));
    if (json) await writeFile(json,JSON.stringify(report,null,2)+"\n");
    if (Object.keys(errors).length || limited || successful!==attempted || report.clientsExercised!==clients) process.exitCode=1;
  } finally {
    if (timer) clearInterval(timer);
    try {await server?.close();} finally {for (const fn of cleanup.reverse()) await fn();}
  }
}
run().catch(()=>{console.error("Load test failed; use a disposable loopback database and valid options");process.exitCode=1;});
