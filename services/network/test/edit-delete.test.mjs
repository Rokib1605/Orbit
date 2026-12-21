// A06 edits/deletes: author-only, ordered tombstones, offline catch-up.
import { randomUUID as uuid } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "../database.mjs";
import { delivery } from "../delivery.mjs";

const env = (text) => Buffer.from(text).toString("base64url");

test("edit then delete converge via sync; non-author rejected", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "orbit-edit-"));
  const raw = new PGlite(dir);
  const db = { transaction: (w) => raw.transaction(w), close: () => raw.close() };
  t.after(async () => {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  });
  await migrate(db);
  const a = { accountId: uuid(), deviceId: uuid() };
  const b = { accountId: uuid(), deviceId: uuid() };
  const room = uuid();
  await db.transaction(async (c) => {
    for (const p of [a, b]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'direct',$2)", [room, a.accountId]);
    for (const p of [a, b]) {
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, p.accountId]);
    }
  });
  const api = delivery(db);
  const sent = await api.send(a, { room, rev: 1, clientId: uuid(), envelope: env("আগের বার্তা") });
  const target = sent.event.id;

  // Non-author cannot edit or delete.
  await assert.rejects(
    api.edit(b, { room, rev: 1, clientId: uuid(), envelope: env("hacked"), target }),
    (e) => e.code === "unavailable",
  );
  await assert.rejects(
    api.delete(b, { room, rev: 1, clientId: uuid(), target }),
    (e) => e.code === "unavailable",
  );

  const edited = await api.edit(a, {
    room, rev: 1, clientId: uuid(), envelope: env("সংশোধিত বার্তা"), target,
  });
  assert.equal(edited.event.kind, "edit");
  assert.equal(edited.event.target, target);

  const deleted = await api.delete(a, { room, rev: 1, clientId: uuid(), target });
  assert.equal(deleted.event.kind, "delete");

  // Edit after delete is rejected.
  await assert.rejects(
    api.edit(a, { room, rev: 1, clientId: uuid(), envelope: env("zombie"), target }),
    (e) => e.code === "unavailable",
  );

  // B was offline: one sync returns message+edit+delete in order.
  const page = await api.sync(b, { room, after: 0 });
  assert.deepEqual(page.events.map((e) => e.kind), ["message", "edit", "delete"]);
  assert.deepEqual(page.events.map((e) => e.seq), [1, 2, 3]);
});
