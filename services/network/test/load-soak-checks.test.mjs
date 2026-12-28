import assert from "node:assert/strict";
import test from "node:test";
import { checkEcho, validReply, stream, converged } from "../../../scripts/load-soak-checks.mjs";

const event = {kind:"message",room:"one",seq:4,id:"e4",clientId:"c4",envelope:"packet"};
const request = {room:"one",clientId:"c4",envelope:"packet"};
const reply = result => ({version:1,result});
const sync = {room:"one",after:3,limit:1};
const page = {events:[event],next:4,more:false};

test("load driver rejects malformed successes, mismatched sends and stale tokens",()=>{
  const sent = {event,duplicate:false};
  assert.ok(validReply("send",request,reply(sent)));
  for (const body of [null,{},reply(null),reply([]),{version:2,result:sent},
    {...reply(sent),error:null},reply({...sent,duplicate:true})])
    assert.equal(validReply("send",request,body),false);
  for (const field of ["clientId","envelope","room"])
    assert.equal(validReply("send",request,reply({...sent,event:{...event,[field]:"wrong"}})),false);
  const old = {access:"old",refresh:"original"};
  assert.ok(validReply("refresh",old,reply({access:"new",refresh:"rotated"})));
  for (const pair of [{access:"",refresh:"new"},{access:"old",refresh:"new"},{access:"new",refresh:"original"}])
    assert.equal(validReply("refresh",old,reply(pair)),false);
  assert.ok(validReply("typing_set",{},reply({})));
  assert.ok(validReply("room_state",{},reply({typing:[],online:["a"]})));
  assert.equal(validReply("room_state",{},reply({typing:[],online:null})),false);
});

test("load sync checks room, sequence, page bounds and cursor progress",()=>{
  assert.ok(validReply("sync",sync,reply(page)));
  assert.ok(validReply("sync",sync,reply({events:[],next:3,more:false})));
  for (const change of [{next:5},{events:[],next:3,more:true},{events:[{...event,seq:5}]},
    {events:[{...event,room:"two"}]},{events:[event,{...event,seq:5}],next:5}])
    assert.equal(validReply("sync",sync,reply({...page,...change})),false);
});

test("load echo waits for pagination and rejects missing or substituted events",()=>{
  assert.equal(checkEcho(event,page),"matched");
  assert.equal(checkEcho(event,{events:[],next:3,more:true}),"pending");
  assert.equal(checkEcho(event,{events:[],next:3,more:false}),"missing");
  for (const field of ["seq","id","clientId","envelope"])
    assert.equal(checkEcho(event,{...page,events:[{...event,[field]:"other"}]}),"missing");
});

test("room convergence requires every member, matching order and expected count",()=>{
  const view = events => {
    const history=stream();
    events.forEach(history.append);
    return history.finish();
  };
  const next={...event,seq:5,id:"e5",clientId:"c5"};
  const a=view([event,next]), b=view([event,{...next}]);
  assert.ok(converged([a,b],2));
  assert.equal(converged([a],2),false);
  assert.equal(converged([a,b],3),false);
  for (const events of [[event],[next,event],[event,event],
    [event,{...next,envelope:"different"}],[event,{...next,sender:"changed"}]])
    assert.equal(converged([a,b,view(events)],2),false);
});
