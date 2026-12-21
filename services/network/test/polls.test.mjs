// B05 polls: vote change, close idempotent, non-member rejected.
import { randomUUID as uuid } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "../database.mjs";
import { sessions } from "../sessions.mjs";

test("poll lifecycle", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "orbit-poll-"));
  const raw = new PGlite(dir);
  const db = { transaction: (w) => raw.transaction(w), close: () => raw.close() };
  t.after(async () => {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  });
  await migrate(db);
  const people = [0, 1, 2].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const room = uuid();
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [room, people[0].accountId]);
    for (const p of people.slice(0, 2)) {
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, p.accountId]);
    }
  });
  const s = sessions(db);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  const [a, b, outsider] = await Promise.all(people.map(issue));

  const poll = await s.polls.create(a, {
    room,
    question: "শুক্রবার কোথায় যাবো?",
    options: ["Chikli Lake", "Campus adda"],
  });
  assert.deepEqual(poll.counts, [0, 0]);

  await s.polls.vote(a, { poll: poll.id, option: 0 });
  let r = await s.polls.vote(b, { poll: poll.id, option: 0 });
  assert.deepEqual(r.counts, [2, 0]);
  r = await s.polls.vote(b, { poll: poll.id, option: 1 }); // change
  assert.deepEqual(r.counts, [1, 1]);

  await assert.rejects(
    s.polls.vote(outsider, { poll: poll.id, option: 0 }),
    (e) => e.code === "unavailable",
  );
  await assert.rejects(
    s.polls.close(b, { poll: poll.id }),
    (e) => e.code === "unavailable",
  );

  r = await s.polls.close(a, { poll: poll.id });
  assert.equal(r.closed, true);
  r = await s.polls.close(a, { poll: poll.id }); // idempotent
  assert.equal(r.closed, true);
  await assert.rejects(
    s.polls.vote(a, { poll: poll.id, option: 1 }),
    (e) => e.code === "unavailable",
  );
});
