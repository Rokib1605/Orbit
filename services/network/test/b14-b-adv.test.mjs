// B14-B adversarial next: AJ1-AJ6 (see REPORT.md). Embedded
// PGlite / stub only; flags off, synthetic/plaintext-labelled.
// No push/device/production claim; 0/56 production-promoted.
import { randomUUID as uuid } from "node:crypto";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { polls } from "../polls.mjs";
import { chatControls } from "../chat-controls.mjs";
import { relationships } from "../relationships.mjs";
import { attachments } from "../attachments.mjs";
import { availabilityService } from "../availability.mjs";
import { notificationDispatcher } from "../notifications.mjs";

async function fixture(t) {
  const db = await testDatabase(t);
  const A = uuid(), B = uuid(), dA = uuid(), dB = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [a, d] of [[A, dA], [B, dB]]) {
      await c.query(
        "INSERT INTO orbit_accounts VALUES($1,'test',$2) ON CONFLICT DO NOTHING",
        [a, a]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [d, a]);
    }
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,5)",
      [room, A]);
    for (const a of [A, B])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, a]);
    await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
      [A, B].sort());
  });
  const resolve = async (_db, access) => access === "A"
    ? { accountId: A, deviceId: dA } : { accountId: B, deviceId: dB };
  const q = async (sql, p) =>
    (await db.transaction((c) => c.query(sql, p))).rows;
  return { db, A, B, dA, dB, room, resolve, q };
}
const rejects = (p, code) => assert.rejects(p, (e) => e.code === code);

test("AJ1 poll convert exact retry survives startsAt passing", async (t) => {
  const { db, room, resolve } = await fixture(t);
  let T = Date.now();
  const p = polls(db, resolve, () => T);
  const poll = uuid();
  await p.create("A", { poll, room, rev: 5, question: "when?",
    options: ["sat", "sun"] });
  await p.vote("A", { poll, option: 0 });
  await p.close("A", { poll });
  const data = { poll, option: 0, startsAt: T + 3600000 };
  const meetup = await p.convert("A", data);
  assert.equal(meetup.duplicate, false);
  T += 2 * 3600000; // startsAt now past
  // Pre-fix: exact retry failed invalid_request (future window
  // validated before the existing-conversion lookup).
  const retry = await p.convert("A", data);
  assert.equal(retry.id, meetup.id);
  assert.equal(retry.duplicate, true);
  // Conflicting reuse still conflicts, even with a past instant.
  await rejects(p.convert("A", { ...data, option: 1 }), "id_conflict");
  // A genuinely new conversion with a past instant still rejects.
  const poll2 = uuid();
  await p.create("A", { poll: poll2, room, rev: 5, question: "again?",
    options: ["sat", "sun"] });
  await p.vote("A", { poll: poll2, option: 1 });
  await p.close("A", { poll: poll2 });
  await rejects(p.convert("A", { poll: poll2, option: 1,
    startsAt: T - 1000 }), "invalid_request");
  // Non-creator replay is still unavailable (authz first).
  await rejects(p.convert("B", data), "unavailable");
});

test("AJ2 chat mute exact retry survives muteUntil passing", async (t) => {
  const { db, room, resolve } = await fixture(t);
  let T = Date.now();
  const cc = chatControls(db, resolve, () => T);
  const muteUntil = new Date(T + 3600000).toISOString();
  const set = await cc.set("A", { room, muteUntil, expectedVersion: 0 });
  assert.equal(set.version, 1);
  T += 2 * 3600000; // mute instant now past, desired state stored
  // Pre-fix: exact retry failed invalid_request (future window
  // parsed before the AH6 no-op replay check could run).
  const retry = await cc.set("A", { room, muteUntil, expectedVersion: 0 });
  assert.equal(retry.version, 1); // no bump
  assert.equal(+retry.muteUntil, T - 3600000);
  // A genuinely new past mute still rejects invalid_request.
  await rejects(cc.set("A", { room,
    muteUntil: new Date(T - 1000).toISOString() }), "invalid_request");
  await rejects(cc.set("B", { room,
    muteUntil: new Date(T - 1000).toISOString() }), "invalid_request");
  // Grammar still enforced on the replay path.
  await rejects(cc.set("A", { room, muteUntil: "tomorrow" }),
    "invalid_request");
  // A future mute still applies and bumps exactly once.
  const next = await cc.set("A", { room,
    muteUntil: new Date(T + 3600000).toISOString(), expectedVersion: 1 });
  assert.equal(next.version, 2);
});

test("AJ3 unblock is desired-state and does not re-invalidate", async (t) => {
  const { db, A, B, resolve, q } = await fixture(t);
  const rel = relationships(db, resolve);
  await rel.block("A", B);
  const first = await rel.unblock("A", B);
  assert.deepEqual(first.blocked, []);
  // An invite minted after the unblock must survive a stray
  // lost-response unblock retry (pre-fix the retry failed
  // unavailable; a naive desired-state fix that re-ran
  // invalidate() would cancel this fresh invite).
  const invite = await rel.invite("B");
  const retry = await rel.unblock("A", B);
  assert.deepEqual(retry.blocked, []);
  const accepted = await rel.accept("A", invite.code);
  assert.ok(accepted.friends.includes(B));
  // Never-blocked / unknown targets are the same desired state,
  // leaking nothing about existence.
  assert.deepEqual((await rel.unblock("A", uuid())).blocked, []);
  assert.deepEqual((await rel.unblock("A", A)).blocked, []);
  const rows = await q(
    "SELECT count(*)::int AS n FROM orbit_blocks WHERE actor=$1", [A]);
  assert.equal(rows[0].n, 0);
});

test("AJ4 attachment remove exact retry returns deleted view", async (t) => {
  const { db, room, resolve } = await fixture(t);
  const T = Date.now();
  const att = attachments(db, resolve, () => T);
  const sha256 = createHash("sha256").update("x").digest("base64url");
  const reserved = await att.reserve("A", { room, blobRef: "blob_aj4_1",
    sizeBytes: 10, kind: "file", sha256 });
  const removed = await att.remove("A", { id: reserved.id });
  assert.equal(removed.status, "deleted");
  // Pre-fix: exact retry failed unavailable, indistinguishable
  // from a foreign/nonexistent attachment.
  const retry = await att.remove("A", { id: reserved.id });
  assert.equal(retry.id, reserved.id);
  assert.equal(retry.status, "deleted");
  // Foreign and nonexistent ids stay indistinguishable.
  await rejects(att.remove("B", { id: reserved.id }), "unavailable");
  await rejects(att.remove("A", { id: uuid() }), "unavailable");
});

test("AJ5 availability clear replay does not refresh the tombstone",
  async (t) => {
    const { db, A, resolve } = await fixture(t);
    let T = Date.now();
    const av = availabilityService(db, resolve, () => T);
    const clearAt = T;
    await av.set("A", { status: "busy", ttlMinutes: 60, clientAt: T - 1000 });
    await av.clear("A", { clientAt: clearAt });
    // Lost-response retry of the same clear an hour later.
    T += 3600000;
    await av.clear("A", { clientAt: clearAt });
    // A set the user made after the clear (clientAt between the
    // clear and the retry) but delivered only now must apply.
    // Pre-fix the retry refreshed the tombstone to receipt time
    // and this set failed id_conflict.
    const set = await av.set("A", { status: "away", ttlMinutes: 60,
      clientAt: clearAt + 60000 });
    assert.equal(set.status, "away");
    // A genuinely stale set (before the clear) still conflicts
    // once cleared again at a later clientAt.
    await av.clear("A", { clientAt: clearAt + 120000 });
    await rejects(av.set("A", { status: "busy", ttlMinutes: 60,
      clientAt: clearAt + 60000 }), "id_conflict");
    assert.ok(A);
  });

test("AJ6 notification dispatch with no targets does not burn dedup",
  async () => {
    let targets = [];
    const sent = [];
    const dispatcher = notificationDispatcher({
      database: null,
      pushTokens: { targets: async () => targets },
      provider: { send: async (m) => { sent.push(m); return { ok: true }; } },
      clock: () => Date.now(),
    });
    // No registered device yet: nothing sent.
    const first = await dispatcher.dispatch("acct1", "evt1", "message");
    assert.deepEqual(first, { sent: 0, expired: 0, targets: 0 });
    // Device registers; the same event redispatches within the
    // dedup hour. Pre-fix it returned duplicate:true and the
    // wake-up was lost (muted/quiet already unburned; no-target
    // did not).
    targets = [{ deviceId: "dev1", provider: "fcm" }];
    const second = await dispatcher.dispatch("acct1", "evt1", "message");
    assert.equal(second.sent, 1);
    assert.equal(sent.length, 1);
    // A real send still dedups.
    const third = await dispatcher.dispatch("acct1", "evt1", "message");
    assert.deepEqual(third, { sent: 0, duplicate: true });
  });
