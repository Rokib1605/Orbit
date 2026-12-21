// A04 group add-member (join floor) + owner transfer.
import { randomUUID as uuid } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "../database.mjs";
import { sessions } from "../sessions.mjs";

test("add member with join floor, transfer owner", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "orbit-group-"));
  const raw = new PGlite(dir);
  const db = { transaction: (w) => raw.transaction(w), close: () => raw.close() };
  t.after(async () => {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  });
  await migrate(db);
  const people = [0, 1, 2, 3].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    // Everyone friends with person 0; 1-2 also friends.
    const pairs = [[0,1],[0,2],[0,3],[1,2]];
    for (const [i,j] of pairs) {
      const [a,b] = [people[i].accountId, people[j].accountId].sort();
      await c.query("INSERT INTO orbit_friends VALUES($1,$2)", [a,b]);
    }
  });
  const s = sessions(db);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const [a, b, , d] = await Promise.all(people.map(issue));

  const group = await s.relationships.create(a, {
    room: uuid(),
    members: [people[1].accountId, people[2].accountId],
  });
  assert.equal(group.kind, "group");

  const env = Buffer.from("before join").toString("base64url");
  await s.delivery.send(a, { room: group.room, rev: group.rev, clientId: uuid(), envelope: env });

  const added = await s.relationships.addMember(a, {
    room: group.room, member: people[3].accountId, rev: group.rev,
  });
  assert.equal(added.members.length, 4);
  assert.equal(added.rev, group.rev + 1);

  // New member cannot see pre-join history.
  const page = await s.delivery.sync(d, { room: group.room, after: 0 });
  assert.equal(page.events.length, 0);
  assert.equal(page.floor, 1);

  // Non-owner cannot transfer; owner can.
  await assert.rejects(
    s.relationships.transferOwner(b, { room: group.room, member: people[1].accountId, rev: added.rev }),
    (e) => e.code === "unavailable",
  );
  const transferred = await s.relationships.transferOwner(a, {
    room: group.room, member: people[1].accountId, rev: added.rev,
  });
  assert.equal(transferred.owner, people[1].accountId);
});
