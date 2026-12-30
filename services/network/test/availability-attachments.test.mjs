// B05 availability/quiet hours + A07 attachment manifest.
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { inQuietHours } from "../availability.mjs";

test("quiet hours wrap midnight in Dhaka time", () => {
  // 2026-12-21T18:30Z = 2026-12-22 00:30 Dhaka.
  const at = Date.UTC(2026, 11, 21, 18, 30);
  assert.equal(inQuietHours(at, 23 * 60, 7 * 60), true);
  assert.equal(inQuietHours(at, 9 * 60, 17 * 60), false);
});

test("availability friends-only with expiry; attachments quota+auth", async (t) => {
  const db = await testDatabase(t);
  const people = [0, 1, 2].map(() => ({ accountId: uuid(), deviceId: uuid() }));
  const [a, b, outsider] = people;
  const group = uuid();
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [p.accountId, p.accountId]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    const [x, y] = a.accountId < b.accountId ? [a, b] : [b, a];
    await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)", [x.accountId, y.accountId]);
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [group, a.accountId]);
    for (const p of [a, b]) {
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [group, p.accountId]);
    }
  });
  let now = Date.now();
  const s = sessions(db, () => now);
  const issue = async (p) =>
    (await s.issue({ issuer: "test", subject: p.accountId, deviceId: p.deviceId })).access;
  let [ta, tb, to] = await Promise.all(people.map(issue));

  await s.availability.set(ta, { status: "busy", ttlMinutes: 60 });
  assert.deepEqual((await s.availability.friends(tb)).map((f) => f.status), ["busy"]);
  assert.deepEqual(await s.availability.friends(to), []);
  now += 61 * 60000;
  const tb2 = await issue(b);
  assert.deepEqual(await s.availability.friends(tb2), []);

  ta = await issue(a); tb = await issue(b); to = await issue(outsider);
  const reserved = await s.attachments.reserve(ta, {
    room: group, blobRef: "blob_ref_123", sizeBytes: 1024, kind: "voice", sha256: "A".repeat(43),
  });
  assert.equal(reserved.status, "pending");
  const dup = await s.attachments.reserve(ta, {
    room: group, blobRef: "blob_ref_123", sizeBytes: 1024, kind: "voice", sha256: "A".repeat(43),
  });
  assert.equal(dup.duplicate, true);
  await assert.rejects(s.attachments.reserve(ta, {
    room: group, blobRef: "blob_ref_123", sizeBytes: 2048, kind: "voice", sha256: "A".repeat(43),
  }), (e) => e.code === "id_conflict");
  await assert.rejects(s.attachments.reserve(to, {
    room: group, blobRef: "blob_ref_999", sizeBytes: 10, kind: "file", sha256: "A".repeat(43),
  }), (e) => e.code === "unavailable");
  assert.deepEqual(await s.attachments.list(tb, { room: group }), []);
  await s.attachments.complete(ta, { id: reserved.id, sha256: "A".repeat(43) });
  assert.equal((await s.attachments.list(tb, { room: group })).length, 1);
  await s.attachments.remove(ta, { id: reserved.id });
  assert.deepEqual(await s.attachments.list(tb, { room: group }), []);

  const upload = i => s.attachments.reserve(ta, {
    room: group, blobRef: "quota_ref_" + i, sizeBytes: 25 * 1024 * 1024, kind: "file", sha256: "A".repeat(43),
  });
  const uploads = [];
  for (let i=0; i<7; i++) uploads.push(await upload(i));
  const last = await Promise.allSettled([upload(7), upload(8)]);
  assert.equal(last.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(last.find(r => r.status === "rejected").reason.code, "unavailable");
  assert.equal((await upload(0)).duplicate, true);
  await s.attachments.complete(ta, { id: uploads[0].id, sha256: "A".repeat(43) });
  await db.transaction(c => c.query("UPDATE orbit_rooms SET revision=revision+1 WHERE id=$1", [group]));
  assert.deepEqual(await s.attachments.list(tb, { room: group }), []);
  await assert.rejects(s.attachments.complete(ta, { id: uploads[1].id, sha256: "A".repeat(43) }), { code: "unavailable" });
  now += 31 * 86400000;
  ta = await issue(a);
  const fresh = await upload(9);
  await db.transaction(c => c.query(
    "UPDATE orbit_members SET active=false WHERE account_id=$1 AND room_id=$2", [a.accountId, group]));
  await assert.rejects(s.attachments.complete(ta, { id: fresh.id, sha256: "A".repeat(43) }), { code: "unavailable" });
});
