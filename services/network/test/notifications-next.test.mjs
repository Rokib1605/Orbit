// MB17 notification dispatch with a synthetic provider (labelled:
// no real FCM/APNs delivery is exercised or claimed).
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { notificationDispatcher } from "../notifications.mjs";

test("dedup, mute, expired and retry behaviour", async (t) => {
  const db = await testDatabase(t);
  const a = uuid(), d = uuid(), room = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [d, a]);
    await c.query("INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)", [room, a]);
    await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)", [room, a]);
    await c.query(`INSERT INTO orbit_push_tokens(device_id,account_id,provider,token_hash)
      VALUES($1,$2,'fcm','0123456789abcdef')`, [d, a]);
  });
  const s = sessions(db);
  let calls = 0;
  const provider = { async send(payload) {
    calls++;
    assert.deepEqual(Object.keys(payload).sort(),
      ["dedupKey", "deviceId", "kind", "provider"]); // content-free
    if (payload.dedupKey === "boom") throw new Error("transient");
    if (payload.dedupKey === "gone") return { expired: true };
    return { ok: true };
  } };
  let now = Date.now();
  const n = notificationDispatcher({ database: db, pushTokens: s.pushTokens,
    provider, clock: () => now });
  assert.deepEqual(await n.dispatch(a, "m1", "message", room),
    { sent: 1, expired: 0, targets: 1 });
  assert.equal((await n.dispatch(a, "m1", "message", room)).duplicate, true);
  assert.equal(calls, 1);
  await db.transaction((c) => c.query(
    `INSERT INTO orbit_chat_prefs(account_id,room_id,mute_until)
     VALUES($1,$2,$3)`, [a, room, new Date(now + 3600_000)]));
  assert.equal((await n.dispatch(a, "m2", "message", room)).muted, true);
  assert.equal((await n.dispatch(a, "gone", "call")).expired, 1);
  await n.dispatch(a, "boom", "message");
  assert.equal(n.pendingRetries(), 1);
  now += 61_000;
  const retried = await n.runRetries();
  assert.equal(retried.attempted, 1);
  assert.equal(n.pendingRetries(), 1); // re-queued with backoff
});
