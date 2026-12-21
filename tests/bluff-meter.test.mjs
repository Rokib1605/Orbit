import test from 'node:test';
import assert from 'node:assert/strict';
import {startRound,transition,publicRound} from '../packages/contracts/bluff-meter.mjs';
const fresh=()=>startRound({id:'r1',participants:['a','b','c'],subject:'a',deadline:1000},0);
const act=(r,a,type,choice,now=1)=>transition(r,a,{type,choice},now);
const ready=()=>['a','b','c'].reduce((r,a)=>act(r,a,'consent'),fresh());
test('requires unanimous consent and membership',()=>{
 let r=act(fresh(),'a','consent');
 assert.throws(()=>act(r,'b','vote','bluff'));
 assert.throws(()=>act(r,'outsider','consent'));
 r=act(r,'a','consent'); assert.equal(r.consent.length,1);
 assert.equal(ready().status,'voting');
});
test('hides individual votes and permits replacement before reveal',()=>{
 let r=act(ready(),'b','vote','truth');
 assert.equal(publicRound(r).votes,undefined);
 assert.equal(publicRound(r).bluffPercent,undefined);
 r=act(r,'b','vote','bluff');
 assert.throws(()=>act(r,'a','vote','truth'));
 r=act(r,'c','vote','truth');
 assert.equal(publicRound(r).bluffPercent,50);
 assert.equal(publicRound(r).votes,undefined);
 assert.deepEqual(act(r,'c','vote','bluff'),r);
});
test('withdrawal or expiry clears pending votes',()=>{
 const r=act(ready(),'b','vote','bluff');
 for(const cancelled of [act(r,'a','withdraw'),act(r,'c','vote','truth',1000)]){
  assert.equal(cancelled.status,'cancelled'); assert.deepEqual(cancelled.votes,[]);
 }
});
test('all skip is not a zero percent result',()=>{
 const r=act(act(ready(),'b','vote','skip'),'c','vote','skip');
 assert.equal(publicRound(r).bluffPercent,null);
});
