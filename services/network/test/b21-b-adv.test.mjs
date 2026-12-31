// B21-B adversarial next: AQ1-AQ6 (see REPORT.md). Embedded
// PGlite / stub only; flags off, synthetic-labelled.
// No push/device/production claim; 0/56 production-promoted.
import { randomUUID as uuid, generateKeyPairSync } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { scheduledQueue } from "../scheduled.mjs";
import { sessions } from "../sessions.mjs";
import { notificationDispatcher } from "../notifications.mjs";
import { deviceApprovals } from "../device-approval.mjs";
import { calculateJwkThumbprint } from "jose";
import { presenceService } from "../presence.mjs";
import { workers } from "../workers.mjs";

async function fixture(t) {
  const db = await testDatabase(t);
  const A = uuid(), B = uuid(), C = uuid();
  const dA = uuid(), dB = uuid(), dC = uuid(), room = uuid();
  await db.transaction(async (c) => {
    for (const [a, d] of [[A, dA], [B, dB], [C, dC]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [d, a]);
    }
    await c.query(
      "INSERT INTO orbit_rooms(id,kind,owner,revision) VALUES($1,'group',$2,5)",
      [room, A]);
    for (const a of [A, B, C])
      await c.query("INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, a]);
  });
  const resolve = async (_db, access) => access === "A"
    ? { accountId: A, deviceId: dA }
    : access === "B" ? { accountId: B, deviceId: dB }
    : { accountId: C, deviceId: dC };
  const q = async (sql, p) =>
    (await db.transaction((c) => c.query(sql, p))).rows;
  return { db, A, B, C, dA, dB, dC, room, resolve, q };
}
const rejects = (p, code) => assert.rejects(p, (e) => e.code === code);

test("AQ1 scheduled reschedule exact retry after settle returns stored job",
  async (t) => {
    const { db, room, resolve } = await fixture(t);
    const T = Date.now();
    const s = scheduledQueue(db, resolve, () => T);
    const sendAt = new Date(T + 3600000).toISOString();
    const job = await s.schedule("A", { room, clientId: uuid(),
      envelope: Buffer.from("later").toString("base64url"), sendAt });
    const cancelled = await s.cancel("A", { id: job.id });
    assert.equal(cancelled.status, "cancelled");
    // Pre-fix: AK3 replay sat below the pending/sending status
    // check, so an exact reschedule retry landing after the job
    // settled (cancelled here; sent/failed likewise) failed
    // unavailable although the stored send_at already equalled
    // the requested instant.
    const retry = await s.reschedule("A", { id: job.id, sendAt });
    assert.equal(retry.id, job.id);
    assert.equal(retry.status, "cancelled"); // truthful, not revived
    assert.equal(+retry.sendAt, T + 3600000);
    // A genuinely different instant on a settled job still fails.
    await rejects(s.reschedule("A",
      { id: job.id, sendAt: new Date(T + 7200000).toISOString() }),
      "unavailable");
  });

test("AQ2 revokeDevice exact retry does not re-queue MLS rekey",
  async (t) => {
    const { db, A, room, q } = await fixture(t);
    const d2 = uuid();
    await db.transaction(async (c) => {
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [d2, A]);
      await c.query(
        "INSERT INTO orbit_mls_groups(room_id,epoch,roster_hash,suspended) VALUES($1,1,'x',false)",
        [room]);
      await c.query(
        "INSERT INTO orbit_mls_members(room_id,account_id,device_id,added_epoch) VALUES($1,$2,$3,0)",
        [room, A, d2]);
    });
    const s = sessions(db);
    const { access } = await s.issue(
      { issuer: "test", subject: A, deviceId:
        (await q("SELECT id FROM orbit_devices WHERE account_id=$1 AND id<>$2",
          [A, d2]))[0].id });
    await s.revokeDevice(access, d2);
    let pending = await q(
      "SELECT count(*)::int AS n FROM orbit_mls_rekey_queue WHERE status='pending'");
    assert.equal(pending[0].n, 1);
    // Rekey commit completes: queue done, group unsuspended.
    await q("UPDATE orbit_mls_rekey_queue SET status='done'");
    await q("UPDATE orbit_mls_groups SET suspended=false WHERE room_id=$1",
      [room]);
    // Pre-fix: the idempotent revoke retry re-ran
    // queueDeviceRevocation unconditionally, inserting a fresh
    // pending rekey and re-suspending the group (audit already
    // guarded on first-revoke only; the rekey queue did not).
    const retry = await s.revokeDevice(access, d2);
    assert.equal(retry.id, d2);
    pending = await q(
      "SELECT count(*)::int AS n FROM orbit_mls_rekey_queue WHERE status='pending'");
    assert.equal(pending[0].n, 0);
    const [g] = await q(
      "SELECT suspended FROM orbit_mls_groups WHERE room_id=$1", [room]);
    assert.equal(g.suspended, false);
  });

test("AQ3 notification dispatch all-expired does not burn dedup key",
  async () => {
    let targets = [{ deviceId: "dev-1", provider: "fcm",
      tokenHash: "a".repeat(43) }];
    let expired = true;
    const n = notificationDispatcher({
      pushTokens: { targets: async () => targets,
        removeTarget: async () => ({ removed: true }) },
      provider: { send: async () =>
        expired ? { expired: true } : { ok: true } },
    });
    const first = await n.dispatch("acct-1", "evt-1", "message");
    assert.deepEqual(first, { sent: 0, expired: 1, targets: 1 });
    // Device re-registers (new target); redispatching the same
    // event must reach it. Pre-fix the dedup key stayed burned
    // for the hour although nothing was sent and no retry was
    // queued -- the AJ6 no-targets mirror one step later.
    targets = [{ deviceId: "dev-2", provider: "fcm",
      tokenHash: "b".repeat(43) }];
    expired = false;
    const second = await n.dispatch("acct-1", "evt-1", "message");
    assert.equal(second.sent, 1);
    // After a real send the dedup key is burned as before.
    const third = await n.dispatch("acct-1", "evt-1", "message");
    assert.equal(third.duplicate, true);
  });

test("AQ4 device-approval NaN clock sweep does not delete pending",
  async () => {
    const fakeDb = { transaction: async (work) => work({ query: async (sql) => {
      if (sql.includes("FROM orbit_accounts"))
        return { rows: [{ id: "acct-1" }] };
      if (sql.includes("d.revoked_at IS NULL LIMIT 1"))
        return { rows: [{ "?column?": 1 }] };
      if (sql.includes("to_regclass"))
        return { rows: [{ present: null }] };
      return { rows: [] };
    } }) };
    let now = Date.now();
    const approvals = deviceApprovals(fakeDb, () => now, {});
    // B80: B78-B binds key to its JWK thumbprint; distinct
    // real P-256 pairs (was one key with "tp-N" thumbprints).
    const pair = async () => {
      const { publicKey } = generateKeyPairSync("ec",
        { namedCurve: "prime256v1" });
      return [publicKey, await calculateJwkThumbprint(
        publicKey.export({ format: "jwk" }))];
    };
    const pairs = await Promise.all(
      Array.from({ length: 7 }, pair));
    const verified = { issuer: "https://id.example", subject: "sub-1" };
    const deadline = now + 300000;
    await approvals.request(verified, ...pairs[0], deadline);
    // Broken clock: the request fails closed, but pre-fix its
    // entry sweep() deleted every live pending approval
    // (inWindow(NaN, deadline) is false read as expired), so
    // approvals vanished permanently instead of surviving
    // until the clock recovered -- the AP5 mirror.
    now = NaN;
    await rejects(approvals.request(verified, ...pairs[1], deadline),
      "sign_in");
    now = Date.now();
    // Per-account cap is 5 and the original approval still
    // holds its slot: only 4 of 5 further requests fit.
    const r = await Promise.allSettled(Array.from({ length: 5 },
      (_, i) => approvals.request(verified, ...pairs[i + 2], deadline)));
    assert.equal(r.filter((x) => x.status === "fulfilled").length, 4);
  });

test("AQ5 clearTyping exact retry after leaving room succeeds",
  async (t) => {
    const { db, A, room, resolve, q } = await fixture(t);
    const p = presenceService(db, resolve, () => Date.now());
    await p.setTyping("A", { room });
    await p.setTyping("B", { room });
    await q("UPDATE orbit_members SET active=false WHERE room_id=$1 AND account_id=$2",
      [room, A]);
    // Pre-fix: clearTyping required current membership, so the
    // exact lost-response retry (or a clear-on-leave) failed
    // unavailable although clearing one's own device signal is
    // the desired state and can only lower state -- the AJ3
    // unblock mirror. It also made clearTyping a membership
    // oracle for rooms the caller left / never joined.
    assert.deepEqual(await p.clearTyping("A", { room }), {});
    assert.deepEqual(await p.clearTyping("A", { room: uuid() }), {});
    // B's signal is untouched; A's is gone.
    const state = await p.roomState("C", { room });
    assert.equal(state.typing.length, 1);
    assert.notEqual(state.typing[0], A);
  });

test("AQ6 workers bounds scheduled adapter result like reminders",
  async () => {
    const database = { transaction: async (work) =>
      work({ query: async () => ({ rows: [] }) }) };
    const huge = workers({ database,
      scheduled: { dispatchDue: async () =>
        Array.from({ length: 5000 }, (_, i) => ({ id: String(i) })) },
      reminders: {} });
    // Pre-fix: AF6 capped the claimed-reminder list but the
    // scheduled stage trusted dispatchDue's return verbatim --
    // a 5,000-entry (or non-array) result was embedded whole in
    // the tick result. dispatchDue's own contract is at most
    // 50 future + 50 doomed + 50 due = 150 results.
    const result = await huge.runOnce({});
    assert.equal(result.scheduled.length, 150);
    const broken = workers({ database,
      scheduled: { dispatchDue: async () => "not-an-array" },
      reminders: {} });
    await assert.rejects(broken.runOnce({}),
      (e) => e.workerFailed?.includes("scheduled"));
  });
