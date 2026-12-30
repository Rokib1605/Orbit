import assert from "node:assert/strict";
import test from "node:test";
import {createRefreshLimiter} from "../refresh-limiter.mjs";

test("global refresh ceiling rejects before allocating new token buckets",()=>{
  const x=createRefreshLimiter({clock:()=>100,globalLimit:4,maxKeys:10});
  let admitted=0;
  for(let i=0;i<10000;i++) if(x.allow("synthetic-"+i)) admitted++;
  assert.equal(admitted,4);
  assert.equal(x.trackedKeys(),4);
});

test("per-token rejections do not exhaust the global allowance",()=>{
  const x=createRefreshLimiter({clock:()=>100,perToken:2,globalLimit:4});
  assert.equal(x.allow("token-a"),true);
  assert.equal(x.allow("token-a"),true);
  for(let i=0;i<100;i++) assert.equal(x.allow("token-a"),false);
  assert.equal(x.allow("token-b"),true);
  assert.equal(x.allow("token-c"),true);
  assert.equal(x.allow("token-d"),false);
});

test("hard key cap preserves active buckets and expires old entries",()=>{
  let now=100;
  const x=createRefreshLimiter({clock:()=>now,maxKeys:2,globalLimit:10,perToken:1,windowMs:10});
  assert.equal(x.allow("one"),true);
  assert.equal(x.allow("two"),true);
  assert.equal(x.allow("three"),false);
  assert.equal(x.allow("one"),false);
  assert.equal(x.trackedKeys(),2);
  now+=10;
  assert.equal(x.allow("three"),true);
  assert.equal(x.trackedKeys(),1);
  assert.equal(x.allow("one"),true);
  assert.equal(x.trackedKeys(),2);
});
