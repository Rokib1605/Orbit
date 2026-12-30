import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { startWorkerLoop } from "../worker-loop.mjs";

function clock() {
  let seq = 0;
  const pending = new Map();
  return {
    pending,
    schedule(fn, delay) { const id = ++seq; pending.set(id, {fn,delay}); return id; },
    cancel(id) { pending.delete(id); },
    fire() {
      assert.equal(pending.size, 1);
      const [id, entry] = pending.entries().next().value;
      pending.delete(id);
      entry.fn();
      return entry.delay;
    },
  };
}
const deferred = () => { let resolve; const promise = new Promise(r=>{resolve=r;}); return {resolve,promise}; };

test("single-flight worker schedules only after the active tick settles", async () => {
  const c = clock(), gate = deferred();
  let runs = 0;
  const worker = startWorkerLoop({...c, intervalMs: 100, run: async()=>{runs++; await gate.promise;}});
  assert.equal(c.fire(), 100);
  await turn();
  assert.equal(runs, 1);
  assert.equal(c.pending.size, 0);
  gate.resolve();
  await turn();
  assert.equal(c.pending.size, 1);
  await worker.stop();
  assert.equal(c.pending.size, 0);
  assert.equal(runs, 1);
});

test("stop drains active work and cannot schedule another tick", async () => {
  const c = clock(), gate = deferred();
  let finished = false;
  const worker = startWorkerLoop({...c, intervalMs: 100, run: ()=>gate.promise});
  c.fire();
  const stopped = worker.stop().then(()=>{finished=true;});
  await turn();
  assert.equal(finished, false);
  gate.resolve();
  await stopped;
  assert.equal(c.pending.size, 0);
  await worker.stop();
});

test("worker errors are reported once; subsequent tick still runs", async () => {
  const c = clock(), seen=[];
  let runs=0;
  const worker = startWorkerLoop({...c, intervalMs: 100, run: ()=>{
    if (++runs===1) throw Error("synthetic failure");
  },onError:error=>{seen.push(error.message);}});
  c.fire(); await turn();
  assert.deepEqual(seen,["synthetic failure"]);
  c.fire(); await turn();
  assert.equal(runs,2);
  assert.equal(c.pending.size,1);
  await worker.stop();
});

test("invalid worker interval fails closed", ()=>{
  for (const intervalMs of [0,-1,NaN,Infinity,1.5,2_147_483_648])
    assert.throws(()=>startWorkerLoop({run:()=>{},intervalMs}),/Invalid worker/);
});

test("rejecting diagnostics cannot break worker scheduling", async ()=>{
  const c=clock();
  const worker=startWorkerLoop({...c,intervalMs:10,run:()=>{throw Error("tick failed");},
    onError:async()=>{throw Error("diagnostic failure");}});
  c.fire(); await turn();
  assert.equal(c.pending.size,1);
  await worker.stop();
});
