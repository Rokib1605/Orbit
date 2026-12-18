import test from "node:test";
import assert from "node:assert/strict";
import { outbox, applyPage, encode, decode } from "../apps/web/src/alpha/client.mjs";
import { store } from "../services/identity/store.mjs";

const id = () => crypto.randomUUID();
function memory() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key(i) { return [...map.keys()][i]; },
    getItem(k) { return map.get(k) ?? null; },
    setItem(k,v) { map.set(k,v); },
    removeItem(k) { map.delete(k); },
  };
}
test("a lost acknowledgement survives reload and five accounts converge without duplicates", async (t) => {
  const db = store(":memory:", Date.now, {alpha1:true});
  t.after(() => db.close());
  const people = ["Rokib","Nila","Maya","Ayan","Farhan"].map((name) => {
    const uid = db.account("test",name,name).id;
    const {access} = db.register(uid,{id:id(),publicKey:new Uint8Array(32),counter:0},"sample").tokens;
    const {session} = db.state(access);
    return {uid,session,access,call:(body) => db.deliver(access,{session,...body})};
  });
  const [me,...friends] = people;
  for (const p of friends) {
    const {token} = db.mutate(me.access,{op:"invite"});
    db.mutate(p.access,{op:"accept",code:token});
  }
  const room = me.call({op:"create", room:id(), members:friends.map((p) => p.uid)});
  const storage = memory(), q = outbox(storage,me.session);
  const original = q.enqueue(room.room,1,"চলো! Friday 🥭");
  await assert.rejects(q.drain([room],async (data) => {
    me.call(data);
    throw Error("offline");
  }),/offline/);
  const reload = outbox(storage,me.session);
  assert.equal(reload.pending()[0].clientId,original.clientId);
  reload.enqueue(room.room,1,"চলো! Friday 🥭");
  await Promise.all([reload.drain([room],me.call),q.drain([room],me.call)]);
  assert.equal(q.pending().length,0);
  for (const p of people) {
    const events = [];
    for (const after of [0,1]) {
      const page = p.call({op:"sync",room:room.room,after,limit:1});
      applyPage(events,room.room,page);
      assert.equal(page.more,after === 0);
    }
    assert.equal(decode(events[1].payload),"চলো! Friday 🥭");
    assert.notEqual(events[0].clientId,events[1].clientId);
    assert.equal(events[0].clientId,original.clientId);
  }
});
test("stale drafts await review, disappearing rooms purge, other rooms continue",async () => {
  const q = outbox(memory(),id()), a=id(), b=id(), c=id();
  const stale = q.enqueue(a,1,"first");
  q.enqueue(a,2,"second");
  q.enqueue(b,1,"other");
  q.enqueue(c,1,"gone");
  const calls = [];
  const result = await q.drain([{room:a,rev:2},{room:b,rev:1}],(data) => {
    calls.push(data.room);
    return {event:data};
  });
  assert.deepEqual(calls,[b]);
  assert.equal(result.issues.get(stale.clientId),"roster_changed");
  assert.deepEqual(q.pending().map((p) => decode(p.payload)),["first","second"]);
});
test("session namespaces, malformed entries, storage failure and invalid acknowledgements",async () => {
  const storage=memory(), q=outbox(storage,id()), other=outbox(storage,id()), room=id();
  storage.setItem(q.prefix+id(),"{");
  q.enqueue(room,1,"test");
  other.enqueue(room,1,"different");
  assert.equal(q.pending().length,1);
  const result = await q.drain([{room,rev:1}],(d) => ({event:{...d,room:id()}}));
  assert.equal(result.issues.size,1);
  assert.equal(q.pending().length,1);
  q.clear();
  assert.equal(other.pending().length,1);
  storage.setItem=()=>{ throw Error("quota"); };
  assert.throws(()=>q.enqueue(room,1,"preserve"),/quota/);
  assert.throws(()=>q.enqueue(room,1,"ব".repeat(3000)),/message_size/);
  assert.equal(decode(encode("a".repeat(8192))).length,8192);
});
test("a partial page, wrong room, gap or stalled pagination cannot advance the cursor",() => {
  const room=id(), events=[{room,seq:1}];
  for (const page of [
    {events:[{room,seq:2},{room,seq:4}],next:4},
    {events:[{room:id(),seq:2}],next:2},
    {events:[{room,seq:2}],next:3},
    {events:[],next:1,more:true},
  ]) assert.throws(()=>applyPage(events,room,page),/sync_gap/);
  assert.equal(events.length,1);
});

test("preserve leading byte-order marks and Bangla in queued drafts on reload", () => {
  const storage = memory(), session = id(), room = id(), text = "\uFEFFবাংলা\n🙂";
  outbox(storage,session).enqueue(room,1,text);
  const restored = outbox(storage,session).pending();
  assert.equal(restored.length,1);
  assert.equal(decode(restored[0].payload),text);
});

test("a stale room list cannot discard a send created in another tab while fetching", async () => {
  const storage = memory(), session = id(), q = outbox(storage,session);
  const batch = q.pending(), other = outbox(storage,session);
  other.enqueue(id(),1,"just created");
  await q.drain([],() => assert.fail("No send in this batch"),batch);
  assert.equal(q.pending().length,1);
});
