// B79-C refresh rotation/reuse, logout-all/revocation and
// account-recovery adversarial pins. Embedded/localhost only:
// PGlite, lab fixture identity, in-memory identity store.
// No real provider, credential, device or network egress.
//
// Genuine gaps reproduced first (failed pre-fix):
//  BC79-1 shape-invalid refresh junk consumed the global
//    refresh ceiling + a limiter bucket + a hash of up to
//    64 KiB, although ceremony routes already shape-validate
//    before throttling (only well-formed attempts count).
//    6000 junk/min could 429 every legitimate refresh.
//  BC79-2 identity store (lab) had no future-dated bound:
//    a session minted under a stepped-forward clock stayed
//    immortal after correction (network AB1 parity missing),
//    incl. the pending-device approval deadline.
//  BC79-3 identity store had no logout_all: one device's
//    logout left every other device/refresh family live and
//    there was no account-wide revocation op at all.
//  BC79-4 identity store minted unbounded sessions per
//    device (network cap is 5, silent eviction, pinned) and
//    unbounded refresh rows per family (network cap 1000).
// Pins (already correct, locked in): grace-once then reuse
// nukes the family, 24 h absolute family cap, logout_all
// kills every device+refresh but not other accounts,
// revoked-device access dies immediately, recovery is
// OIDC re-proof + device proof (known device = sign-in
// equivalent and does NOT revoke other sessions --
// logout_all/revoke are the revocation tools; unknown
// device = approval, foreign key / unknown account =
// generic sign_in, lost-all-devices refused), approval
// code single-use/expiry/cross-account.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID as uuid, sign }
  from "node:crypto";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { enrollment } from "../enrollment.mjs";
import { createNetworkServer } from "../http.mjs";
import { NetworkFailure } from "../delivery.mjs";
import { store } from "../../identity/store.mjs";

const signIn = (e) => e.code === "sign_in";
const HOUR = 3600_000;

async function seed(db, accounts) {
  await db.transaction(async (c) => {
    for (const [account, devices] of accounts) {
      await c.query(
        "INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [account, account]);
      for (const device of devices)
        await c.query(
          "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
          [device, account]);
    }
  });
}

test("network: grace once, reuse nukes family, 24h absolute cap",
  async (t) => {
    const db = await testDatabase(t);
    const account = uuid(), device = uuid();
    await seed(db, [[account, [device]]]);
    let now = Date.now();
    const s = sessions(db, () => now);
    const issue = () => s.issue(
      { issuer: "test", subject: account, deviceId: device });

    const first = await issue();
    now += 1000;
    const winner = await s.rotate(first.refresh);
    // Concurrent-retry grace: immediately-previous token once.
    const grace = await s.rotate(first.refresh);
    assert.ok(grace.access && grace.refresh);
    // Third presentation is reuse: family dies, including the
    // winner/grace successors and the live access token.
    await assert.rejects(s.rotate(first.refresh), signIn);
    await assert.rejects(s.rotate(winner.refresh), signIn);
    await assert.rejects(s.rotate(grace.refresh), signIn);
    await assert.rejects(s.scope(grace.access), signIn);
    await assert.rejects(s.scope(winner.access), signIn);

    // Absolute family cap: rotation near the deadline mints
    // access only up to the deadline, never beyond it, and
    // after it both tokens are dead (no sliding renewal).
    const family = await issue();
    const deadline = +family.expiresAt;
    now = deadline - 5 * 60_000;
    const late = await s.rotate(family.refresh);
    assert.equal(+late.accessUntil, deadline);
    assert.equal(+late.expiresAt, deadline);
    now = deadline + 1;
    await assert.rejects(s.rotate(late.refresh), signIn);
    await assert.rejects(s.scope(late.access), signIn);
    // Unknown / malformed tokens are the same generic denial
    // as used/expired ones (no enumeration oracle).
    await assert.rejects(s.rotate("A".repeat(43)), signIn);
    await assert.rejects(s.rotate("junk"), signIn);
    await assert.rejects(s.rotate(null), signIn);
  });

test("network: cap-5 eviction pinned, logout_all + revoke kill all",
  async (t) => {
    const db = await testDatabase(t);
    const a = uuid(), b = uuid();
    const d1 = uuid(), d2 = uuid(), d3 = uuid();
    await seed(db, [[a, [d1, d2]], [b, [d3]]]);
    const s = sessions(db);
    const issue = (account, deviceId) => s.issue(
      { issuer: "test", subject: account, deviceId });

    // Pinned policy: 5 live families per device, sixth issue
    // silently evicts the oldest (do not change).
    const families = [];
    for (let i = 0; i < 6; i++) families.push(await issue(a, d1));
    await assert.rejects(s.scope(families[0].access), signIn);
    await assert.rejects(s.rotate(families[0].refresh), signIn);
    for (const live of families.slice(1))
      assert.ok((await s.scope(live.access)).accountId);

    const otherDevice = await issue(a, d2);
    const otherAccount = await issue(b, d3);
    const result = await s.logoutAll(families[5].access);
    assert.equal(result.ended, 2); // device count, documented
    for (const dead of [...families.slice(1), otherDevice]) {
      await assert.rejects(s.scope(dead.access), signIn);
      await assert.rejects(s.rotate(dead.refresh), signIn);
      assert.equal(await s.admissionIdentity(dead.access), null);
    }
    // Other account untouched; fresh sign-in on a non-revoked
    // device still works (logout_all is not device revocation).
    assert.ok((await s.scope(otherAccount.access)).accountId);
    const fresh = await issue(a, d1);
    assert.ok((await s.scope(fresh.access)).accountId);

    // Revoked device: access window closes immediately on
    // every path (resolve, admission hint, refresh).
    const second = await issue(a, d2);
    await s.revokeDevice(fresh.access, d2);
    await assert.rejects(s.scope(second.access), signIn);
    assert.equal(await s.admissionIdentity(second.access), null);
    await assert.rejects(s.rotate(second.refresh), signIn);
    await assert.rejects(issue(a, d2), signIn);
    assert.ok((await s.scope(fresh.access)).accountId);
  });

test("BC79-1 http: shape-invalid refresh junk never reaches limiter/rotate",
  async () => {
    let rotateCalls = 0;
    const validShape = "V".repeat(43);
    const fake = { rotate: async (token) => {
      rotateCalls++;
      if (token !== validShape) throw new NetworkFailure("sign_in");
      return { access: "a", refresh: "r" };
    } };
    const app = createNetworkServer(fake);
    const { port } = await app.listen();
    const post = (refresh) => fetch(
      `http://127.0.0.1:${port}/v1/session/refresh`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ refresh }),
      }).then((r) => r.status);
    try {
      // Malformed junk: generic 401, indistinguishable from an
      // unknown token, and it must not consume the per-token/
      // global limiter or reach rotate (pre-fix it did both,
      // so a junk flood could 429 legitimate refreshes).
      for (let i = 0; i < 100; i++)
        assert.equal(await post("garbage-" + i), 401);
      assert.equal(await post("x".repeat(4096)), 401);
      assert.equal(rotateCalls, 0);
      // Well-formed but unknown still reaches rotate -> 401.
      assert.equal(await post("U".repeat(43)), 401);
      assert.equal(rotateCalls, 1);
      assert.equal(await post(validShape), 200);
    } finally { await app.close(); }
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

test("recovery: known=device sign-in (no revoke), foreign/unknown refused",
  async (t) => {
    const db = await testDatabase(t);
    const ceremony = await enrollment(db, { fixture: true });
    const A = phone(), B = phone();
    const begin = (p, sample) => ceremony.begin(p.spki, sample);
    const stA = await begin(A, "Rokib");
    const firstA = await ceremony.finish(
      stA.handle, stA.url, A.sign(stA.challenge));
    const stB = await begin(B, "Nila");
    const firstB = await ceremony.finish(
      stB.handle, stB.url, B.sign(stB.challenge));
    assert.ok(firstA.access && firstB.access);

    // Known-device recovery mints a fresh session and, by
    // documented policy, does not revoke the account's other
    // live sessions/devices (it is OIDC re-proof + device
    // proof, i.e. a sign-in; logout_all / device_revoke are
    // the revocation tools after a compromise).
    const st2 = await begin(A, "Rokib");
    const recovered = await ceremony.recover(
      st2.handle, st2.url, A.sign(st2.challenge));
    assert.equal(recovered.status, "session");
    const s = sessions(db);
    assert.ok((await s.scope(firstA.access)).accountId);
    assert.ok((await s.scope(recovered.access)).accountId);

    // Cross-account: Nila identity + Rokib's device key is a
    // foreign binding -> generic sign_in, no session, and
    // neither account's sessions are disturbed.
    const st3 = await begin(A, "Nila");
    await assert.rejects(
      ceremony.recover(st3.handle, st3.url, A.sign(st3.challenge)),
      signIn);
    // Unknown account: recovery never registers one.
    const C = phone();
    const st4 = await begin(C, "Maya");
    await assert.rejects(
      ceremony.recover(st4.handle, st4.url, C.sign(st4.challenge)),
      signIn);
    const { rows } = await db.transaction(
      (c) => c.query(
        "SELECT subject FROM orbit_accounts ORDER BY subject"));
    assert.deepEqual(rows.map((r) => r.subject), ["Nila", "Rokib"]);
    assert.ok((await s.scope(firstB.access)).accountId);
    // Ceremony handles are single-use: replaying a burned
    // handle (even with a valid signature) is refused.
    await assert.rejects(
      ceremony.recover(st2.handle, st2.url, A.sign(st2.challenge)),
      signIn);
  });

// ---- identity store (lab) ----

function identityUser(st, subject, cred = "cred-" + subject) {
  const user = st.account("iss", subject, subject);
  const reg = st.register(user.id,
    { id: cred, publicKey: Buffer.from([1, 2, 3]), counter: 0 },
    "phone");
  return { user, reg, cred };
}
const rejected = (e) => e && typeof e.status === "number";

test("BC79-2 identity: future-dated session/approval are not immortal",
  () => {
    let now = Date.now();
    const st = store(":memory:", () => now);
    try {
      const future = now + 10 * 365 * 24 * HOUR;
      now = future;
      const { reg } = identityUser(st, "future");
      const second = st.register(
        st.account("iss", "future", "future").id,
        { id: "cred-future-2", publicKey: Buffer.from([4]),
          counter: 0 }, "tablet");
      assert.match(second.code, /^[0-9]{6}$/);
      // Clock corrected: the far-future session must not act
      // or rotate, and rotation reaps the family for good.
      now = Date.now();
      assert.throws(() => st.state(reg.tokens.access), rejected);
      assert.throws(() => st.rotate(reg.tokens.refresh), rejected);
      now = future;
      assert.throws(() => st.state(reg.tokens.access), rejected);
      assert.throws(() => st.rotate(reg.tokens.refresh), rejected);
      // Pending-device approval deadline minted in the future
      // is likewise not a years-long approval window: with a
      // sane re-authenticated approver session, approving the
      // future-dated pending device must still refuse.
      now = Date.now();
      const approver = st.authenticate(
        st.account("iss", "future", "future").id,
        "cred-future", 0, 1);
      const pendingId = st.state(approver.access).devices
        .find((d) => d.status === "pending").id;
      assert.throws(() => st.mutate(approver.access,
        { op: "approve", id: pendingId, code: second.code }),
        rejected);
    } finally { st.close(); }
  });

test("BC79-3 identity: logout_all kills every device/refresh, not others",
  () => {
    const now = Date.now();
    const st = store(":memory:", () => now);
    try {
      const { user, reg } = identityUser(st, "main");
      const pending = st.register(user.id,
        { id: "cred-main-2", publicKey: Buffer.from([4]),
          counter: 0 }, "tablet");
      const devices = st.state(reg.tokens.access).devices;
      const pendingId = devices.find(
        (d) => d.status === "pending").id;
      st.mutate(reg.tokens.access,
        { op: "approve", id: pendingId, code: pending.code });
      const second = st.rotate(pending.tokens.refresh);
      const other = identityUser(st, "other");
      assert.ok(st.state(second.access).uid === user.id);

      assert.deepEqual(
        st.mutate(reg.tokens.access, { op: "logout_all" }), {});
      for (const dead of [reg.tokens, second]) {
        assert.throws(() => st.state(dead.access), rejected);
        assert.throws(() => st.rotate(dead.refresh), rejected);
      }
      // Other account untouched; devices are not revoked, so
      // a fresh authentication still works after logout_all.
      assert.ok(st.state(other.reg.tokens.access).uid);
      const again = st.authenticate(user.id, "cred-main", 0, 1);
      assert.ok(st.state(again.access).uid === user.id);
    } finally { st.close(); }
  });

test("BC79-4 identity: session cap 5/device and refresh-row cap",
  () => {
    const now = Date.now();
    const st = store(":memory:", () => now);
    try {
      const { user, reg, cred } = identityUser(st, "capped");
      const pairs = [reg.tokens];
      for (let counter = 1; counter <= 6; counter++)
        pairs.push(st.authenticate(user.id, cred, counter - 1,
          counter));
      // Same pinned policy as network: newest 5 live, older
      // families evicted (access and refresh both dead).
      for (const dead of pairs.slice(0, 2)) {
        assert.throws(() => st.state(dead.access), rejected);
        assert.throws(() => st.rotate(dead.refresh), rejected);
      }
      for (const live of pairs.slice(2))
        assert.ok(st.state(live.access).uid === user.id);

      // Refresh rows per family are bounded (network: 1000);
      // hitting the cap ends the family instead of growing
      // storage without bound inside the 24 h family life.
      let pair = pairs.at(-1), rotations = 0, failed = false;
      for (; rotations <= 1005; rotations++) {
        try { pair = st.rotate(pair.refresh); }
        catch { failed = true; break; }
      }
      assert.ok(failed && rotations <= 1001,
        `family must end at the row cap, rotated ${rotations}`);
      assert.throws(() => st.state(pair.access), rejected);
      assert.throws(() => st.rotate(pair.refresh), rejected);
    } finally { st.close(); }
  });

test("identity approval code: single-use, expiry, cross-account",
  () => {
    let now = Date.now();
    const st = store(":memory:", () => now);
    try {
      const { user, reg } = identityUser(st, "owner");
      const pending = st.register(user.id,
        { id: "cred-owner-2", publicKey: Buffer.from([4]),
          counter: 0 }, "tablet");
      const pendingId = st.state(reg.tokens.access).devices
        .find((d) => d.status === "pending").id;
      const wrong = pending.code === "000000"
        ? "000001" : "000000";
      assert.throws(() => st.mutate(reg.tokens.access,
        { op: "approve", id: pendingId, code: wrong }), rejected);
      // Cross-account approver cannot approve (or learn) it.
      const stranger = identityUser(st, "stranger");
      assert.throws(() => st.mutate(stranger.reg.tokens.access,
        { op: "approve", id: pendingId, code: pending.code }),
        rejected);
      st.mutate(reg.tokens.access,
        { op: "approve", id: pendingId, code: pending.code });
      // Single-use: replaying the code after approval fails.
      assert.throws(() => st.mutate(reg.tokens.access,
        { op: "approve", id: pendingId, code: pending.code }),
        rejected);
      // Expiry: a pending device past its 5-minute deadline
      // can no longer be approved with its code.
      const late = st.register(user.id,
        { id: "cred-owner-3", publicKey: Buffer.from([5]),
          counter: 0 }, "laptop");
      const lateId = st.state(reg.tokens.access).devices
        .find((d) => d.status === "pending").id;
      now += 6 * 60_000;
      // Approver access (10 min) is still live at +6 min.
      assert.throws(() => st.mutate(reg.tokens.access,
        { op: "approve", id: lateId, code: late.code }), rejected);
    } finally { st.close(); }
  });
