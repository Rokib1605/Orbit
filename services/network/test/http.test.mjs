// A03/A04 authenticated HTTP transport: two synthetic clients over
// loopback. Simulated coverage only; no provider/device proof.
import { randomUUID as uuid } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "../database.mjs";
import { sessions } from "../sessions.mjs";
import { createNetworkServer } from "../http.mjs";

async function harness(t) {
  const dir = await mkdtemp(join(tmpdir(), "orbit-http-"));
  const raw = new PGlite(dir);
  const db = {
    transaction: (work) => raw.transaction(work),
    close: () => raw.close(),
  };
  await migrate(db);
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
    await db.close();
    await rm(dir, { recursive: true, force: true });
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

  // Refresh rotates; old refresh reuse kills the family.
  const refreshed = await fetch(`${base}/v1/session/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ refresh: a.refresh }),
  });
  assert.equal(refreshed.status, 200);
  const pair = (await refreshed.json()).result;
  assert.notEqual(pair.access, a.access);
  const reuse = await fetch(`${base}/v1/session/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ refresh: a.refresh }),
  });
  assert.equal(reuse.status, 401);
  assert.equal((await rpc(pair.access, "rooms")).status, 401);

  // B can still log out cleanly; token then dead.
  assert.equal((await rpc(b.access, "logout")).status, 200);
  assert.equal((await rpc(b.access, "rooms")).status, 401);
});

test("non-loopback bind refused without explicit operator flag", () => {
  assert.throws(
    () => createNetworkServer({}, { host: "0.0.0.0" }),
    /Refusing non-loopback/,
  );
});
