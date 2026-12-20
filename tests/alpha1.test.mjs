import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID as uuid } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { store } from "../services/identity/store.mjs";
import { listenLab } from "../services/identity/server.mjs";

const credential = () => ({ id: uuid(), publicKey: new Uint8Array(32), counter: 0 });
const encode = (text) => Buffer.from(text).toString("base64url");
const send = (room, text = "চলো! 🌊") => ({
  op: "send", room, rev: 1, clientId: uuid(), payload: encode(text),
});
const sync = (room, after = 0, limit = 50) => ({ op: "sync", room, after, limit });
function setup(t, persist = false) {
  const dir = persist ? mkdtempSync(join(tmpdir(), "orbit-alpha-")) : null;
  const path = dir ? join(dir, "test.sqlite") : ":memory:";
  let time = Date.now();
  const open = () => store(path, () => time, { alpha1: true });
  let s = open();
  t.after(() => {
    s.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  const enroll = (id) => {
    const { tokens, code } = s.register(id, credential(), "Test");
    const { access, refresh } = tokens;
    return { id, access, refresh, code, session: s.state(access).session };
  };
  const profiles = ["Rokib", "Nila", "Farhan", "Maya", "Ayan", "Guest"]
    .map((name) => enroll(s.account("fixture", name, name).id));
  const [a,b,c,d,e,x] = profiles;
  function connect(one, two) {
    const { token } = s.mutate(one.access, { op: "invite" });
    s.mutate(two.access, { op: "accept", code: token });
  }
  for (const p of [b,c,d,e]) connect(a, p);
  const call = (user, data) => s.deliver(user.access, { session: user.session, ...data });
  const create = (...peers) => call(a, {
    op: "create", room: uuid(), members: peers.map((p) => p.id),
  }).room;
  return {
    a,b,c,d,e,x,profiles,enroll,connect,call,create,path,
    get s() { return s; },
    restart() { s.close(); s = open(); },
    advance(ms) { time += ms; },
  };
}

test("five people converge across pagination, replies, a lost response and restart", (t) => {
  const { a,b,c,d,e,call,create,restart,profiles } = setup(t, true);
  const room = create(b,c,d,e);
  const original = send(room);
  const { event } = call(a, original);
  const reply = { ...send(room, "I’m in"), reply: event.id };
  const answer = call(b, reply);
  const first = call(e, sync(room, 0, 1));
  assert.equal(first.more, true);
  assert.equal(first.next, 1);
  assert.equal(first.events[0].sender, a.id);
  restart();
  assert.equal(call(b, reply).event.id, answer.event.id);
  for (const p of [c,d,e]) call(p, send(room));
  const page = call(e, sync(room, first.next));
  assert.equal(page.next, 5);
  assert.equal(page.more, false);
  assert.equal(page.events[0].reply, event.id);
  assert.equal(call(e, sync(room, page.next)).events.length, 0);
  const combined = first.events.concat(page.events);
  for (const p of profiles.slice(0, 5))
    assert.deepEqual(call(p, sync(room)).events, combined);
  assert.equal(Buffer.from(combined[0].payload, "base64url").toString(), "চলো! 🌊");
});

test("retry keys distinguish identical intentional sends, conflicts and different senders", (t) => {
  const { a,b,c,call,create } = setup(t);
  const room = create(b,c);
  const data = { ...send(room), clientId: "c".repeat(32) };
  const first = call(a, data).event;
  assert.equal(call(a, data).event.id, first.id);
  assert.throws(() => call(a, { ...data, payload: encode("edited") }), /id_conflict/);
  assert.throws(() => call(a, { ...data, room: create(b) }), /id_conflict/);
  assert.equal(call(a, send(room)).event.seq, 2);
  assert.equal(call(b, data).event.seq, 3);
  assert.deepEqual(call(c, sync(room)).events.map((m) => m.seq), [1,2,3]);
});

test("create is retryable, only friends qualify, outsiders and cross-room replies fail", (t) => {
  const { a,b,c,x,call,create } = setup(t);
  const room = create(b,c);
  const retry = { op: "create", members: [c.id,b.id], room };
  assert.equal(call(a, retry).room, room);
  assert.throws(() => call(a, { ...retry, members: [b.id] }), /room_conflict/);
  assert.throws(() => create(x), /unavailable/);
  assert.throws(() => create(b,b), /invalid_request/);
  assert.throws(() => create(a), /invalid_request/);
  const direct = create(b);
  const message = call(a, send(direct)).event;
  assert.deepEqual(call(x, { op: "list" }).rooms, []);
  for (const op of [send(room), sync(room), sync(direct)])
    assert.throws(() => call(x, op), /unavailable/);
  assert.throws(() => call(a, { ...send(room), reply: message.id }), /bad_reply/);
  assert.throws(() => call(c, { ...send(room), sender: a.id }), /invalid_request/);
  assert.equal(call(b, sync(room)).next, 0);
});

test("a block retires the direct thread and preserves the existing shared group", (t) => {
  const { a,b,c,s,call,create,connect } = setup(t);
  const direct = create(b), group = create(b,c);
  assert.equal(call(b, { op: "create", members: [a.id], room: uuid() }).room, direct);
  call(b, send(direct));
  s.mutate(a.access, { op: "block", id: b.id });
  for (const p of [a,b]) {
    assert.throws(() => call(p, sync(direct)), /unavailable/);
    assert.throws(() => call(p, send(direct)), /unavailable/);
    assert.deepEqual(call(p, { op: "list" }).rooms.map((r) => r.room), [group]);
    call(p, send(group));
  }
  assert.throws(() => create(b));
  s.mutate(a.access, { op: "unblock", id: b.id });
  assert.throws(() => create(b));
  connect(a,b);
  assert.throws(() => call(a, sync(direct)));
  assert.equal(call(b, sync(create(b))).next, 0);
});

test("removed members lose reads and writes, stale sends stop, small groups close", (t) => {
  const { a,b,c,d,call,create } = setup(t);
  const room = create(b,c,d);
  const data = send(room);
  call(d, data);
  const remove = { op: "remove", rev: 1, room, member: d.id };
  assert.throws(() => call(b, remove));
  assert.throws(() => call(a, { ...remove, member: a.id }));
  assert.equal(call(a, remove).rev, 2);
  assert.throws(() => call(d, sync(room)), /unavailable/);
  assert.throws(() => call(d, data), /unavailable/);
  assert.throws(() => call(b, send(room)), /roster_changed/);
  assert.equal(call(b, { ...send(room), rev: 2 }).event.seq, 2);
  assert.ok(call(c, { ...remove, member: c.id, rev: 2 }).closed);
  assert.throws(() => call(a, sync(room)), /unavailable/);
});

test("pending, revoked, expired and stale sessions cannot deliver", (t) => {
  const { a,b,s,call,create,enroll,advance } = setup(t);
  const room = create(b), phone = enroll(a.id);
  assert.throws(() => call(phone, sync(room)), /awaiting_approval/);
  const id = s.state(a.access).devices.find((d) => !d.current).id;
  s.mutate(a.access, { op: "approve", id, code: phone.code });
  call(phone, send(room));
  assert.throws(() => call(phone, { ...send(room), session: a.session }), /session_changed/);
  s.mutate(a.access, { op: "revoke", id });
  assert.throws(() => call(phone, sync(room)), /sign_in/);
  assert.throws(() => call(phone, send(room)), /sign_in/);
  assert.equal(call(a, sync(room)).next, 1);
  advance(600001);
  assert.throws(() => call(a, { op: "list" }), /sign_in/);
  assert.equal(call({ ...a, ...s.rotate(a.refresh) }, sync(room)).next, 1);
});

test("malformed sizes, fields and cursors fail without allocating a sequence", (t) => {
  const { a,b,call,create } = setup(t);
  const room = create(b);
  for (const payload of ["", "abc=", "a", 1, null, "A".repeat(10924)])
    assert.throws(() => call(a, { ...send(room), payload }), /invalid_request/);
  for (const bad of [sync(room,-1), sync(room,0,0), sync(room,0,101), sync(room,0.3),
    { ...send(room), clientId: "bad" }, { ...send(room), text: "unexpected" }])
    assert.throws(() => call(a, bad), /invalid_request/);
  assert.throws(() => call(a, sync(room, 1)), /cursor_ahead/);
  assert.equal(call(a, { ...send(room), payload: encode("x".repeat(8192)) }).event.seq, 1);
});

async function httpLab(t, path, alpha1, watchTimeout) {
  // Existing test sessions come from setup(). No OAuth or WebAuthn calls here.
  const { server, origin } = await listenLab({ fixture: true, path, alpha1, watchTimeout }, {}, {});
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return async (p, data, overrides = {}) => {
    const scope = alpha1 ? "alpha1" : "fixture";
    const res = await fetch(origin + "/v1/alpha/delivery", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        origin,
        cookie: "__Host-orbit-" + scope + "-access=" + p.access,
        ...overrides,
      },
      body: JSON.stringify({ session: p.session, ...data }),
    });
    assert.equal(res.headers.get("cache-control"), "no-store");
    return { status: res.status, body: await res.json() };
  };
}

test("HTTP is opt-in, fixture only and bound to the matching session and origin", async (t) => {
  const { a,b,path } = setup(t, true);
  await assert.rejects(listenLab({ alpha1: true }, {}, {}), /fixture_required/);
  const disabled = await httpLab(t, path, false);
  const list = { op: "list" };
  assert.equal((await disabled(a, list)).status, 404);
  const call = await httpLab(t, path, true);
  assert.equal((await call(a, list, { origin: "https://example.invalid" })).status, 403);
  assert.equal((await call(a, list, { cookie: "" })).status, 401);
  assert.equal((await call(a, list, { cookie: "__Host-orbit-fixture-access=" + a.access })).status, 401);
  assert.equal((await call(a, { ...list, session: b.session })).status, 409);
  assert.equal((await call(a, list)).status, 200);
});

test("HTTP simultaneous retries commit once and a second session catches up", async (t) => {
  const { a,b,c,d,e,x,path } = setup(t, true);
  const call = await httpLab(t, path, true);
  const room = uuid();
  const created = await call(a, { op: "create", room, members: [b,c,d,e].map((p) => p.id) });
  assert.equal(created.status, 200);
  const data = send(room);
  const replies = await Promise.all(Array.from({ length: 8 }, () => call(a, data)));
  assert.ok(replies.every((r) => r.status === 200));
  assert.equal(new Set(replies.map((r) => r.body.event.id)).size, 1);
  const sent = await Promise.all([b,c,d,e].map((p) => call(p, send(room))));
  assert.deepEqual(sent.map((r) => r.body.event.seq).sort(), [2,3,4,5]);
  for (const p of [a,b,c,d,e]) {
    const response = await call(p, sync(room));
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.events.map((m) => m.seq), [1,2,3,4,5]);
  }
  assert.equal((await call(x, sync(room))).status, 403);
});

test("receipts survive restart, ignore older devices and count only unread incoming messages", (t) => {
  const { a,b,c,d,x,call,create,restart } = setup(t, true);
  const room = create(b,c,d);
  const read = (through) => ({ op: "read", room, rev: 1, through });
  const list = (u) => call(u, { op: "list" }).rooms[0];
  for (const p of [a,b,a,c]) call(p, send(room));
  assert.equal(list(a).unread, 2);
  for (const bad of [-1,0,1.25,5,"1"]) assert.throws(() => call(a, read(bad)), /invalid_request/);
  assert.throws(() => call(x, read(1)), /unavailable/);
  assert.throws(() => call(a, { ...read(1), uid:b.id }), /invalid_request/);
  assert.equal(call(a, read(3)).through, 3);
  restart();
  assert.equal(call(a, read(1)).through, 3);
  assert.equal(list(a).unread, 1);
  assert.equal(list(b).people.find((p) => p.uid === a.id).through, 3);
  call(d, read(4));
  assert.equal(list(d).unread, 0);
  call(a, { op: "remove", room, rev: 1, member:d.id });
  assert.ok(!list(b).people.some((p) => p.uid === d.id));
  assert.throws(() => call(d, read(4)), /unavailable/);
  assert.throws(() => call(a, read(4)), /roster_changed/);
});

test("live HTTP wakes on send, receipt and removal, without disclosing another room", async (t) => {
  const { a,b,c,d,x,path,create } = setup(t, true);
  const room = create(b,c,d), secret = create(c);
  const call = await httpLab(t,path,true,700);
  const stamp = async (p) => (await call(p,{ op:"list" })).body.stamp;
  const watch = (p, value) => call(p, { op:"watch", stamp:value });
  const initial = await stamp(d);
  const waiting = watch(d,initial);
  await call(a, send(secret));
  assert.equal(await stamp(d), initial);
  await call(b, send(room));
  const result = (await waiting).body;
  assert.equal(result.changed, true);
  assert.deepEqual(result.rooms.map((r) => r.room),[room]);
  assert.equal(result.rooms[0].unread, 1);
  assert.ok(!JSON.stringify(result).includes("payload"));
  const receipt = watch(b, await stamp(b));
  await call(d,{ op:"read", room, rev:1, through:1 });
  assert.equal((await receipt).body.rooms[0].people.find((p) => p.uid === d.id).through,1);
  const removed = watch(d,await stamp(d));
  await call(a,{ op:"remove", room, rev:1, member:d.id });
  assert.deepEqual((await removed).body.rooms, []);
  const outsider = await stamp(x);
  assert.deepEqual((await watch(x, outsider)).body,{changed:false, stamp:outsider});
  assert.equal((await watch(x, "bad")).status,400);
  assert.equal((await call(x, { op:"watch", stamp:outsider, session:a.session })).status,409);
});

test("an in-flight watch rechecks the session at timeout even for out-of-process revocation", async (t) => {
  const { a,s,path } = setup(t,true);
  const call = await httpLab(t,path,true,150);
  const { stamp } = (await call(a,{op:"list"})).body;
  const pending = call(a,{op:"watch",stamp});
  await new Promise((resolve) => setTimeout(resolve,30));
  s.mutate(a.access,{op:"logout"});
  const res = await pending;
  assert.equal(res.status,401);
  assert.equal(res.body.code,"sign_in");
});

test("bounded watchers release disconnected clients, reject excess and skip unrelated wakeups", async () => {
  const { EventEmitter } = await import("node:events");
  const { watchers } = await import("../services/alpha/watch.mjs");
  const live = watchers(1000), res = new EventEmitter();
  let changed = false;
  const start = () => live.wait("session", () => ({changed}), res);
  const first = [start(),start(),start(),start()];
  assert.throws(start, /slow_down/);
  live.notify();
  assert.equal(live.size,4);
  res.emit("close");
  assert.deepEqual(await Promise.all(first),[null,null,null,null]);
  const next = start();
  changed = true;
  live.notify();
  assert.deepEqual(await next,{changed:true});
  assert.equal(live.size,0);
  assert.equal(res.listenerCount("close"),0);
});

test("chat assets are limited to the synthetic Alpha 1 origin", async (t) => {
  for (const alpha1 of [true,false]) {
    const { server, origin } = await listenLab({ fixture:true,alpha1 }, {}, {});
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const home = await (await fetch(origin)).text();
    assert.equal(home.includes('data-alpha="1"'),alpha1);
    for (const path of ["/alpha","/alpha/ui.mjs","/alpha/client.mjs","/alpha/plan.mjs","/alpha/chat.css"]) {
      const res = await fetch(origin+path);
      assert.equal(res.status,alpha1 ? 200 : 404);
      assert.equal(res.headers.get("cache-control"),"no-store");
      if (alpha1) {
        assert.match(res.headers.get("content-type"),/text\/(javascript|css|html)/);
        assert.ok((await res.text()).length > 100);
      }
    }
    assert.equal((await fetch(origin+"/alpha/unknown")).status,404);
  }
});

test("150 HTTP sends in retry bursts yield 30 durable events, one per intent, across five accounts", async (t) => {
  const { a,b,c,d,e,path,create,restart,call } = setup(t,true);
  const room = create(b,c,d,e), peers = [a,b,c,d,e];
  const http = await httpLab(t,path,true);
  const unique = new Set();
  const expected = [];
  for (let i=0; i<30; ++i) {
    const sender = peers[i % peers.length];
    const data = send(room,"শুক্রবার " + i);
    const burst = await Promise.all(Array.from({length:5},() => http(sender,data)));
    assert.deepEqual(burst.map((r) => r.status),[200,200,200,200,200]);
    const first = burst[0].body.event;
    assert.equal(first.seq,i+1);
    assert.equal(first.sender,sender.id);
    assert.equal(first.payload,data.payload);
    for (const r of burst) assert.deepEqual(r.body.event,first);
    unique.add(first.id);
    expected.push(first);
  }
  assert.equal(unique.size,30);
  restart();
  for (const peer of peers) assert.deepEqual(call(peer,sync(room)).events.map((row) => ({...row})),expected);
});

test("simultaneous two-sided direct opens and out-of-order read updates converge", async (t) => {
  const { a,b,path } = setup(t,true);
  const call = await httpLab(t,path,true);
  const opened = await Promise.all([a,b,a,b].map((who) =>
    call(who,{op:"create",room:uuid(),members:[who === a ? b.id : a.id]})));
  const room = opened[0].body.room;
  assert.ok(room);
  assert.ok(opened.every((r) => r.status === 200 && r.body.room === room));
  await Promise.all(Array.from({length:5},() => call(a,send(room))));
  await Promise.all([3,2,5,1,4].map((through) =>
    call(b,{op:"read",room,rev:1,through})));
  const view = (await call(b,{op:"list"})).body;
  assert.equal(view.rooms.length,1);
  assert.equal(view.rooms[0].seen,5);
  assert.equal(view.rooms[0].unread,0);
});

test("single-use phone code, rotation, trusted session, expiry and logout", (t) => {
  const f=setup(t,true);
  const { a,b,create,advance,enroll }=f;
  const room=create(b);
  const manage=(op,user=a) => f.s.phone.manage(user.access,{op,session:user.session});
  const redeem=(code) => f.s.phone.redeem({op:"pair",code});
  const list=(p) => f.s.deliver({phone:p.token},{op:"list",session:p.session});
  assert.throws(()=>manage("issue",enroll(a.id)),/awaiting_approval/);
  const old=manage("issue");
  advance(120001);
  assert.throws(()=>redeem(old.code),/invalid_code/);
  const fresh=manage("issue");
  const first=redeem(fresh.code);
  assert.throws(()=>redeem(fresh.code),/invalid_code/);
  assert.equal(list(first).rooms[0].room,room);
  assert.equal(manage("status").linked,true);
  assert.throws(()=>f.s.state(first.token),/sign_in/);
  assert.throws(()=>list({...first,session:a.session}),/session_changed/);
  const again=redeem(manage("issue").code);
  assert.throws(()=>list(first),/sign_in/);
  assert.equal(again.session,first.session);
  f.restart();
  assert.equal(list(again).rooms.length,1);
  const other=redeem(manage("issue",b).code);
  f.s.mutate(a.access,{op:"logout"});
  assert.throws(()=>list(again),/sign_in/);
  advance(3600001);
  assert.throws(()=>list(other),/sign_in/);
});

test("phone exchanges messages with web, watches honor unlink and never use browser cookies", async (t) => {
  const {a,b,path,create,call}=setup(t,true);
  const room=create(b);
  const {server,origin}=await listenLab({fixture:true,path,alpha1:true,watchTimeout:400},{},{});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const post=async (route,data,headers={})=>{
    const res=await fetch(origin+"/v1/alpha/"+route,{method:"POST",
      headers:{origin,"content-type":"application/json",...headers},body:JSON.stringify(data)});
    assert.equal(res.headers.get("set-cookie"),null);
    return {status:res.status,body:await res.json()};
  };
  const cookie={cookie:"__Host-orbit-alpha1-access="+a.access};
  const link=async(op)=>post("link",{op,session:a.session},cookie);
  const {code}=(await link("issue")).body;
  assert.equal((await post("phone",{op:"pair",code},cookie)).status,403);
  const tries=await Promise.all([1,2].map(()=>post("phone",{op:"pair",code})));
  assert.deepEqual(tries.map((r)=>r.status).sort(),[200,401]);
  const {session,token}=tries.find((r)=>r.status===200).body;
  const auth={authorization:"Bearer "+token};
  const phone=(data)=>post("phone",{session,...data},auth);
  assert.equal((await phone({op:"profile"})).body.uid,a.id);
  assert.equal((await post("delivery",{op:"list",session},auth)).status,401);
  assert.equal((await post("phone",{op:"list",session:a.session},cookie)).status,403);
  const sent=(await phone(send(room,"হ্যালো"))).body.event;
  assert.equal(call(b,sync(room)).events[0].id,sent.id);
  call(b,{...send(room),reply:sent.id});
  assert.equal((await phone(sync(room,1))).body.events[0].reply,sent.id);
  const stamp=(await phone({op:"list"})).body.stamp;
  const pending=phone({op:"watch",stamp});
  await new Promise(resolve=>setTimeout(resolve,30));
  await link("disconnect");
  assert.equal((await pending).status,401);
  assert.equal((await phone(send(room))).status,401);
  assert.equal((await post("phone",{op:"invite",session},auth)).status,401);
});

test("revoking the paired credential immediately ends phone access", (t) => {
  const {s,a,enroll}=setup(t);
  const extra=enroll(a.id);
  const id=s.state(a.access).devices.find(d=>!d.current).id;
  s.mutate(a.access,{op:"approve",id,code:extra.code});
  const {code}=s.phone.manage(extra.access,{op:"issue",session:extra.session});
  const p=s.phone.redeem({op:"pair",code});
  s.mutate(a.access,{op:"revoke",id});
  assert.throws(()=>s.phone.control(p.token,{op:"profile",session:p.session}),/sign_in/);
});

test("phone follows browser renewal and block, disconnect starts a fresh queue namespace", (t) => {
  const {a,b,c,s,create,advance}=setup(t);
  const direct=create(b),group=create(b,c);
  const manage=(op)=>s.phone.manage(a.access,{op,session:a.session});
  const pair=()=>s.phone.redeem({op:"pair",code:manage("issue").code});
  const first=pair();
  const auth={phone:first.token};
  const phone=data=>s.deliver(auth,{...data,session:first.session});
  const profile=()=>s.phone.control(first.token,{op:"profile",session:first.session});
  advance(11*60000);
  assert.throws(()=>manage("status"),/sign_in/);
  assert.equal(phone({op:"list"}).rooms.length,2);
  const renewed=s.rotate(a.refresh);
  a.access=renewed.access;
  assert.equal(manage("status").expires,first.expires);
  assert.ok(profile().friends.some(p=>p.id===b.id));
  s.mutate(a.access,{op:"block",id:b.id});
  assert.ok(!profile().friends.some(p=>p.id===b.id));
  assert.deepEqual(phone({op:"list"}).rooms.map(r=>r.room),[group]);
  assert.throws(()=>phone(sync(direct)),/unavailable/);
  assert.throws(()=>phone(send(direct)),/unavailable/);
  manage("disconnect");
  const second=pair();
  assert.notEqual(second.session,first.session);
  assert.throws(()=>profile(),/sign_in/);
  assert.throws(()=>s.deliver({phone:second.token},{op:"list",session:first.session}),/session_changed/);
  // Reusing an old browser refresh token ends its session and companion.
  assert.throws(()=>s.rotate(a.refresh),/sign_in/);
  assert.throws(()=>s.phone.linked(second.token),/sign_in/);
});

test("phone cannot outlive an almost-expired parent or redeem a cancelled code", (t) => {
  const {a,s,advance}=setup(t);
  advance(24*3600000-45000);
  const {access}=s.rotate(a.refresh);
  const manage=op=>s.phone.manage(access,{op,session:a.session});
  const cancelled=manage("issue");
  manage("disconnect");
  assert.throws(()=>s.phone.redeem({op:"pair",code:cancelled.code}),/invalid_code/);
  const link=s.phone.redeem({op:"pair",code:manage("issue").code});
  advance(44999);
  assert.equal(s.phone.linked(link.token).uid,a.id);
  advance(1);
  assert.throws(()=>s.phone.linked(link.token),/sign_in/);
});

test("phone and pairing paths are disabled outside the opt-in fixture lab", async (t) => {
  await assert.rejects(listenLab({alpha1:true,fixture:false},{},{}),/fixture_required/);
  for (const fixture of [true,false]) {
    const {server,origin}=await listenLab({fixture},{},{});
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    for (const route of ["phone","link"]) {
      const response=await fetch(origin+"/v1/alpha/"+route,{
        method:"POST",headers:{origin,"content-type":"application/json"},
        body:JSON.stringify({op:"status"}),
      });
      assert.equal(response.status,404);
      assert.equal(response.headers.get("cache-control"),"no-store");
    }
  }
});

test("hearts sync to members only, survive restart and never count as messages", (t) => {
  const {a,b,c,d,x,call,create,restart} = setup(t,true);
  const room = create(b,c,d);
  const message = call(a,send(room)).event.id;
  const heart = {op:"heart",room,rev:1,message,active:true};
  const list = (p) => call(p,{op:"list"});
  const old = list(c), outside = list(x);
  call(b,heart);
  call(b,heart);
  assert.equal(list(x).stamp,outside.stamp);
  assert.notEqual(list(c).stamp,old.stamp);
  restart();
  const r = list(c).rooms[0];
  assert.deepEqual(r.hearts.map(h=>({...h})),[{message,uid:b.id}]);
  assert.equal(r.unread,1);
  assert.equal(r.seq,1);
  assert.equal(call(c,sync(room,1)).events.length,0);
  call(d,heart);
  call(b,{...heart,active:false});
  call(b,{...heart,active:false});
  assert.deepEqual(list(a).rooms[0].hearts.map(h=>h.uid),[d.id]);
  call(a,{op:"remove",room,rev:1,member:d.id});
  assert.deepEqual(list(c).rooms[0].hearts,[]);
  assert.throws(()=>call(d,{...heart,rev:2}),/unavailable/);
  assert.throws(()=>call(b,heart),/roster_changed/);
});

test("hearts reject forged actors, cross-room targets and invalid state", (t) => {
  const {a,b,c,x,call,create} = setup(t);
  const room = create(b,c), message = call(a,send(room)).event.id;
  const heart = {op:"heart",room,rev:1,message,active:true};
  assert.throws(()=>call(x,heart),/unavailable/);
  assert.throws(()=>call(a,{...heart,room:create(b)}),/bad_message/);
  assert.throws(()=>call(b,{...heart,uid:a.id}),/invalid_request/);
  assert.throws(()=>call(b,{...heart,active:1}),/invalid_request/);
  assert.throws(()=>call(b,{...heart,session:a.session}),/session_changed/);
});

test("phone and browser share one heart per account through retries, removal and unlink",async (t)=>{
  const {a,b,c,d,path,create,call,s}=setup(t,true);
  const room=create(b,c,d);
  const message=call(c,send(room)).event.id;
  const other=create(b);
  const wrong=call(b,send(other)).event.id;
  const {server,origin}=await listenLab({fixture:true,path,alpha1:true,watchTimeout:2000},{},{});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const post=async (route,headers,body)=>{
    const response=await fetch(origin+"/v1/alpha/"+route,{
      method:"POST",headers:{origin,"content-type":"application/json",...headers},body:JSON.stringify(body),
    });
    return {status:response.status,body:await response.json()};
  };
  const cookie=p=>({cookie:"__Host-orbit-alpha1-access="+p.access});
  const web=(p,data)=>post("delivery",cookie(p),{session:p.session,...data});
  const link=async p=>{
    const code=s.phone.manage(p.access,{op:"issue",session:p.session}).code;
    const {body:{session,token}}=await post("phone",{},{op:"pair",code});
    return data=>post("phone",{authorization:"Bearer "+token},{session,...data});
  };
  const pa=await link(a),pb=await link(b);
  const heart={op:"heart",message,room,active:true,rev:1};
  const snap=async p=>(await p({op:"list"})).body;
  const group=snapshot=>snapshot.rooms.find(r=>r.room===room);
  const initial=await snap(pb);
  const watching=pb({op:"watch",stamp:initial.stamp});
  const retries=await Promise.all(Array.from({length:12},(_,i)=>i%2?web(a,heart):pa(heart)));
  assert.ok(retries.every(r=>r.status===200));
  const update=(await watching).body;
  assert.equal(update.changed,true);
  assert.deepEqual(group(update).hearts,[{uid:a.id,message}]);
  assert.equal(group(update).unread,1);
  assert.equal((await pa({...heart,message:wrong})).status,400);
  assert.equal((await pa({...heart,uid:d.id})).status,400);
  assert.equal((await pb(heart)).status,200);
  const both=await snap(pa);
  assert.equal(group(both).hearts.length,2);
  const removal=pa({op:"watch",stamp:both.stamp});
  assert.equal((await web(a,{op:"remove",room,member:b.id,rev:1})).status,200);
  const after=group((await removal).body);
  assert.deepEqual(after.hearts,[{uid:a.id,message}]);
  assert.equal(after.rev,2);
  assert.equal(after.seq,1);
  assert.equal(group(await snap(pb)),undefined);
  assert.equal((await pb({...heart,rev:2})).status,403);
  assert.equal((await pa({...heart,active:false})).status,409);
  assert.equal((await web(a,{...heart,rev:2,active:false})).status,200);
  assert.deepEqual(group(await snap(pa)).hearts,[]);
  assert.equal((await pa({op:"unlink"})).status,200);
  assert.equal((await pa({...heart,rev:2})).status,401);
});

test("five simultaneous reaction bursts converge without affecting reads or paging",async t=>{
  const {a,b,c,d,e,path,create,call,restart}=setup(t,true);
  const room=create(b,c,d,e), users=[a,b,c,d,e];
  const ids=users.map(p=>call(p,send(room)).event.id);
  const http=await httpLab(t,path,true);
  const batch=async (people,active)=>{
    const replies=await Promise.all(people.flatMap(p=>ids.flatMap(message=>
      [1,2].map(()=>http(p,{op:"heart",room,rev:1,message,active})))));
    assert.ok(replies.every(r=>r.status===200));
  };
  await batch(users,true);
  await batch([b,d],false);
  restart();
  const first=call(a,{op:"list"}).rooms[0];
  assert.equal(first.hearts.length,15);
  for (const p of users) {
    const snapshot=call(p,{op:"list"}).rooms[0];
    assert.equal(snapshot.unread,4);
    assert.equal(snapshot.seen,0);
    assert.equal(snapshot.seq,5);
    assert.deepEqual(snapshot.hearts,first.hearts);
    assert.deepEqual(call(p,sync(room,2,2)).events.map(m=>m.id),ids.slice(2,4));
    for (const message of ids) {
      const hearts=snapshot.hearts.filter(h=>h.message===message);
      assert.deepEqual(hearts.map(h=>h.uid),[a.id,c.id,e.id].sort());
    }
  }
});

test("paired friends use the browser relationship policy and close old direct rooms", async (t) => {
  const {a,b,c,x,s,path,call,create}=setup(t,true);
  const direct=create(b), group=create(b,c);
  const {server,origin}=await listenLab({fixture:true,path,alpha1:true,watchTimeout:300},{},{});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  async function pair(p) {
    const code=s.phone.manage(p.access,{op:"issue",session:p.session}).code;
    return s.phone.redeem({op:"pair",code});
  }
  const pa=await pair(a), pb=await pair(b), px=await pair(x);
  async function phone(p,data) {
    const res=await fetch(origin+"/v1/alpha/phone",{method:"POST",
      headers:{origin,"content-type":"application/json",authorization:"Bearer "+p.token},
      body:JSON.stringify({session:p.session,...data})});
    return {status:res.status,body:await res.json()};
  }
  const token=(await phone(pa,{op:"invite"})).body.token;
  assert.equal((await phone(pa,{op:"accept",code:token})).status,409);
  assert.equal((await phone(px,{op:"accept",code:token,uid:b.id})).status,400);
  assert.equal((await phone(px,{op:"accept",code:token,session:pa.session})).status,409);
  assert.equal((await phone(px,{op:"accept",code:token})).status,200);
  assert.equal((await phone(pb,{op:"accept",code:token})).status,409);
  assert.ok(s.state(a.access).friends.some(f=>f.id===x.id));
  assert.equal((await phone(pa,{op:"approve",id:c.id})).status,400);
  const prior=s.mutate(b.access,{op:"invite"}).token;
  const waiting=phone(pb,{op:"watch",stamp:call(b,{op:"list"}).stamp});
  const blocked=await phone(pa,{op:"block",id:b.id});
  assert.equal(blocked.status,200);
  assert.deepEqual(blocked.body.blocked,[{id:b.id,alias:"Nila"}]);
  assert.deepEqual((await waiting).body.rooms.map(r=>r.room),[group]);
  assert.equal((await phone(pb,sync(direct))).status,403);
  assert.equal((await phone(pb,send(direct))).status,403);
  assert.equal((await phone(pa,{op:"accept",code:prior})).status,409);
  assert.equal((await phone(pa,{op:"unblock",id:b.id})).status,200);
  assert.equal((await phone(pa,{op:"accept",code:prior})).status,409);
  assert.equal(s.state(a.access).friends.some(f=>f.id===b.id),false);
  const fresh=(await phone(pb,{op:"invite"})).body.token;
  assert.equal((await phone(pa,{op:"accept",code:fresh})).status,200);
  const reopened=create(b);
  assert.notEqual(reopened,direct);
  assert.equal((await phone(pa,sync(direct))).status,403);
  s.phone.manage(a.access,{op:"disconnect",session:a.session});
  for (const op of ["profile","invite","accept","block","unblock"]) {
    assert.equal((await phone(pa,{op})).status,401);
  }
});

test("outstanding invitations are bounded and expiry releases capacity", (t) => {
  const {a,s,advance}=setup(t);
  for (let i=0;i<12;i++) s.mutate(a.access,{op:"invite"});
  assert.throws(()=>s.mutate(a.access,{op:"invite"}),/invite_limit/);
  advance(10*60000);
  const {access}=s.rotate(a.refresh);
  assert.ok(s.mutate(access,{op:"invite"}).token);
});
