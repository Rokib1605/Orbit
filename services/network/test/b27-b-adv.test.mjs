// B27-B adversarial AW1-AW6. Synthetic/plaintext-labelled only.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID as uuid } from "node:crypto";
import { audit } from "../audit.mjs";
import { scrubString } from "../log-redaction.mjs";
import { databaseCleanup } from "../cleanup.mjs";
import { testDatabase } from "./database-fixture.mjs";
import { workers } from "../workers.mjs";
import { turnCredentials } from "../turn.mjs";
import { availabilityService } from "../availability.mjs";

test("AW1 audit fails closed on a malformed to_regclass result", async () => {
  // AS1 validated event/ids, but an empty/malformed guard result
  // read as "table absent" and the audit row was silently
  // dropped while the protected action committed.
  for (const rows of [[], [{}], [{ present: undefined }],
    [{ present: "" }], [{ present: {} }], [{ present: false }]]) {
    const db = { query: async () => ({ rows }) };
    await assert.rejects(() => audit(db, "logout_all", "acct-1", null),
      /audit/, JSON.stringify(rows));
  }
  // Genuinely absent table (present === null) still returns, and
  // a present table (name or oid form) still inserts.
  const absent = { query: async () => ({ rows: [{ present: null }] }) };
  await audit(absent, "logout_all", "acct-1", null);
  for (const present of ["orbit_security_audit", 16401]) {
    const calls = [];
    const db = { query: async (sql, params) => {
      calls.push([sql, params]);
      return { rows: sql.includes("to_regclass") ? [{ present }] : [] };
    } };
    await audit(db, "logout_all", "acct-1", null);
    assert.equal(calls.length, 2);
    assert.match(calls[1][0], /INSERT INTO orbit_security_audit/);
  }
});

test("AW2 log scrubber redacts camelCase/plain credential keys in free text", () => {
  // AT1 mirrored the content/PII key set into free text, but the
  // credential keys themselves were only partly there: short
  // values under token/authorization/accessToken/deviceKey/...
  // leaked verbatim (object-key redaction already covered them).
  for (const key of ["token", "authorization", "accessToken",
    "refreshToken", "idToken", "sessionToken", "deviceKey",
    "privateKey", "publicKey", "subjectId"]) {
    assert.ok(!scrubString(`${key}: v12345 end`).includes("v12345"),
      key + " leaked in KV form");
    assert.ok(!scrubString(`?${key}=v12345&x=1`).includes("v12345"),
      key + " leaked in query form");
  }
  // Scheme + credential is one value, not two tokens.
  assert.ok(!scrubString("authorization: Basic dXNlcjpwYXNz end")
    .includes("dXNlcjpwYXNz"));
  // Benign lookalikes stay readable.
  assert.equal(scrubString("tokenCount: 3 author: bob status: ok"),
    "tokenCount: 3 author: bob status: ok");
});

test("AW3 cleanup reaps future-dated invites, not only expired ones", async (t) => {
  // AG1 reaped future-dated invites on the issuer's next invite()
  // (cap path), but cleanup only deleted expires_at < now, so a
  // code minted under a stepped-forward clock -- and its
  // cancelled-invite rows, which cascade only with the invite --
  // was retained for years if the issuer never invited again.
  const db = await testDatabase(t);
  const a = uuid(), b = uuid(), now = Date.now();
  await db.transaction(async (c) => {
    await c.query("INSERT INTO orbit_accounts VALUES($1,'test',$2),($3,'test',$4)",
      [a, a, b, b]);
    await c.query(`INSERT INTO orbit_invites(hash,issuer,expires_at) VALUES
      ('expired',$1,$2),('live',$1,$3),('future',$1,$4)`,
      [a, new Date(now - 60_000), new Date(now + 5 * 60_000),
        new Date(now + 10 * 365 * 86400_000)]);
    await c.query(`INSERT INTO orbit_cancelled_invites(hash,recipient)
      VALUES('live',$1),('future',$1)`, [b]);
  });
  const counts = await databaseCleanup(db).runOnce();
  assert.equal(counts.invites, 2);
  const left = await db.transaction(async (c) => ({
    invites: (await c.query("SELECT hash FROM orbit_invites")).rows
      .map((r) => r.hash),
    cancelled: (await c.query(
      "SELECT hash FROM orbit_cancelled_invites")).rows.map((r) => r.hash),
  }));
  assert.deepEqual(left.invites, ["live"]);
  assert.deepEqual(left.cancelled, ["live"]);
});

test("AW4 workers bounds the cleanup stage result like other stages", async () => {
  // AU2 bounded notificationRetries, AQ6 scheduled, AF6
  // reminders -- but the cleanup result was embedded verbatim,
  // so a broken adapter's huge/non-object result rode in every
  // tick result.
  const db = { transaction: async (f) =>
    f({ query: async () => ({ rows: [] }) }) };
  const base = { database: db,
    scheduled: { dispatchDue: async () => [] }, reminders: {} };
  const w = workers({ ...base, cleanup: { runOnce: async () => ({
    invites: 2, sessions: 1, skipped: ["polls"],
    blob: "x".repeat(100_000), nested: { deep: true },
    mlsRetention: { enabled: false, dryRun: true, retentionDays: null,
      cutoff: null, candidateGroups: 0, excludedPendingRekeyGroups: 0,
      counts: { groups: 0, members: 0, commits: 0, welcomes: 0,
        rekeyQueue: 0, keyPackages: 0, claimAudit: 0, blob: "y" } },
  }) } });
  const r = await w.runOnce();
  assert.equal(r.cleaned.invites, 2);
  assert.equal(r.cleaned.sessions, 1);
  assert.deepEqual(r.cleaned.skipped, ["polls"]);
  assert.equal(r.cleaned.blob, undefined);
  assert.equal(r.cleaned.nested, undefined);
  assert.equal(r.cleaned.mlsRetention.enabled, false);
  assert.equal(r.cleaned.mlsRetention.counts.blob, undefined);
  // A non-object result fails the stage visibly, other stages ran.
  const w2 = workers({ ...base,
    cleanup: { runOnce: async () => "nope" } });
  await assert.rejects(() => w2.runOnce(), (error) => {
    assert.deepEqual(error.workerFailed, ["cleanup"]);
    assert.equal(error.workerResult.cleaned, null);
    assert.deepEqual(error.workerResult.scheduled, []);
    return true;
  });
  // The clock-ahead deferral shape still passes through.
  const w3 = workers({ ...base, cleanup: { runOnce: async () => {
    throw new Error("invalid clock: ahead of database clock");
  } } });
  const deferred = await w3.runOnce();
  assert.deepEqual(deferred.cleaned.skipped,
    ["cleanup:clock-ahead-of-database"]);
});

test("AW5 TURN mint refuses numeric hosts that are not valid IPv4", () => {
  // AM6 validated port/labels, but an all-numeric host passed as
  // DNS labels: 999.999.999.999 / 123.456 / example.123 are not
  // valid IPv4 and an all-numeric TLD is not valid DNS, so a
  // lenient client parser reads a different host than validated.
  const mint = (url) => turnCredentials({ urls: [url],
    secret: "s".repeat(32), accountId: "acct1" });
  for (const url of ["turn:999.999.999.999:3478", "turn:123.456:3478",
    "turn:example.123:3478", "turn:1.2.3.4.5:3478"])
    assert.throws(() => mint(url), undefined, url);
  for (const url of ["turn:127.0.0.1:3478",
    "turn:turn.example.com:3478", "turn:[::1]:3478"])
    assert.equal(mint(url).iceServers[0].urls[0], url);
});

test("AW6 availability disconnect retains no tombstone for a malformed id", () => {
  // disconnect() tombstoned whatever it was handed, so a broken
  // caller retaining a 100k-char/object id per call grew the
  // tombstone/version maps until sweep (24 h) -- the AU6/AV4
  // unvalidated-identity retention class in this module.
  const av = availabilityService(
    { transaction: async (f) => f({}) },
    async () => ({ accountId: "acct-1" }), () => 1_700_000_000_000);
  const huge = "y".repeat(100_000);
  assert.equal(av.disconnect(huge), false);
  assert.equal(av.versionOf(huge), 0);
  assert.equal(av.disconnect({}), false);
  assert.equal(av.disconnect(null), false);
  // A conforming id still tombstones (replay guard intact).
  assert.equal(av.disconnect("acct-1"), false);
  assert.equal(av.versionOf("acct-1"), 1);
});
