// REV-09 piece B: eviction-notice flag-off wiring (flags/config/
// server/enrollment/device-approval) + privacy-preview exact
// shapes as published in contracts/ADDA_API_CONTRACT_REV09.patch
// (blocksReceived removed, wouldDelete.blocksIssued only).
// Embedded PGlite only; no real PostgreSQL, no
// production/crypto/auth claim. Flags stay off unless a test
// opts in explicitly in lab.
import { generateKeyPairSync, sign, randomUUID as uuid }
  from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { enrollment } from "../enrollment.mjs";
import { featureFlags, parseFlags } from "../flags.mjs";
import { loadConfig } from "../config.mjs";
import { privacyService } from "../privacy.mjs";
import { NetworkFailure } from "../delivery.mjs";

const keys = (o) => Object.keys(o).sort();
const PAIR = ["access", "accessUntil", "expiresAt", "refresh"];
const deployed = (extra = {}) => ({
  DATABASE_URL: "postgres://u:p@db.internal:5432/adda?sslmode=verify-full",
  OIDC_ISSUER: "https://id.adda-sec02-synthetic.com", OIDC_CLIENT_ID: "adda",
  OIDC_CLIENT_SECRET: "s3cure-random-secret-value-123" /* B65-B realistic fixture */,
  OIDC_REDIRECT_URI: "https://app.adda-sec02-synthetic.com/callback", ...extra,
  // SEC-02 G2 fixture repoint: production pins App Links host.
  ADDA_APP_LINK_HOST: "app.adda-sec02-synthetic.com",
});

test("REV-09B eviction_notice flag: default off, synthetic-only opt-in", () => {
  // Default off in every mode, incl. lab (not a prototype).
  for (const mode of ["lab", "staging", "production", "Production"])
    assert.equal(featureFlags("", mode, true)
      .enabled("eviction_notice"), false, mode);
  assert.equal(featureFlags("").snapshot().eviction_notice, false);
  // Explicit opt-in: lab, or staging with synthetic ack only.
  assert.equal(featureFlags("eviction_notice:on", "lab")
    .enabled("eviction_notice"), true);
  assert.equal(featureFlags("eviction_notice:on", "staging", true)
    .enabled("eviction_notice"), true);
  assert.equal(featureFlags("eviction_notice:on", "staging", false)
    .enabled("eviction_notice"), false);
  assert.equal(featureFlags("eviction_notice:on", "production", true)
    .enabled("eviction_notice"), false);
  assert.equal(featureFlags("eviction_notice:on", "Production", true)
    .enabled("eviction_notice"), false);
  assert.equal(featureFlags("eviction_notice:off", "lab")
    .enabled("eviction_notice"), false);
  // Known token for the strict shared parser; no RPC op rides it.
  assert.equal(parseFlags("eviction_notice:on")
    .get("eviction_notice"), true);
  assert.throws(() => parseFlags("eviction_notice:yes"), /ADDA_FLAGS/);
});

test("REV-09B config: eviction_notice:on startup-refused like privacy", () => {
  assert.equal(loadConfig({ ADDA_FLAGS: "eviction_notice:on" }).mode,
    "lab");
  assert.equal(loadConfig(deployed({ ADDA_MODE: "staging",
    ADDA_SYNTHETIC_DATA: "1", ADDA_FLAGS: "eviction_notice:on" }))
    .mode, "staging");
  for (const env of [
    deployed({ ADDA_MODE: "production",
      ADDA_FLAGS: "eviction_notice:on" }),
    deployed({ ADDA_MODE: "staging",
      ADDA_FLAGS: "eviction_notice:on" }),
    deployed({ ADDA_MODE: "bogus",
      ADDA_FLAGS: "eviction_notice:on" }),
  ]) assert.throws(() => loadConfig(env),
    (e) => e.code === "invalid_config" &&
      e.errors.some((m) => m.includes("eviction_notice")));
  // Off/absent never blocks startup.
  assert.equal(loadConfig(deployed({ ADDA_MODE: "production",
    ADDA_FLAGS: "eviction_notice:off" })).mode, "production");
});

async function seed(db) {
  const accountId = uuid(), deviceId = uuid();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
      [accountId, accountId]);
    await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
      [deviceId, accountId]);
  });
  return { accountId, deviceId };
}

test("REV-09B issue shape: evictedSessions only on exact true, never refresh", async (t) => {
  const db = await testDatabase(t);
  const a = await seed(db), b = await seed(db);
  const issue = (s, p) => s.issue({ issuer: "test",
    subject: p.accountId, deviceId: p.deviceId });
  // Default off: sixth issue evicts silently, exact 4 keys.
  const off = sessions(db);
  let sixth;
  for (let i = 0; i < 6; i++) sixth = await issue(off, a);
  assert.deepEqual(keys(sixth), PAIR);
  // Truthy non-booleans never enable it.
  for (const bad of ["yes", 1, {}, []])
    assert.deepEqual(keys(await issue(
      sessions(db, Date.now, { evictionNotice: bad }), a)), PAIR);
  // Exact true: always present, 0 until the cap bites, then 1.
  const on = sessions(db, Date.now, { evictionNotice: true });
  const first = await issue(on, b);
  assert.deepEqual(keys(first), [...PAIR, "evictedSessions"].sort());
  assert.equal(first.evictedSessions, 0);
  for (let i = 0; i < 4; i++) await issue(on, b);
  const sixthOn = await issue(on, b);
  assert.equal(sixthOn.evictedSessions, 1);
  // Refresh/rotate never carries the field, flag on or off.
  assert.deepEqual(keys(await on.rotate(sixthOn.refresh)), PAIR);
});

function phone() {
  const { publicKey, privateKey } =
    generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    spki: publicKey.export({ type: "spki", format: "der" })
      .toString("base64url"),
    sign: (challenge) => sign("sha256", Buffer.from(challenge),
      privateKey).toString("base64url"),
  };
}
const signIn = async (auth, p, name) => {
  const req = await auth.begin(p.spki, name);
  return auth.finish(req.handle, req.url, p.sign(req.challenge));
};

test("REV-09B enrollment threading: env flag reaches issue + claim", async (t) => {
  const db = await testDatabase(t);
  // Default (empty env): exact 4 keys even on the evicting issue.
  const offAuth = await enrollment(db, { fixture: true, env: {} });
  const p1 = phone();
  let last;
  for (let i = 0; i < 6; i++) last = await signIn(offAuth, p1, "Maya");
  assert.deepEqual(keys(last), PAIR);
  // Lab opt-in via env: 0 first, 1 on the sixth, claim gets 0
  // (new device) with the field present.
  const onAuth = await enrollment(db, { fixture: true,
    env: { ADDA_FLAGS: "eviction_notice:on" } });
  const p2 = phone(), p3 = phone();
  assert.equal((await signIn(onAuth, p2, "Farhan")).evictedSessions, 0);
  for (let i = 0; i < 4; i++) await signIn(onAuth, p2, "Farhan");
  const sixth = await signIn(onAuth, p2, "Farhan");
  assert.equal(sixth.evictedSessions, 1);
  const req0 = await onAuth.begin(p3.spki, "Farhan");
  const req = await onAuth.requestDeviceApproval(
    req0.handle, req0.url, p3.sign(req0.challenge));
  const review = await onAuth.reviewDevice(sixth.access, req.id, p2.spki);
  assert.deepEqual(await onAuth.decideDevice(sixth.access, req.id,
    review.handle, true, p2.sign(review.approveChallenge)),
    { status: "approved" });
  const claimed = await onAuth.claimDevice(req.id,
    p3.sign(req.claimChallenge));
  assert.deepEqual(keys(claimed), [...PAIR, "evictedSessions"].sort());
  assert.equal(claimed.evictedSessions, 0);
  // A malformed flag string fails closed at construction
  // (production/unknown forced-off is the flags matrix above).
  await assert.rejects(enrollment(db, { fixture: true,
    env: { ADDA_FLAGS: "eviction_notice:yes" } }), /ADDA_FLAGS/);
});

test("REV-09B privacy shapes: exact keys, no blocksReceived/blocks", async (t) => {
  const db = await testDatabase(t);
  const a = await seed(db), b = await seed(db);
  await db.transaction(async (c) => {
    // b blocks a; a blocks b. Only a's issued block may count.
    await c.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
      [b.accountId, a.accountId]);
    await c.query("INSERT INTO orbit_blocks(actor,target) VALUES($1,$2)",
      [a.accountId, b.accountId]);
  });
  const resolve = async (c, access) => {
    if (access !== "good") throw new NetworkFailure("sign_in");
    return { accountId: a.accountId, deviceId: a.deviceId };
  };
  const privacy = privacyService(db, resolve);
  const exp = await privacy.exportPreview("good");
  assert.deepEqual(keys(exp),
    ["categories", "generatedAt", "previewOnly"]);
  // B11-A pin fix (test-only; source verified correct): B4-B Z6
  // added 4 own-data categories (refreshTokens, scheduledSettled,
  // directPairs, mlsRekeyPending) to privacy.mjs categoriesOf,
  // 27 -> 31, without updating this pin. Exact shape + counts
  // for this seed (1 account, 1 active device, 1 issued block,
  // everything else 0) so any future drift fails here.
  assert.equal(Object.keys(exp.categories).length, 90) // +layers/vault (B63-B) // +invisible/teleport (B52-B) // +echo/wrapped (B49-B) // +sky/focus (B47-B); // +universe/circle (B46-B) // +pushVault (B42-A) +fairmeet (B42-B) +datekeeper (B43-B) +digest (B44-B)
  assert.deepEqual(exp.categories, {
    devices: 1, activeDevices: 1, deviceKeys: 0, liveSessions: 0,
    friends: 0, blocksIssued: 1, activeMemberships: 0,
    roomsOwned: 0, openRoomsOwned: 0, eventsSent: 0,
    pollsCreated: 0, pollVotes: 0, meetupsCreated: 0,
    meetupRsvps: 0, scheduledPending: 0, chatPrefs: 0,
    savedMessages: 0, attachments: 0, attachmentBytes: 0,
    attachmentGrants: 0, pushTokens: 0, reminderJobs: 0,
    invitesIssued: 0, mlsKeyPackagesLive: 0,
    mlsRosterMemberships: 0, mlsWelcomesPending: 0,
    mlsClaimsMade: 0, refreshTokens: 0, scheduledSettled: 0,
    directPairs: 0, mlsRekeyPending: 0, availability: 0,
    moodPrefs: 0, branchesCreated: 0, branchEventsSent: 0,
    pushVault: 0,
    fairMeetsCreated: 0, fairMeetReports: 0,
    datesOwned: 0, dateReminders: 0, dateTimezone: 0,
    digestChanges: 0, digestState: 0, covers: 0,
    universeConsents: 0, universeAppearance: 0, homeCircles: 0,
    circleCheckins: 0, skyPref: 0, focusSessions: 0,
    pulseOptIn: 0, pulses: 0, echoAnswers: 0,
    wrappedConsents: 0, thoughtConsents: 0, blindRounds: 0,
    invisibleCallPref: 0, teleportHandovers: 0,
    digitalTouches: 0, watchSessions: 0, ghostMessages: 0,
    mutualWishes: 0, memoryEntries: 0,
    memorySearches: 0, translationGlossary: 0,
    draftHandovers: 0, switchProposals: 0,
    saidSessions: 0, jokeEntries: 0,
    micSessions: 0, minuteSessions: 0,
    soundTables: 0, bluffRounds: 0, shieldPosts: 0,
    verseSessions: 0, fusionSessions: 0, shotSessions: 0,
    meshRelay: 0, mysterySessions: 0, surpriseSessions: 0, favourLoops: 0, splitLedgers: 0, promisePacts: 0, fairDraws: 0, borrowBoard: 0, momentPools: 0, xGateEvaluations: 0, doubleLockConsents: 0, messageLayerAudiences: 0, vaultConsents: 0, // +B60-B // +B59-B // +B58-B // +B57-B // +B56-B // +B55-B // +B54-B // +B53-B // +B52-B // +B50-B +B49-B +B48-B +B47-B
  });
  assert.ok(!("blocksReceived" in exp.categories));
  const del = await privacy.deletionPreview("good");
  assert.deepEqual(keys(del), ["blockers", "eligible",
    "generatedAt", "graceDays", "previewOnly", "retainedOrAnonymized",
    "wouldDelete"]);
  // Z6 downstream: wouldDelete 22 -> 28 (roomsOwned,
  // mlsRosterMemberships + the 4 new own-data rows). Exact
  // shape + counts for this seed, same rationale as above.
  assert.equal(Object.keys(del.wouldDelete).length, 81) // +layers/vault (B63-B) // +invisible/teleport (B52-B) // +echo/wrapped (B49-B) // +sky/focus (B47-B); // +B46-B // +pushVault (B42-A) +fairMeetReports (B42-B) +datekeeper (B43-B) +digestState (B44-B)
  assert.deepEqual(del.wouldDelete, {
    account: 1, devices: 1, deviceKeys: 0, sessions: 0,
    friends: 0, blocksIssued: 1, memberships: 0, chatPrefs: 0,
    savedMessages: 0, scheduledPending: 0, attachments: 0,
    attachmentBytes: 0, attachmentGrants: 0, pushTokens: 0,
    reminderJobs: 0, invitesIssued: 0, privateReads: 0,
    receipts: 0, pollVotes: 0, meetupRsvps: 0,
    mlsKeyPackages: 0, mlsWelcomes: 0, roomsOwned: 0,
    mlsRosterMemberships: 0, refreshTokens: 0,
    scheduledSettled: 0, directPairs: 0, mlsRekeyPending: 0,
    availability: 0, moodPrefs: 0, pushVault: 0, fairMeetReports: 0,
    datesOwned: 0, dateReminders: 0, dateTimezone: 0,
    digestState: 0, universeConsents: 0, universeAppearance: 0,
    circleCheckins: 0, skyPref: 0, focusSessions: 0,
    pulseOptIn: 0, pulses: 0, echoAnswers: 0,
    wrappedConsents: 0, thoughtConsents: 0, blindRounds: 0,
    invisibleCallPref: 0, teleportHandovers: 0,
    digitalTouches: 0, watchSessions: 0, ghostMessages: 0,
    mutualWishes: 0, memoryEntries: 0,
    memorySearches: 0, translationGlossary: 0,
    draftHandovers: 0, switchProposals: 0,
    saidSessions: 0, jokeEntries: 0,
    micSessions: 0, minuteSessions: 0,
    soundTables: 0, bluffRounds: 0, shieldPosts: 0,
    verseSessions: 0, fusionSessions: 0, shotSessions: 0,
    meshRelay: 0, mysterySessions: 0, surpriseSessions: 0, favourLoops: 0, splitLedgers: 0, promisePacts: 0, fairDraws: 0, borrowBoard: 0, momentPools: 0, xGateEvaluations: 0, doubleLockConsents: 0, messageLayerAudiences: 0, vaultConsents: 0, // +B60-B // +B59-B // +B58-B // +B57-B // +B56-B // +B55-B // +B54-B // +B53-B // +B52-B // +B50-B +B49-B +B48-B +B47-B
  });
  assert.ok(!("blocks" in del.wouldDelete));
  assert.deepEqual(del.retainedOrAnonymized, {
    eventsSent: 0, branchesCreated: 0, branchEventsSent: 0,
    fairMeetsCreated: 0,
    pollsCreated: 0, meetupsCreated: 0, digestChanges: 0, covers: 0,
    homeCircles: 0,
    mlsCommitsSent: 0, mlsClaimsMade: 0, securityAuditEvents: 0,
  });
  const man = await privacy.exportManifestPreview("good");
  assert.deepEqual(man.categories, exp.categories);
  assert.equal(man.sections.length, 7);
  const sch = await privacy.deletionSchedulePreview("good");
  assert.deepEqual(sch.wouldDelete, del.wouldDelete);
  assert.equal(sch.steps.length, 7);
  for (const preview of [exp, del, man, sch])
    assert.ok(!JSON.stringify(preview).includes("blocksReceived"));
});
