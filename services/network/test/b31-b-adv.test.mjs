// B31-B adversarial BA1-BA6. Synthetic/plaintext-labelled only.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID as uuid } from "node:crypto";
import { normalizeIp, attributeSource, parseTrustedProxies }
  from "../source-attribution.mjs";
import { deferForQuietHours } from "../reminders.mjs";
import { syntheticPushProvider } from "../notifications.mjs";
import { inbox } from "../inbox.mjs";
import { scheduleJob, rescheduleJob } from "../scheduled.mjs";
import { exportPreview, deletionPreview } from "../privacy.mjs";

const T = Date.UTC(2026, 11, 27);

test("BA1 IPv4-compatible IPv6 collapses to the IPv4 source bucket", () => {
  // ::ffff:127.0.0.1 collapsed to 127.0.0.1, but the deprecated
  // IPv4-compatible form ::127.0.0.1 / ::7f00:1 did not, so one
  // client aliased into two per-source ceremony buckets.
  assert.equal(normalizeIp("::127.0.0.1"), "127.0.0.1");
  assert.equal(normalizeIp("::7f00:1"), "127.0.0.1");
  assert.equal(normalizeIp("0:0:0:0:0:0:7f00:0001"), "127.0.0.1");
  // :: and ::1 are not compatible hosts; they stay IPv6.
  assert.equal(normalizeIp("::"), "::");
  assert.equal(normalizeIp("::1"), "::1");
  const trusted = parseTrustedProxies("10.0.0.1");
  const via = (xff) => attributeSource(
    { remoteAddress: "10.0.0.1", headers: { "x-forwarded-for": xff } },
    trusted).source;
  assert.equal(via("::7f00:1"), via("127.0.0.1"));
});

test("BA2 quiet deferral lands on the window end, not seconds past it", () => {
  // Dhaka is UTC+6: 16:00:30Z is 22:00:30 Dhaka, quiet 22:00-23:00.
  // The wait was added to the un-floored instant, so the deferral
  // landed at 23:00:30 Dhaka -- and against a 23:00:15 start it
  // was discarded entirely, leaving the reminder inside quiet.
  const at = Date.UTC(2026, 0, 1, 16, 0, 30);
  const starts = Date.UTC(2026, 0, 1, 17, 0, 15);
  assert.equal(deferForQuietHours(at, starts, 22 * 60, 23 * 60),
    Date.UTC(2026, 0, 1, 17, 0, 0));
  // Whole-minute instants defer exactly as before.
  const whole = Date.UTC(2026, 0, 1, 16, 0, 0);
  assert.equal(deferForQuietHours(whole, starts, 22 * 60, 23 * 60),
    Date.UTC(2026, 0, 1, 17, 0, 0));
});

test("BA3 synthetic provider bounds deviceId and refuses null message", async () => {
  // expiredDevices ids were bounded <=128 (AT3) but send()'s
  // deviceId was any non-empty string, retained verbatim in the
  // bounded-count log: 1000 entries x 100k chars. A null message
  // crashed with a TypeError instead of the provider's refusal.
  const p = syntheticPushProvider({ maxLog: 2 });
  await assert.rejects(
    p.send({ deviceId: "x".repeat(100000), provider: "fcm",
      kind: "message", dedupKey: "k" }),
    (e) => e.code === "invalid_request");
  await assert.rejects(p.send(null),
    (e) => e.code === "invalid_request");
  assert.equal(p.log.length, 0);
  assert.deepEqual(await p.send({ deviceId: "device-1",
    provider: "fcm", kind: "message", dedupKey: "k" }), { ok: true });
  assert.equal(p.log.length, 1);
});

test("BA4 inbox syncAll bounds adapter event/receipt/scalar fields", async () => {
  // AR5 copied only known PAGE fields, but each event/receipt
  // object and the rev/floor/next scalars were handed to the
  // client verbatim, so one bloated event defeated the
  // entries*limit response bound just the same.
  const roomId = uuid();
  const mk = (page) => inbox(
    { transaction: async (w) => w({}) },
    async () => ({ accountId: uuid(), deviceId: uuid() }),
    { sync: async () => page },
    async () => {}, () => T);
  const bloated = { rev: 1, floor: 0,
    events: [{ seq: 1, kind: "message", blob: "x".repeat(100000) }],
    next: 1,
    receipts: [{ accountId: "a", through: 1,
      blob: "x".repeat(100000) }],
    more: false };
  const r = await mk(bloated).syncAll("A",
    { cursors: { [roomId]: 0 }, limit: 50 });
  assert.deepEqual(r.rooms[roomId], { rev: 1, floor: 0,
    events: [{ seq: 1, kind: "message" }], next: 1,
    receipts: [{ accountId: "a", through: 1 }], more: false });
  const badEnvelope = { rev: 1, floor: 0,
    events: [{ seq: 1, envelope: "x".repeat(100000) }],
    next: 1, receipts: [], more: false };
  const r2 = await mk(badEnvelope).syncAll("A",
    { cursors: { [roomId]: 0 }, limit: 50 });
  assert.deepEqual(r2.rooms[roomId], { error: "internal_error" });
  const badScalar = { rev: "x".repeat(100000), floor: 0,
    events: [{ seq: 1 }], next: 1, receipts: [], more: false };
  const r3 = await mk(badScalar).syncAll("A",
    { cursors: { [roomId]: 0 }, limit: 50 });
  assert.deepEqual(r3.rooms[roomId], { error: "internal_error" });
  // Sane page (AR5 shape) passes through unchanged.
  const sane = { rev: 1, floor: 0, events: [{ seq: 1 }],
    next: 1, receipts: [], more: false };
  const r4 = await mk(sane).syncAll("A",
    { cursors: { [roomId]: 0 }, limit: 50 });
  assert.deepEqual(r4.rooms[roomId], sane);
});

test("BA5 rescheduleJob refuses a shapeless pending job", () => {
  // scheduleJob validates id/room/clientId/envelope/rev (AE6/AV5)
  // but rescheduleJob only checked status, so a pending-shaped
  // object with no dispatchable fields was rescheduled and
  // retained on device as a job that could never dispatch.
  assert.throws(() => rescheduleJob({ status: "pending" },
    T + 60000, T), /invalid_job/);
  assert.throws(() => rescheduleJob(
    { status: "pending", id: "j", room: "r", clientId: "c",
      envelope: "not base64!", rev: 1, sendAt: T + 1000 },
    T + 60000, T), /invalid_job/);
  const job = scheduleJob({ id: "j", room: "r", rev: 1,
    clientId: "c", envelope: "aGVsbG8", sendAt: T + 1000 }, T);
  assert.equal(rescheduleJob(job, T + 60000, T).sendAt, T + 60000);
  assert.throws(() => rescheduleJob(
    { ...job, status: "cancelled" }, T + 60000, T), /not_pending/);
});

test("BA6 privacy preview refuses a counts row with missing fields", async () => {
  // AV4 validated the shape of count fields PRESENT in the row,
  // but a row missing most counts passed: categories came back
  // undefined and blocker arithmetic read undefined > 0 as
  // false, so deletionPreview reported eligible on no evidence.
  const accountId = uuid();
  const stub = (row) => ({ query: async () => ({ rows: [row] }) });
  await assert.rejects(
    exportPreview(stub({ account: 1, attachmentBytes: "0", devices: 0 }), accountId, T),
    (e) => e.code === "unavailable");
  await assert.rejects(
    deletionPreview(stub({ account: 1, attachmentBytes: "0" }), accountId, T),
    (e) => e.code === "unavailable");
  const fields = ["devices", "activeDevices", "deviceKeys", "sessions",
    "liveSessions", "friends", "blocksIssued", "memberships",
    "activeMemberships", "roomsOwned", "openRoomsOwned",
    "ownedGroupRoomsWithOtherMembers", "eventsSent", "pollsCreated",
    "pollVotes", "meetupsCreated", "meetupRsvps", "scheduledPending",
    "chatPrefs", "savedMessages", "attachments", "attachmentGrants",
    "pushTokens", "reminderJobs", "invitesIssued", "privateReads",
    "receipts", "mlsKeyPackages", "mlsKeyPackagesLive",
    "mlsRosterMemberships", "mlsWelcomesPending", "mlsWelcomes",
    "mlsCommitsSent", "mlsClaimsMade", "mlsSoleRosterOpenGroups",
    "securityAuditEvents", "refreshTokens", "scheduledSettled",
    "directPairs", "mlsRekeyPending", "availability",
    "moodPrefs", "branchesCreated", "branchEventsSent",
    "pushVault", "fairMeetsCreated", "fairMeetReports",
    "datesOwned", "dateReminders", "dateTimezone",
    "digestChanges", "digestState", "covers",
    "universeConsents", "universeAppearance", "homeCircles",
    "circleCheckins", "skyPref", "focusSessions",
    "pulseOptIn", "pulses",
    "echoAnswers", "wrappedConsents",
    "thoughtConsents", "blindRounds",
    "invisibleCallPref", "teleportHandovers",
    "digitalTouches", "watchSessions", "ghostMessages",
    "mutualWishes", "memoryEntries",
    "memorySearches", "translationGlossary",
    "draftHandovers", "switchProposals",
    "saidSessions", "jokeEntries",
    "micSessions", "minuteSessions",
    "soundTables", "bluffRounds", "shieldPosts",
    "verseSessions", "fusionSessions", "shotSessions",
    "meshRelay", "mysterySessions", "surpriseSessions", "favourLoops", "splitLedgers", "promisePacts", "fairDraws", "borrowBoard", "momentPools", "xGateEvaluations", "doubleLockConsents",
    "messageLayerAudiences", "vaultConsents"]; // +B63-B // +B61-A pin (B60-B category) // +B59-B // +B58-B // +B57-B // +B56-B // +B55-B // +B54-B // +B53-B // +B52-B // +B51-B // +B50-B // +B49-B // +B48-B +B47-B
  const full = { account: 1, attachmentBytes: "0",
    ...Object.fromEntries(fields.map((f) => [f, 0])) };
  const ok = await exportPreview(stub(full), accountId, T);
  assert.equal(ok.categories.devices, 0);
  assert.equal(ok.categories.attachmentBytes, 0);
});
