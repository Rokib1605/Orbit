// A03/A04 authenticated HTTP transport: two synthetic clients over
// loopback. Simulated coverage only; no provider/device proof.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import {request} from "node:http";
import test from "node:test";
import {testDatabase} from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { createNetworkServer } from "../http.mjs";

async function harness(t) {
  const db = await testDatabase(t);
  const people = [0, 1].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [
        p.accountId,
        p.accountId,
      ]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [
        p.deviceId,
        p.accountId,
      ]);
    }
  });
  const session = sessions(db);
  const issue = (p) =>
    session.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId });
  const [a, b] = await Promise.all(people.map(issue));
  const http = createNetworkServer(session);
  const address = await http.listen();
  t.after(async () => {
    await http.close();
  });
  const base = `http://127.0.0.1:${address.port}`;
  const rpc = async (access, op, data = {}) => {
    const res = await fetch(`${base}/v1/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(access ? { authorization: `Bearer ${access}` } : {}),
      },
      body: JSON.stringify({ version: 1, op, data }),
    });
    return { status: res.status, body: await res.json() };
  };
  return { people, a, b, base, rpc };
}

test("two clients: invite, accept, direct room, Bangla send, sync, refresh, logout", async (t) => {
  const { people, a, b, base, rpc } = await harness(t);

  const health = await fetch(`${base}/healthz`);
  assert.equal(health.status, 200);
  const post=(path,body,headers={})=>fetch(base+path,{method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${a.access}`,...headers},body});
  const valid=JSON.stringify({version:1,op:"rooms",data:{}});
  const wrongHost=await new Promise((resolve,reject)=>{
    const req=request(base+"/v1/rpc",{method:"POST",headers:{host:"example.test","content-type":"application/json",authorization:`Bearer ${a.access}`}},res=>{res.resume();resolve(res.statusCode);});
    req.on("error",reject);
    req.end(valid);
  });
  assert.equal(wrongHost,403);
  assert.equal((await post("/v1/rpc",valid,{origin:"https://example.test"})).status,403);
  assert.equal((await post("/v1/rpc",valid,{"content-type":"text/plain"})).status,415);
  assert.equal((await post("/v1/rpc","x".repeat(65*1024))).status,413);
  assert.equal((await post("/v1/session/refresh",JSON.stringify({refresh:a.refresh,actor:"other"}))).status,400);
  assert.equal((await post("/v1/session/refresh","x".repeat(65*1024))).status,413);
  assert.equal((await post("/v1/rpc",Buffer.from([0xff]))).status,400);

  // Unauthenticated and malformed requests are rejected generically.
  assert.equal((await rpc(null, "rooms")).status, 401);
  assert.equal((await rpc("x".repeat(43), "rooms")).status, 401);

  const invite = await rpc(a.access, "invite");
  assert.equal(invite.status, 200);
  const accepted = await rpc(b.access, "accept", { code: invite.body.result.code });
  assert.equal(accepted.status, 200);
  // Invite is single-use.
  assert.notEqual(
    (await rpc(b.access, "accept", { code: invite.body.result.code })).status,
    200,
  );

  const room = await rpc(a.access, "create", {
    room: uuid(),
    members: [people[1].accountId],
  });
  assert.equal(room.status, 200, JSON.stringify(room.body));
  const roomId = room.body.result.room ?? room.body.result.id;
  assert.ok(roomId);

  const envelope = Buffer.from("শুক্রবার দেখা হবে?").toString("base64url");
  const sent = await rpc(a.access, "send", {
    room: roomId,
    rev: room.body.result.rev ?? 1,
    clientId: uuid(),
    envelope,
  });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));

  const synced = await rpc(b.access, "sync", { room: roomId });
  assert.equal(synced.status, 200, JSON.stringify(synced.body));
  const events = synced.body.result.events;
  assert.equal(events.length, 1);
  assert.equal(
    Buffer.from(events[0].envelope, "base64url").toString("utf8"),
    "শুক্রবার দেখা হবে?",
  );

  // Refresh rotates; REV-07 grace: replaying the just-used token
  // once within 10 s mints one grace pair, a second replay is reuse
  // and kills the whole family.
  const refreshed = await fetch(`${base}/v1/session/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ refresh: a.refresh }),
  });
  assert.equal(refreshed.status, 200);
  const pair = (await refreshed.json()).result;
  assert.notEqual(pair.access, a.access);
  const grace = await fetch(`${base}/v1/session/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ refresh: a.refresh }),
  });
  assert.equal(grace.status, 200);
  const gracePair = (await grace.json()).result;
  assert.notEqual(gracePair.access, pair.access);
  const reuse = await fetch(`${base}/v1/session/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ refresh: a.refresh }),
  });
  assert.equal(reuse.status, 401);
  assert.equal((await rpc(pair.access, "rooms")).status, 401);
  assert.equal((await rpc(gracePair.access, "rooms")).status, 401);

  // B can still log out cleanly; token then dead.
  assert.equal((await rpc(b.access, "logout")).status, 200);
  assert.equal((await rpc(b.access, "rooms")).status, 401);
});

test("non-loopback bind refused even with old operator flag", () => {
  const prior=process.env.ORBIT_NETWORK_ALLOW_REMOTE;
  process.env.ORBIT_NETWORK_ALLOW_REMOTE="1";
  try {assert.throws(()=>createNetworkServer({}, {host:"0.0.0.0"}),/Refusing non-loopback/);}
  finally {if(prior===undefined) delete process.env.ORBIT_NETWORK_ALLOW_REMOTE;else process.env.ORBIT_NETWORK_ALLOW_REMOTE=prior;}
});
