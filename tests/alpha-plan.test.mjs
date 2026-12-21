import assert from "node:assert/strict";
import test from "node:test";
import { encode } from "../apps/web/src/alpha/client.mjs";
import { localTime, planText, project, proposal, reminder } from "../apps/web/src/alpha/plan.mjs";

const room = {kind:"group",rev:1,members:["a","b","c","d","e"]};
const start = Date.UTC(2027,0,1,12);
const when = start + 3600000;
function log() {
  const events = [];
  function append(sender,type,extra={}) {
    const seq=events.length+1;
    const action = type === "propose" ? proposal("শুক্রবারের আড্ডা",when,start)
      : { type, id:"1", ...extra };
    events.push({id:String(seq),sender,seq,rev:1,at:start+seq,payload:encode(planText(action))});
  }
  append("a","propose");
  return {events,append,view:() => project(events,room,start).plan};
}
test("Dhaka local time and invalid calendar dates",() => {
  assert.equal(localTime("2027-01-01T19:00"),when);
  for (const s of ["2027-02-29T10:10","2027-04-31T18:20","x","2027-01-01T24:00"])
    assert.ok(Number.isNaN(localTime(s)));
  assert.throws(()=>proposal("today",start,start),/bad_plan/);
  assert.throws(()=>proposal(" ",when,start),/bad_plan/);
});
test("one response per member, host-only confirmation requires a second yes, host-only cancellation",() => {
  const {append,view}=log();
  append("a","confirm");
  assert.equal(view().confirmed,false);
  append("b","vote",{choice:"maybe"});
  append("b","vote",{choice:"yes"});
  append("c","vote",{choice:"no"});
  append("x","vote",{choice:"yes"});
  append("d","vote",{choice:"yes",id:"another"});
  assert.deepEqual([...view().votes],[["a","yes"],["b","yes"],["c","no"]]);
  append("b","confirm");
  assert.equal(view().confirmed,false);
  append("a","confirm");
  append("c","cancel");
  assert.equal(view().confirmed,true);
  append("a","cancel");
  assert.equal(view(),null);
});
test("roster changes, direct rooms and expiry retire a plan, invalid payloads never become votes",() => {
  const {events,view}=log();
  events.push({id:"2",sender:"c",rev:1,at:start+2,payload:encode("\0orbit/plan/1:{")});
  assert.equal(view().votes.size,1);
  assert.equal(project(events,{...room,rev:2},start).plan,null);
  assert.equal(project(events,{...room,kind:"direct"},start).plan,null);
  assert.equal(project(events,room,when).plan,null);
});
test("reminder windows respect mute, confirmation and participation before and after reconnect",() => {
  const {append,view}=log();
  assert.equal(reminder(view(),"a",when-420000,false),"");
  append("b","vote",{choice:"yes"});
  append("a","confirm");
  const p=view();
  assert.equal(reminder(p,"a",when-1800001,false),"");
  assert.match(reminder(p,"b",when-1800000,false),/30 minutes/);
  assert.match(reminder(p,"b",when-600000,false),/10 minutes/);
  assert.equal(reminder(p,"c",when-1,false),"");
  assert.equal(reminder(p,"b",when-1,true),"");
  assert.equal(reminder(p,"b",when,false),"");
});
