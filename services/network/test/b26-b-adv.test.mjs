// B26-B adversarial AV1-AV6. Synthetic/plaintext-labelled only.
import test from "node:test";
import assert from "node:assert/strict";
import { planReminders, reminderStillValid } from "../reminders.mjs";
import { postgres } from "../database.mjs";
import { createCall, transition, expireIfRinging, expireIfStale }
  from "../calls.mjs";
import { exportPreview } from "../privacy.mjs";
import { scheduleJob } from "../scheduled.mjs";
import { meetups } from "../meetups.mjs";

const T = 1_700_000_000_000;
const UUID = "123e4567-e89b-42d3-a456-426614174000";

test("AV1 reminder jobId hash input is unambiguous across plan/account", () => {
  // jobId hashed `${plan.id}:r${revision}:${accountId}:${offset}`
  // with free-form (<=128 char) ids, so colon-bearing ids collided:
  // plan "x:r1:y" rev2 acct "z" == plan "x" rev1 acct "y:r2:z".
  // The second reminder's job row deduped against the first's
  // (ON CONFLICT(job_id) DO NOTHING) and was silently lost.
  const attendee = (accountId) =>
    ({ accountId, going: true, muted: false });
  const planA = { id: "x:r1:y", revision: 2, startsAt: T + 3600_000,
    confirmed: true, cancelled: false };
  const planB = { id: "x", revision: 1, startsAt: T + 3600_000,
    confirmed: true, cancelled: false };
  const a = planReminders(planA, [attendee("z")], T);
  const b = planReminders(planB, [attendee("y:r2:z")], T);
  assert.equal(a.length, 2);
  assert.equal(b.length, 2);
  const idsA = new Set(a.map((j) => j.jobId));
  assert.ok(b.every((j) => !idsA.has(j.jobId)),
    "distinct plan/account pairs minted identical jobIds");
  // Deterministic for the same pair, and still self-validating.
  assert.deepEqual(
    planReminders(planA, [attendee("z")], T).map((j) => j.jobId),
    a.map((j) => j.jobId));
  const due = a.find((j) => j.offsetMinutes === 30);
  assert.equal(reminderStillValid(due, planA, attendee("z"),
    T + 30 * 60_000), true);
});

test("AV2 postgres() mirrors config bad-host refusal at its own boundary", async () => {
  // AT6 mirrored the param allowlist, but a direct caller could
  // still hand postgres() a comma multi-host or an encoded-NUL
  // host/user/database that config.mjs refuses in every mode
  // (REV-18/19/20): pg/libpq connect to/as something other
  // than the reviewed host. (A leading-slash socket host stays
  // allowed here like config: server.mjs passes the reviewed
  // staging-local URL through this boundary.)
  for (const url of [
    "postgres://u:p@127.0.0.1,db.example/adda",
    "postgres://u:p@db.example%00.evil.example/adda",
    "postgres://u:p@db.example%2Fevil.example/adda",
    "postgres://u%00x:p@db.example/adda",
    "postgres://u:p@db.example/adda%00evil",
  ]) {
    let db = null;
    try {
      db = postgres(url);
      assert.fail("accepted " + url);
    } catch (error) {
      assert.match(error.message, /Invalid connection string/);
    } finally {
      await db?.close();
    }
  }
  // Ordinary reviewed shapes still construct (pool is lazy).
  for (const url of [
    "postgres://u:p@127.0.0.1:5432/adda",
    "postgres://u:p@[::1]:5432/adda",
    "postgres://u:p@db.example/adda?sslmode=verify-full",
  ]) {
    const db = postgres(url);
    await db.close();
  }
});

test("AV3 unknown call state always expires via the sweep paths", () => {
  // AS3 made transition() refuse a bogus/prototype state with
  // invalid_transition (pinned there, unchanged), but
  // expireIfRinging/expireIfStale returned such a call unchanged
  // until the absolute lifetime, so sweep never reclaimed it
  // and both parties stayed busy for hours.
  const base = createCall({ id: "c1", caller: "a", callee: "b", now: T });
  for (const state of ["bogus", "__proto__", "constructor"]) {
    const call = { ...base, state, stateSince: T };
    assert.equal(expireIfRinging(call, T + 1000).state, "ended");
    assert.equal(expireIfStale(call, T + 1000).state, "ended");
    // Transitions from an unknown state still refuse (AS3).
    assert.throws(() => transition(call, "ringing", { now: T + 1000 }),
      /invalid_transition/);
  }
  // Known states are untouched.
  assert.equal(transition(base, "ringing", { now: T + 1000 }).state,
    "ringing");
  assert.equal(expireIfStale(
    { ...base, state: "connected", stateSince: T }, T + 1000).state,
    "connected");
});

test("AV4 privacy preview validates count shapes from the db adapter", async () => {
  // counts() embedded row fields verbatim: a broken adapter's
  // object/string/negative "count" rode into the preview (and
  // blocker arithmetic) instead of failing closed unavailable.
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
  const good = Object.fromEntries(fields.map((f) => [f, 0]));
  const preview = (row) => exportPreview(
    { query: async () => ({ rows: [row] }) }, UUID, T);
  const ok = await preview(
    { account: 1, attachmentBytes: "5", ...good, devices: 2 });
  assert.equal(ok.categories.devices, 2);
  assert.equal(ok.categories.attachmentBytes, 5);
  for (const bad of [
    { devices: { blob: "x".repeat(100000) } },
    { friends: -3 },
    { eventsSent: "7" },
    { attachmentBytes: "not-a-number" },
    { roomsOwned: 1.5 },
  ]) {
    await assert.rejects(
      preview({ account: 1, attachmentBytes: "5", ...good, ...bad }),
      (error) => error.code === "unavailable");
  }
});

test("AV5 pure scheduleJob requires base64url envelope and safe rev", () => {
  // AE6 bounded the pure device-queue shapes, but envelope was
  // any <=16384-char string and rev any integer: a job with a
  // non-base64url envelope (which the service queue and delivery
  // both refuse at dispatch) or an unsafe-integer revision was
  // retained on device and could never dispatch or match a rev.
  const job = { id: "j1", room: "r1", rev: 1, clientId: "c1",
    envelope: "aGVsbG8", sendAt: T + 60_000 };
  assert.equal(scheduleJob(job, T).status, "pending");
  for (const bad of [
    { envelope: "!!!not-base64url!!!" },
    { envelope: "aGVsbG8=" }, // padded: not the canonical form
    { envelope: "A".repeat(16385) },
    { rev: 2 ** 60 },
    { rev: 0 },
  ]) {
    assert.throws(() => scheduleJob({ ...job, ...bad }, T),
      /invalid_job/);
  }
});

test("AV6 meetup text bounds raw length, not just trimmed length", async () => {
  // text() measured only the trimmed length, so a title of one
  // character plus 100k spaces passed validation and reached
  // the transaction (polls/session-label siblings bound the raw
  // string). Stored value is trimmed, so this is pure input
  // amplification past the documented 120/200 caps.
  let reached = 0;
  const api = meetups(
    { transaction: async () => { reached++; throw new Error("reached"); } },
    async () => ({}), () => T);
  const startsAt = new Date(T + 3600_000).toISOString();
  for (const data of [
    { room: UUID, startsAt, title: "x" + " ".repeat(100000) },
    { room: UUID, startsAt, location: " ".repeat(100000) + "x" },
  ]) {
    await assert.rejects(api.create("tok", data),
      (error) => error.code === "invalid_request");
  }
  assert.equal(reached, 0);
  // Ordinary padding within the cap still validates (reaches the
  // transaction stub, which is the marker it passed validation).
  await assert.rejects(
    api.create("tok", { room: UUID, startsAt, title: "  picnic  " }),
    /reached/);
  assert.equal(reached, 1);
});
