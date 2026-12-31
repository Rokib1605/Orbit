#!/usr/bin/env node
// Disposable, synthetic, loopback-only PostgreSQL load driver. A new random
// schema is used per run; no production credentials, content or endpoints.
// Example: ADDA_DISPOSABLE_LOAD_ACK=1 ORBIT_TEST_DATABASE_URL=postgresql://...@127.0.0.1:55432/postgres \
//   node scripts/load-soak-pg.mjs --clients 500 --duration 30 --interval-ms 10000 --json out.json
import { validReply, checkEcho, stream, converged } from "./load-soak-checks.mjs";
import { randomUUID as uuid } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { performance, monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { testDatabase } from "../services/network/test/database-fixture.mjs";
import { sessions } from "../services/network/sessions.mjs";
import { createNetworkServer } from "../services/network/http.mjs";
import { startWorkerLoop } from "../services/network/worker-loop.mjs";

function options(argv) {
  const allowed = new Set(["clients","duration","interval-ms","json","refresh-every","worker-ms"]);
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
  const refreshEvery=bound("refresh-every",0,0,60),workerMs=bound("worker-ms",0,0,60000);
  if (intervalMs>=durationS*1000) throw Error("Duration must exceed client interval");
  if (refreshEvery && durationS*1000 < refreshEvery*intervalMs) throw Error("Duration too short for selected refresh cadence");
  if (workerMs && (workerMs<1000 || durationS*1000<Math.max(5000,workerMs*2)+workerMs+2000))
    throw Error("Duration too short for worker and scheduled job exercise");
  return {clients,durationS,intervalMs,json:values.json,refreshEvery,workerMs};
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
  const {clients,durationS,intervalMs,json,refreshEvery,workerMs}=options(process.argv.slice(2));
  requireDisposable();
  const cleanup=[];
  let server, timer,worker;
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
    for (const p of person) tokens.push(await s.issue({issuer:"test",subject:p.accountId,deviceId:p.deviceId}));
    let workerTicks=0,workerErrors=0,scheduledSeeded=0;
    if (workerMs) {
      const indexByAccount=new Map(person.map((p,i)=>[p.accountId,i]));
      const sendAt=new Date(Date.now()+Math.max(5000,workerMs*2)).toISOString();
      for (const room of rooms) {
        await s.scheduled.schedule(tokens[indexByAccount.get(room.members[0].accountId)].access,{
          room:room.id,clientId:uuid(),envelope:Buffer.from("synthetic scheduled packet").toString("base64url"),sendAt});
        scheduledSeeded++;
      }
    }
    server=createNetworkServer(s,{host:"127.0.0.1",port:0});
    const {port}=await server.listen();
    const base=`http://127.0.0.1:${port}`;
    const samples={send:[],sync:[],typing_set:[],room_state:[]},errors={},refreshSamples=[];
    let limited=0,attempted=0,refreshAttempted=0;
    const limitResponses = {};
    const workerDurations = [];
    function recordLimit(operation, status) {
      limited++;
      const key = operation + ":" + status;
      limitResponses[key] = (limitResponses[key] ?? 0) + 1;
    }
    const rotations=Array(clients).fill(0);
    const error=(key)=>errors[key]=(errors[key]??0)+1;
    async function request(access,op,data) {
      attempted++;
      const started=performance.now();
      try {
        const response=await fetch(base+"/v1/rpc",{method:"POST",signal:AbortSignal.timeout(15000),headers:{"content-type":"application/json",authorization:`Bearer ${access}`},body:JSON.stringify({version:1,op,data})});
        const body=await response.json();
        if (body?.error?.code==="rate_limited") {recordLimit(op,response.status);return null;}
        if (!response.ok || body?.error) {error(op+":"+(body?.error?.code??response.status));return null;}
        if (response.status!==200 || !validReply(op,data,body)) {
          error(op+":invalid_reply");return null;
        }
        samples[op].push(performance.now()-started);
        return body.result;
      } catch {error(op+":network");return null;}
    }
    async function rotate(pair) {
      refreshAttempted++;
      const started=performance.now();
      try {
        const response=await fetch(base+"/v1/session/refresh",{method:"POST",signal:AbortSignal.timeout(15000),headers:{"content-type":"application/json"},body:JSON.stringify({refresh:pair.refresh})});
        const body=await response.json();
        if (body?.error?.code==="rate_limited") {recordLimit("refresh",response.status);error("refresh:rate_limited");return null;}
        const next=body.result;
        if (response.status!==200 || !validReply("refresh",pair,body)) {error("refresh:"+(body?.error?.code??response.status));return null;}
        refreshSamples.push(performance.now()-started);
        return next;
      } catch {error("refresh:network");return null;}
    }
    const envelope=Buffer.from("synthetic load packet").toString("base64url");
    const lag = monitorEventLoopDelay({resolution:10});
    lag.enable();
    const start=performance.now(),deadline=start+durationS*1000,cpu0=process.cpuUsage();
    let peakRss=process.memoryUsage().rss;
    const observe=()=>{peakRss=Math.max(peakRss,process.memoryUsage().rss);};
    timer=setInterval(observe,1000);
    if (workerMs) worker=startWorkerLoop({intervalMs:workerMs,run:async()=>{
      const tick = performance.now();
      try {
        await s.workers.runOnce({});
        workerTicks++;
      } finally {
        workerDurations.push(performance.now()-tick);
      }
    },onError:()=>{workerErrors++;error("worker:tick");}});
    let verifiedEchoes=0;
    const readers=person.map(()=>({cursor:0,history:stream()}));
    const counts=new Map(rooms.map(room=>[room.id,workerMs?1:0]));
    const cycles=Array(clients).fill(0);
    await Promise.all(person.map(async (p,i)=>{
      const room=roomByAccount.get(p.accountId);
      const pending=[];
      const reader=readers[i];
      let pair=tokens[i];
      await sleep(Math.floor(i*intervalMs/clients));
      while (performance.now()<deadline) {
        const cycle=performance.now();
        if (refreshEvery && (cycles[i]+1)%refreshEvery===0) {
          const next=await rotate(pair);
          if (!next) break; // never replay an ambiguously consumed refresh token
          pair=next;tokens[i]=next;rotations[i]++;
        }
        const access=pair.access;
        await request(access,"typing_set",{room});
        const sent=await request(access,"send",{room,rev:1,clientId:uuid(),envelope});
        if (sent) {
          pending.push(sent.event);
          counts.set(room,counts.get(room)+1);
        }
        const page=await request(access,"sync",{room,after:reader.cursor,limit:50});
        if (page) {
          reader.cursor=page.next;
          page.events.forEach(reader.history.append);
          while (pending.length) {
            const status=checkEcho(pending[0],page);
            if (status==="pending") break;
            if (status==="matched") verifiedEchoes++;
            else error("sync:missing_echo");
            pending.shift();
          }
        }
        await request(access,"room_state",{room});
        cycles[i]++;
        const delay=Math.min(intervalMs-(performance.now()-cycle),deadline-performance.now());
        if (delay>0) await sleep(delay);
      }
      if (pending.length) error("sync:unverified_echo");
    }));
    await worker?.stop();worker=null;
    let scheduledSent=0,scheduledFailed=0;
    if (workerMs) {
      const {rows}=await db.transaction(c=>c.query("SELECT status,count(*)::int AS n FROM orbit_scheduled GROUP BY status"));
      scheduledSent=rows.find(r=>r.status==="sent")?.n??0;
      scheduledFailed=rows.find(r=>r.status==="failed")?.n??0;
      if (scheduledSent!==scheduledSeeded||scheduledFailed||!workerTicks)error("worker:scheduled_not_all_sent");
    }
    if (refreshEvery && rotations.some(n=>n===0)) error("refresh:client_not_exercised");
    clearInterval(timer);timer=null;observe();
    lag.disable();
    const eventLoopDelayMs = {
      resolutionMs:10,
      p95:lag.percentile(95)/1e6,
      p99:lag.percentile(99)/1e6,
      max:lag.max/1e6
    };
    const elapsedMs=Math.round(performance.now()-start),cpu=process.cpuUsage(cpu0);
    const successful=Object.values(samples).reduce((n,v)=>n+v.length,0);
    // Drain the final tail after all writers and workers stop. Keep these
    // probes separate from timed RPC latency, throughput and CPU samples.
    const drainStart=performance.now();
    let probes=0,verifiedRooms=0,verifiedReaders=0;
    const index=new Map(person.map((p,i)=>[p.accountId,i]));
    for (const room of rooms) {
      const expected=counts.get(room.id);
      const views=await Promise.all(room.members.map(async member=>{
        const i=index.get(member.accountId),reader=readers[i];
        while (reader.cursor<expected) {
          const data={room:room.id,after:reader.cursor,limit:100};
          probes++;
          try {
            const response=await fetch(base+"/v1/rpc",{method:"POST",signal:AbortSignal.timeout(15000),
              headers:{"content-type":"application/json",authorization:"Bearer "+tokens[i].access},
              body:JSON.stringify({version:1,op:"sync",data})});
            const body=await response.json();
            if (response.status!==200 || !validReply("sync",data,body) || body.result.next<=reader.cursor) {
              error("drain:invalid_sync");break;
            }
            body.result.events.forEach(reader.history.append);
            reader.cursor=body.result.next;
            if (!body.result.more) break;
          } catch {error("drain:network");break;}
        }
        return reader.history.finish();
      }));
      if (converged(views,expected)) {verifiedRooms++;verifiedReaders+=views.length;}
      else error("drain:divergence");
    }
    const convergence={verifiedRooms,verifiedReaders,probes,elapsedMs:Math.round(performance.now()-drainStart)};
    const report={convergence,synthetic:true,loopbackOnly:true,database:"real disposable PostgreSQL",clients,rooms:rooms.length,durationS,intervalMs,elapsedMs,attemptedRpc:attempted,verifiedEchoes,successfulRpc:successful,rateLimited:limited,limitResponses,eventLoopDelayMs,errors,clientsExercised:cycles.filter(n=>n>0).length,minCycles:Math.min(...cycles),rpcPerSecond:Math.round(successful*10000/elapsedMs)/10,latencyMs:Object.fromEntries(Object.entries(samples).map(([k,v])=>[k,stats(v)])),applicationPeakRssMb:Math.round(peakRss/1048576),applicationCpuMs:Math.round((cpu.user+cpu.system)/1000),refresh:{everyCycles:refreshEvery,attempted:refreshAttempted,successful:refreshSamples.length,clientsRotated:rotations.filter(n=>n>0).length,minRotations:Math.min(...rotations),latencyMs:stats(refreshSamples)},worker:{intervalMs:workerMs,durationMs:stats(workerDurations),ticks:workerTicks,errors:workerErrors,scheduledSeeded,scheduledSent,scheduledFailed}};
    console.log(JSON.stringify(report,null,2));
    if (json) await writeFile(json,JSON.stringify(report,null,2)+"\n");
    if (Object.keys(errors).length || limited || successful!==attempted || refreshAttempted!==refreshSamples.length || report.clientsExercised!==clients) process.exitCode=1;
  } finally {
    if (timer) clearInterval(timer);
    try {await worker?.stop();await server?.close();} finally {for (const fn of cleanup.reverse()) await fn();}
  }
}
run().catch(()=>{console.error("Load test failed; use a disposable loopback database and valid options");process.exitCode=1;});
