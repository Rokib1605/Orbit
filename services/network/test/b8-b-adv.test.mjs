// B8-B adversarial next: AD1-AD6 (see REPORT.md). Embedded
// PGlite only; flags off, synthetic. No push/device/production
// claim.
import { randomUUID as uuid, createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { availabilityService } from "../availability.mjs";
import { relationships } from "../relationships.mjs";
import { planReminders, createReminderDispatcher } from "../reminders.mjs";
import { syntheticObjectStore } from "../object-store.mjs";
import { notificationDispatcher } from "../notifications.mjs";

const Y10 = 10 * 365 * 86400_000;
async function fixture(t) {
  const db = await testDatabase(t);
  const A = uuid(), B = uuid(), dA = uuid(), dB = uuid();
  await db.transaction(async (c) => {
    for (const [a, d] of [[A, dA], [B, dB]]) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)", [a, a]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [d, a]);
    }
  });
  const resolve = async (_db, access) => access === "A"
    ? { accountId: A, deviceId: dA } : { accountId: B, deviceId: dB };
  return { db, A, B, resolve };
}

test("AD1 future-dated availability entry/tombstone cannot live for years",
  async (t) => {
    const { db, A, resolve } = await fixture(t);
    const T = Date.now();
    let clock = T + Y10;
    const av = availabilityService(db, resolve, () => clock);
    await av.set("A", { status: "quiet", ttlMinutes: 5 });
    clock = T;
    // Pre-fix: quiet until +10y, sweep removed 0.
    assert.deepEqual(av.quietInfo(A), { quiet: false, until: null });
    // A fresh set after correction applies (no future tombstone).
    const applied = await av.set("A", { status: "busy", ttlMinutes: 5,
      clientAt: T + 1000 });
    assert.equal(applied.status, "busy");
    assert.equal(av.quietInfo(A).quiet, false);
    // Sweep reclaims a future-dated entry untouched by reads.
    clock = T + Y10;
    await av.set("A", { status: "quiet", ttlMinutes: 5 });
    clock = T;
    assert.equal(av.sweep(T), 1);
    assert.deepEqual(av.quietInfo(A), { quiet: false, until: null });
    // Normal entry still lives for its ttl.
    await av.set("A", { status: "quiet", ttlMinutes: 5 });
    assert.equal(av.quietInfo(A).quiet, true);
  });

test("AD2 future-dated invite code is not acceptable after correction",
  async (t) => {
    const { db, resolve } = await fixture(t);
    const T = Date.now();
    const future = relationships(db, resolve, () => T + Y10);
    const inv = await future.invite("A");
    const now = relationships(db, resolve, () => T);
    // Pre-fix: accepted, friendship created from a 10-min code.
    await assert.rejects(now.accept("B", inv.code),
      (e) => e.code === "invite_unavailable");
    // A sane invite still works end to end.
    const good = await now.invite("A");
    const profile = await now.accept("B", good.code);
    assert.equal(profile.friends.length, 1);
    // NaN clock fails closed, not Invalid Date into the DB.
    const broken = relationships(db, resolve, () => NaN);
    await assert.rejects(broken.invite("A"),
      (e) => e.code === "unavailable");
  });

test("AD3 planReminders is linear, bounded and shape-safe", () => {
  const T = Date.now();
  const plan = { id: "plan-1", revision: 1, startsAt: T + 3600_000,
    confirmed: true, cancelled: false };
  const attendees = Array.from({ length: 512 }, (_, i) => ({
    accountId: "a" + i, going: true, muted: false }));
  const started = Date.now();
  const jobs = planReminders(plan, attendees, T);
  assert.equal(jobs.length, 1024);
  assert.ok(Date.now() - started < 2000, "planning must not be quadratic");
  // Pre-fix: 20k attendees took ~11.5 s and minted 40k jobs.
  const huge = Array.from({ length: 20000 }, (_, i) => ({
    accountId: "a" + i, going: true, muted: false }));
  assert.deepEqual(planReminders(plan, huge, T), []);
  assert.deepEqual(planReminders(plan, null, T), []);
  assert.deepEqual(planReminders({ ...plan, id: "p".repeat(129) },
    attendees.slice(0, 2), T), []);
  // Duplicate recipient still excluded; normal pair still planned.
  assert.deepEqual(planReminders(plan,
    [attendees[0], attendees[0]], T), []);
  assert.equal(planReminders(plan, attendees.slice(0, 2), T).length, 4);
});

test("AD4 synthetic object store bounds blob count, not only bytes",
  async (t) => {
    const { A } = await fixture(t);
    const store = syntheticObjectStore({ mode: "lab",
      maxTotalBytes: 100000, maxBlobs: 3 });
    const bytes = new Uint8Array([1]);
    const sha = createHash("sha256").update(bytes).digest("base64url");
    const put = (i) => store.put({ accountId: A,
      blobRef: "ref" + i + "xxxx", sha256: sha, sizeBytes: 1, bytes });
    await put(0); await put(1); await put(2);
    // Pre-fix: maxBlobs ignored, tiny blobs stored without count
    // bound (5000 under a 100 KB byte cap in the probe).
    await assert.rejects(put(3), (e) => e.code === "rate_limited");
    // Identical re-put idempotent at cap; remove frees a slot.
    assert.equal((await put(0)).duplicate, true);
    await store.remove({ accountId: A, blobRef: "ref0xxxx" });
    assert.equal((await put(3)).duplicate, false);
    assert.throws(() => syntheticObjectStore({ mode: "lab",
      maxBlobs: NaN }), (e) => e.code === "invalid_request");
  });

test("AD5 reminder dispatcher drops malformed/duplicate/excess targets",
  async () => {
    const sent = [];
    const many = Array.from({ length: 100 }, (_, i) => ({
      deviceId: "d" + i, provider: "fcm" }));
    const disp = createReminderDispatcher({
      pushTokens: { targets: async (account) => account === "many"
        ? many
        : [{ deviceId: "d1", provider: "fcm" }, null,
           { deviceId: "d2", provider: "fcm" },
           { deviceId: "d1", provider: "fcm" },
           { deviceId: "", provider: "fcm" },
           { deviceId: "d3", provider: "carrier-pigeon" }] },
      provider: { synthetic: true, send: async (m) => {
        sent.push(m.deviceId); return { ok: true }; } },
    });
    // Pre-fix: TypeError on the null entry, nothing sent.
    assert.deepEqual(await disp({ jobId: "j1", accountId: "acct" }),
      { sent: 2, expired: 0, targets: 2, synthetic: true });
    assert.deepEqual(sent, ["d1", "d2"]);
    const capped = await disp({ jobId: "j2", accountId: "many" });
    assert.equal(capped.targets, 30);
    assert.equal(capped.sent, 30);
    // Oversized job/account ids never reach targets/provider.
    assert.deepEqual(await disp({ jobId: "j".repeat(129),
      accountId: "acct" }), { sent: 0, suppressed: "no_targets" });
  });

test("AD6 future-dated notification dedup/retry stamps recover",
  async () => {
    const T = Date.now();
    let clock = T + Y10;
    const sent = [];
    const nd = notificationDispatcher({
      pushTokens: { targets: async () =>
        [{ deviceId: "d1", provider: "fcm" }] },
      provider: { send: async (m) => {
        sent.push(m.dedupKey); return { ok: true }; } },
      clock: () => clock,
    });
    assert.equal((await nd.dispatch("acct", "k1", "message")).sent, 1);
    clock = T + 2 * 3600_000;
    // Pre-fix: still duplicate (expiry was +10y, window is 1 h).
    assert.equal((await nd.dispatch("acct", "k1", "message")).sent, 1);
    assert.deepEqual(sent, ["k1", "k1"]);
    // Same-window dedup still holds at a sane clock.
    assert.equal((await nd.dispatch("acct", "k1", "message")).duplicate,
      true);
    // Retry queued under a stepped clock runs after correction.
    let clock2 = T + Y10;
    const nd2 = notificationDispatcher({
      pushTokens: { targets: async () =>
        [{ deviceId: "d1", provider: "fcm" }] },
      provider: { send: async () => { throw new Error("down"); } },
      clock: () => clock2,
    });
    await nd2.dispatch("acct", "k2", "message");
    assert.equal(nd2.pendingRetries(), 1);
    clock2 = T + 86400_000;
    // Pre-fix: attempted 0, pending 1 (nextAt +10y).
    const retried = await nd2.runRetries();
    assert.equal(retried.attempted, 1);
  });
