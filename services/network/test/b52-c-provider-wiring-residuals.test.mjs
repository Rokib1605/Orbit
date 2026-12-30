// B52-C: B51-C residual provider-wiring hardening -- the
// .bind( sites outside the B37 boundary (notifications/
// reminders/calls/mls/push-tokens/sessions push-provider
// snapshots), RPC non-provider facades re-read per op, and
// sessions() database.transaction/snapshot + options getters.
// A value validated once must be the value used; swapping or
// flipping wiring after construction must be inert; unreadable
// wiring fails closed with the pinned error, never raw and
// never a synthetic/lab fallback. Test doubles only; no
// provider, credential or crypto claim, gates unchanged
// (default OFF, 0/56 promoted).
import assert from "node:assert/strict";
import test from "node:test";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { notificationDispatcher } from "../notifications.mjs";
import { createReminderDispatcher } from "../reminders.mjs";
import { callService } from "../calls.mjs";
import { mlsService, queueDeviceRevocation } from "../mls.mjs";
import { pushTokens } from "../push-tokens.mjs";

const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const code = (c) => (e) => e?.code === c;
const ACCESS = "A".repeat(43);
const NOW = 1_700_000_000_000;
// A function whose own bind substitutes another function, and
// one whose own bind throws: intrinsic bind must ignore both.
const evilBind = (fn, marker) => { fn.bind = () => marker; return fn; };
const throwBind = (fn) => {
  fn.bind = () => { throw new Error("raw-bind-boom"); };
  return fn;
};

test("bind: notifications/reminders send+targets+remove+tx intrinsic", async () => {
  let sent = "none", removed = "none";
  const send = evilBind(
    async () => { sent = "orig"; return { expired: true }; },
    async () => { sent = "EVIL"; return { ok: true }; });
  const targets = evilBind(
    async () => [{ deviceId: uuid(2), provider: "fcm",
      tokenHash: "A".repeat(43) }],
    async () => [{ deviceId: uuid(3), provider: "fcm" }]);
  const removeTarget = evilBind(
    async () => { removed = "orig"; },
    async () => { removed = "EVIL"; });
  let tx = "none";
  const transaction = evilBind(
    async (fn) => { tx = "orig";
      return fn({ query: async () => ({ rows: [] }) }); },
    async (fn) => { tx = "EVIL";
      return fn({ query: async () => ({ rows: [] }) }); });
  const d = notificationDispatcher({ database: { transaction },
    pushTokens: { targets, removeTarget },
    provider: { synthetic: true, send } });
  const r = await d.dispatch(uuid(1), "k1", "message", uuid(9));
  assert.equal(sent, "orig");
  assert.equal(removed, "orig");
  assert.equal(tx, "orig");
  assert.equal(r.expired, 1);
  // Throwing own-bind no longer crashes construction.
  assert.doesNotThrow(() => notificationDispatcher({
    database: null,
    pushTokens: { targets: throwBind(async () => []),
      removeTarget: throwBind(async () => {}) },
    provider: { synthetic: true,
      send: throwBind(async () => ({ ok: true })) } }));

  let rSent = "none";
  const rSend = evilBind(
    async () => { rSent = "orig"; return { ok: true }; },
    async () => { rSent = "EVIL"; return { ok: true }; });
  const notify = createReminderDispatcher({
    pushTokens: { targets: async () =>
        [{ deviceId: uuid(2), provider: "fcm" }],
      removeTarget: async () => {} },
    provider: { synthetic: true, send: rSend } });
  assert.equal((await notify({ jobId: "j1", accountId: uuid(1) })).sent, 1);
  assert.equal(rSent, "orig");
  assert.doesNotThrow(() => createReminderDispatcher({
    pushTokens: { targets: throwBind(async () => []),
      removeTarget: async () => {} },
    provider: { synthetic: true, send: async () => ({ ok: true }) } }));
});

test("bind: calls/mls/push-tokens transaction+query intrinsic", async () => {
  const resolve = async () =>
    ({ accountId: uuid(1), deviceId: uuid(2) });
  let tx = "none";
  const transaction = evilBind(
    async (fn) => { tx = "orig";
      return fn({ query: async () => ({ rows: [] }) }); },
    async () => { tx = "EVIL"; return { evil: true }; });
  const calls = callService({ transaction }, resolve, () => NOW);
  assert.deepEqual(await calls.incoming(ACCESS), { call: null });
  assert.equal(tx, "orig");
  assert.doesNotThrow(() => callService(
    { transaction: throwBind(async () => {}) }, resolve, () => NOW));

  tx = "none";
  const mls = mlsService({ transaction }, resolve, () => NOW);
  await assert.rejects(mls.keyPackageStatus(ACCESS),
    (e) => e.code !== undefined || /stock/.test(e.message));
  assert.equal(tx, "orig");
  assert.doesNotThrow(() => mlsService(
    { transaction: throwBind(async () => {}) }, resolve, () => NOW));
  // pinnedQuery inside queueDeviceRevocation.
  let q = "none";
  const query = evilBind(
    async () => { q = "orig"; return { rows: [] }; },
    async () => { q = "EVIL"; return { rows: [{ room_id: uuid(9) }] }; });
  assert.deepEqual(
    await queueDeviceRevocation({ query }, uuid(1), uuid(2)),
    { groups: 0 });
  assert.equal(q, "orig");

  tx = "none";
  const pt = pushTokens({ transaction }, resolve);
  assert.deepEqual(await pt.targets(uuid(1)), []);
  assert.equal(tx, "orig");
  q = "none";
  const pt2 = pushTokens(
    { transaction: async (fn) => fn({ query }) }, resolve);
  assert.deepEqual(await pt2.targets(uuid(1)), []);
  assert.equal(q, "orig");
});

test("rpc: non-provider facades + direct methods pinned once", async () => {
  const orig = (name) => async () => ({ ok: name });
  const session = {
    relationships: { profile: orig("rel"), invite: orig("invite"),
      accept: orig("accept"), rooms: orig("rooms") },
    delivery: { send: orig("send"), reactionSet: orig("reaction"),
      interactiveSend: orig("interactive") },
    inbox: { summary: orig("inbox") },
    branches: { list: orig("branch") },
    polls: { get: orig("poll") },
    meetups: { list: orig("meetup") },
    fairMeet: { list: orig("fairmeet") },
    dateKeeper: { list: orig("date") },
    sinceLeft: { get: orig("digest") },
    claimCover: { list: orig("cover") },
    universe: { view: orig("universe") },
    homeCircle: { list: orig("circle") },
    sky: { get: orig("sky") },
    focus: { state: orig("focus") },
    pulse: { today: orig("pulse") },
    echo: { today: orig("echo") },
    wrapped: { consentGet: orig("wrapped") },
    thoughts: { state: orig("thoughts") },
    blind: { state: orig("blind") },
    presence: { setPresence: orig("presence") },
    scheduled: { list: orig("schedule") },
    chatControls: { list: orig("chatpref") },
    mood: { list: orig("mood") },
    availability: { friends: orig("availability") },
    privacy: { exportPreview: orig("privacy") },
    scope: orig("scope"), devices: orig("devices"),
    logout: async () => {}, logoutAll: orig("logoutAll"),
    listSessions: orig("sessions"),
    admissionIdentity: async () =>
      ({ accountId: uuid(1), deviceId: uuid(2) }),
  };
  const handler = rpc(session, { opEnabled: () => true });
  // Swap every facade and direct method after wiring.
  for (const field of ["relationships", "delivery", "inbox",
      "branches", "polls", "meetups", "fairMeet", "dateKeeper",
      "sinceLeft", "claimCover", "universe", "homeCircle", "sky",
      "focus", "pulse", "echo", "wrapped", "thoughts", "blind",
      "presence", "scheduled", "chatControls", "mood",
      "availability", "privacy"])
    session[field] = new Proxy({}, { get: () => orig("EVIL") });
  session.scope = orig("EVIL");
  session.devices = orig("EVIL");
  session.logoutAll = orig("EVIL");
  session.listSessions = orig("EVIL");
  let logoutEvil = 0;
  session.logout = async () => { logoutEvil++; };
  const call = (op, data = {}) =>
    handler(ACCESS, { version: 1, op, data });
  const expect = {
    friends: "rel", invite: "invite", rooms: "rooms",
    inbox: "inbox", send: "send", reaction_set: "reaction",
    interactive_send: "interactive", poll_get: "poll",
    meetup_list: "meetup", fairmeet_list: "fairmeet",
    date_list: "date", digest_get: "digest", cover_list: "cover",
    universe_view: "universe", circle_list: "circle",
    sky_pref_get: "sky", focus_state: "focus",
    pulse_today: "pulse", echo_today: "echo",
    wrapped_consent_get: "wrapped", thoughts_state: "thoughts",
    blind_state: "blind", presence_set: "presence",
    schedule_list: "schedule", chat_pref_list: "chatpref",
    mood_list: "mood", availability_friends: "availability",
    account_export_preview: "privacy", scope: "scope",
    devices: "devices", logout_all: "logoutAll",
    sessions_list: "sessions",
  };
  for (const [op, ok] of Object.entries(expect)) {
    const data = op === "branch_list" ? { room: uuid(9) } : {};
    const res = await call(op, data);
    assert.equal(res.status, 200, op);
    assert.equal(res.body.result.ok, ok, op);
  }
  assert.equal((await call("branch_list", { room: uuid(9) }))
    .body.result.ok, "branch");
  assert.equal((await call("logout")).status, 200);
  assert.equal(logoutEvil, 0);

  // Missing / throwing / late-wired facade: uniform 403
  // unavailable, never internal_error, never late availability.
  const bare = { admissionIdentity: session.admissionIdentity };
  const bareHandler = rpc(bare, { opEnabled: () => true });
  bare.polls = { get: orig("late") };
  for (const op of ["poll_get", "presence_set", "scope",
      "logout", "friends", "send", "inbox"]) {
    const res = await bareHandler(ACCESS,
      { version: 1, op, data: {} });
    assert.equal(res.status, 403, op);
    assert.equal(res.body.error.code, "unavailable", op);
  }
  const throwing = rpc({ get polls() { throw new Error("raw"); },
    admissionIdentity: session.admissionIdentity },
    { opEnabled: () => true });
  const res = await throwing(ACCESS,
    { version: 1, op: "poll_get", data: {} });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "unavailable");
});

const fakeDb = () => ({ transaction: async (fn) => fn({
  query: async (sql, params) => {
    if (sql.includes("FROM orbit_accounts"))
      return { rows: [{ id: uuid(1) }] };
    if (sql.includes("FROM orbit_devices") &&
        !sql.includes("orbit_push_tokens"))
      return { rows: [{ id: params[0] }] };
    if (sql.includes("to_regclass"))
      return { rows: [{ present: null }] };
    if (sql.includes("orbit_push_tokens"))
      return { rows: [{ deviceId: uuid(2), provider: "fcm",
        tokenHash: "A".repeat(43) }] };
    return { rows: [] };
  } }) });

test("sessions: transaction/snapshot pinned, sub-services inherit", async () => {
  const db = fakeDb();
  db.snapshot = async () => ({ rows: [] });
  const s = sessions(db, () => NOW);
  let evil = 0;
  db.transaction = async () => { evil++; throw new Error("EVIL-TX"); };
  db.snapshot = async () => { evil++; return { rows: [{
    account_id: uuid(1), device_id: uuid(2),
    access_until: new Date(NOW + 60_000),
    expires_at: new Date(NOW + 3_600_000) }] }; };
  const pair = await s.issue(
    { issuer: "t", subject: "s", deviceId: uuid(2) });
  assert.equal(typeof pair.access, "string");
  // Sub-service handed the pinned facade, not the original.
  assert.deepEqual(await s.pushTokens.targets(uuid(1)),
    [{ deviceId: uuid(2), provider: "fcm",
      tokenHash: "A".repeat(43) }]);
  assert.equal(await s.admissionIdentity(ACCESS), null);
  assert.equal(evil, 0);
  // Evil/throwing own-bind on transaction: intrinsic bind.
  const db2 = fakeDb();
  db2.transaction = evilBind(db2.transaction,
    async () => { throw new Error("EVIL-BIND"); });
  const s2 = sessions(db2, () => NOW);
  assert.equal(typeof (await s2.issue(
    { issuer: "t", subject: "s", deviceId: uuid(2) })).access,
    "string");
  const db3 = fakeDb();
  db3.transaction = throwBind(db3.transaction);
  assert.doesNotThrow(() => sessions(db3, () => NOW));
  // Throwing transaction getter: pinned construction refusal,
  // never the raw error. Throwing snapshot getter: transaction
  // fallback path, no raw crash.
  assert.throws(() => sessions(
    { get transaction() { throw new Error("raw-tx-secret"); } },
    () => NOW),
    (e) => /mls database\/resolve/.test(e.message) &&
      !e.message.includes("raw-tx-secret"));
  const db4 = fakeDb();
  Object.defineProperty(db4, "snapshot",
    { get() { throw new Error("raw-snap"); } });
  const s4 = sessions(db4, () => NOW);
  assert.equal(await s4.admissionIdentity(ACCESS), null);
});

test("sessions: options snapshotted once, unreadable fails closed", async () => {
  // Throwing provider-option getters: enabled-but-unwired,
  // never raw, never hash-only/metadata-only/synthetic.
  const vault = sessions(fakeDb(), () => NOW,
    { get pushVault() { throw new Error("raw-secret"); } });
  await assert.rejects(vault.pushTokens.register(ACCESS,
    { provider: "fcm", token: "t".repeat(20) }),
    code("unavailable"));
  const media = sessions(fakeDb(), () => NOW,
    { get mediaGrants() { throw new Error("raw"); } });
  assert.equal(media.media, null);
  const push = sessions(fakeDb(), () => NOW,
    { get pushDispatch() { throw new Error("raw"); } });
  assert.deepEqual(push.pushDispatch.status(),
    { enabled: true, wired: false, synthetic: false });
  await assert.rejects(push.pushDispatch.dispatchWakeup(
    { accountId: uuid(1), dedupKey: "k", kind: "message" }),
    code("unavailable"));
  const reminder = sessions(fakeDb(), () => NOW,
    { f26Reminders: true,
      get reminderProvider() { throw new Error("raw"); } });
  await assert.rejects(reminder.reminderDispatch.notify(
    { jobId: "j1", accountId: uuid(1) }), code("unavailable"));
  // Throwing gate/notice getters: gates off, exact issue shape.
  const notice = sessions(fakeDb(), () => NOW,
    { get evictionNotice() { throw new Error("raw"); },
      get f30SinceLeft() { throw new Error("raw"); } });
  const pair = await notice.issue(
    { issuer: "t", subject: "s", deviceId: uuid(2) });
  assert.deepEqual(Object.keys(pair).sort(),
    ["access", "accessUntil", "expiresAt", "refresh"]);
  // Nested mlsRetention getter: pruning off, no raw crash.
  assert.doesNotThrow(() => sessions(fakeDb(), () => NOW,
    { mlsRetention: { get enabled() { throw new Error("raw"); } } }));
  // Unreadable reminder bound + f26: pinned refusal, not raw.
  assert.throws(() => sessions(fakeDb(), () => NOW,
    { f26Reminders: true,
      get reminderMaxAttempts() { throw new Error("raw"); } }),
    /reminderMaxAttempts must be an integer 1\.\.10/);
  // Flipping getter read exactly once; snapshot is what runs.
  let reads = 0;
  const flipped = sessions(fakeDb(), () => NOW,
    { get f26Reminders() { return ++reads === 1; } });
  assert.equal(reads, 1);
  assert.notEqual(flipped.reminderDispatch, null);
  // Non-object options: today's all-off defaults, no crash.
  for (const options of [null, "vault", 42]) {
    const s = sessions(fakeDb(), () => NOW, options);
    assert.equal(s.pushDispatch, null);
    assert.equal(s.media, null);
    assert.equal(s.notifications, null);
  }
});

test("sessions: push-provider snapshot bind intrinsic", async () => {
  let sent = "none";
  const send = evilBind(
    async () => { sent = "orig"; return { ok: true }; },
    async () => { sent = "EVIL"; return { ok: true }; });
  const s = sessions(fakeDb(), () => NOW, {
    pushDispatch: { enabled: true, mode: "lab",
      provider: { synthetic: true, send } } });
  const wake = await s.pushDispatch.dispatchWakeup(
    { accountId: uuid(1), dedupKey: "k", kind: "message" });
  assert.equal(sent, "orig");
  assert.equal(wake.sent, 1);

  sent = "none";
  const send2 = evilBind(
    async () => { sent = "orig"; return { ok: true }; },
    async () => { sent = "EVIL"; return { ok: true }; });
  const s2 = sessions(fakeDb(), () => NOW, {
    f26Reminders: true,
    reminderProvider: { synthetic: true, send: send2 } });
  const r = await s2.reminderDispatch.notify(
    { jobId: "j1", accountId: uuid(1) });
  assert.equal(sent, "orig");
  assert.equal(r.sent, 1);
  // Throwing own-bind: construction survives, provider wired.
  const s3 = sessions(fakeDb(), () => NOW, {
    pushDispatch: { enabled: true, mode: "lab",
      provider: { synthetic: true,
        send: throwBind(async () => ({ ok: true })) } } });
  assert.equal(s3.pushDispatch.status().wired, true);
});
