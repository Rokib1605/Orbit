// B44-A adversarial on exact merged B43 union287 (schema 39):
// recent slices datekeeper (B43-B), TURN wiring (B43-C),
// fairmeet/media folds (B43-A), sessions + rpc dispatch.
// Embedded PGlite only; no real-PG/device/two-phone/provider
// claim, flags/gates OFF by default, 0/56 production-promoted.
import { randomUUID as uuid, createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "./database-fixture.mjs";
import { sessions } from "../sessions.mjs";
import { rpc } from "../rpc.mjs";
import { featureFlags } from "../flags.mjs";
import { schemaVersion } from "../database.mjs";
import { mediaGrants } from "../media-grants.mjs";
import { verifyTurnCredential } from "../turn.mjs";

const code = (c) => (e) => e.code === c;
// Getter that returns `first` for the first `n` reads, then
// `rest`: validation sees one value, a re-read sees another.
const flipAfter = (obj, key, n, first, rest) => {
  let reads = 0;
  Object.defineProperty(obj, key, { enumerable: true,
    get: () => (++reads <= n ? first : rest) });
  return obj;
};
const NOW = Date.UTC(2026, 11, 28, 4, 0); // 2026-12-28 10:00 Dhaka
const SECRET = "b44a-test-turn-secret-at-least-32-chars!!";
const EVIL_SECRET = "b44a-evil-turn-secret-at-least-32-chars!!";
const URLS = ["turn:turn.example.com:3478?transport=udp"];
const turnOn = { turnConfig: { enabled: true, mode: "lab",
  urls: [...URLS], secret: SECRET } };

async function fixture(t, options, clock = () => NOW) {
  const db = await testDatabase(t);
  const [a, b, c, d, e] = [uuid(), uuid(), uuid(), uuid(), uuid()];
  const dev = new Map([a, b, c, d, e].map((id) => [id, uuid()]));
  const room = uuid(), room2 = uuid();
  const pair = (x, y) => x < y ? [x, y] : [y, x];
  await db.transaction(async (q) => {
    for (const id of [a, b, c, d, e]) {
      await q.query("INSERT INTO orbit_accounts VALUES($1,'test',$2)",
        [id, id]);
      await q.query(
        "INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",
        [dev.get(id), id]);
    }
    for (const [x, y] of [[a, b], [c, d]])
      await q.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)",
        pair(x, y));
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room, a]);
    for (const id of [a, b, c])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room, id]);
    await q.query(
      "INSERT INTO orbit_rooms(id,kind,owner) VALUES($1,'group',$2)",
      [room2, a]);
    for (const id of [a, d])
      await q.query(
        "INSERT INTO orbit_members(room_id,account_id) VALUES($1,$2)",
        [room2, id]);
  });
  const make = (opts = options, clk = clock) => sessions(db, clk, opts);
  const s = make();
  const issue = async (svc, id) => (await svc.issue(
    { issuer: "test", subject: id, deviceId: dev.get(id) })).access;
  const [A, B, C, D, E] = await Promise.all(
    [a, b, c, d, e].map((id) => issue(s, id)));
  const rows = async (table) => (await db.transaction((q) => q.query(
    `SELECT count(*)::int AS n FROM ${table}`))).rows[0].n;
  return { db, s, make, a, b, c, d, e, dev, room, room2,
    A, B, C, D, E, issue, rows };
}

test("BA44-1 datekeeper snapshot-once: getter/Proxy retarget, NFC expansion, timezone poison", async (t) => {
  assert.equal(schemaVersion, 86); // +086 layers/vault (B63-B) // +071..075 (B58-B) // +069/070 (B57-B) // +067/068 (B56-B) // +063..066 (B55-B) // +059..062 (B54-B) // +055 touch +056 watch +057 ghost +058 wishes (B53-B) // +053 invisible +054 teleport (B52-B) // +051 blind +052 interactive (B51-B) // +050 thoughts (B50-B) // +048 echo +049 wrapped (B49-B) // +046 pulse +047 jump index (B48-B) // +044 sky +045 focus (B47-B) // +042 universe +043 home-circle (B46-B) // +041 claim-cover (B45-B)
  const f = await fixture(t);
  const dk = f.s.dateKeeper;
  // Label getter: valid at validation, control chars at snapshot.
  const labelFlip = flipAfter({ kind: "custom", month: 6, day: 15,
    visibility: "private", remindDaysBefore: 1, clientId: uuid() },
    "label", 1, "Exam day", "bad\u0001label");
  assert.equal((await dk.set(f.A, labelFlip)).date.label, "Exam day");
  // Kind getter: custom at validation (label required), then
  // birthday at snapshot would silently drop the label/kind.
  const kindFlip = flipAfter({ label: "Anniv", month: 3, day: 10,
    visibility: "private", remindDaysBefore: 1, clientId: uuid() },
    "kind", 2, "custom", "birthday");
  const kindMade = await dk.set(f.A, kindFlip);
  assert.deepEqual([kindMade.date.kind, kindMade.date.label],
    ["custom", "Anniv"]);
  // remindDaysBefore getter flips out of the enum after
  // validation: stored value is the validated one, never a raw
  // DB CHECK error.
  const leadFlip = flipAfter({ kind: "birthday", month: 1, day: 2,
    visibility: "friends", clientId: uuid() },
    "remindDaysBefore", 2, 3, 2);
  assert.equal((await dk.set(f.A, leadFlip)).date.remindDaysBefore, 3);
  // Rooms element getter flips to a duplicate after validation:
  // never a raw PK violation, the validated room set is stored.
  const rooms = [f.room, f.room2];
  flipAfter(rooms, "0", 2, f.room, f.room2);
  const roomsMade = await dk.set(f.A, { kind: "anniversary",
    month: 4, day: 4, visibility: "rooms", rooms,
    remindDaysBefore: 0, clientId: uuid() });
  assert.deepEqual(roomsMade.date.rooms,
    [f.room, f.room2].sort());
  // Timezone getter flips to an invalid zone after validation:
  // storing it would poison every later list/schedule with a
  // raw Intl RangeError.
  const tzFlip = flipAfter({}, "timezone", 1,
    "America/New_York", "Mars/Olympus");
  assert.equal((await dk.timezoneSet(f.B, tzFlip)).timezone,
    "America/New_York");
  assert.equal((await dk.list(f.B)).myTimezone, "America/New_York");
  // remindSet `on` getter flips true -> false after validation.
  const target = (await dk.list(f.B)).dates
    .find((x) => x.owner === f.a);
  const onFlip = flipAfter({ id: target.id }, "on", 1, true, false);
  assert.equal((await dk.remindSet(f.B, onFlip)).remindOn, true);
  // delete id getter flips to another own date after validation:
  // only the validated id is deleted.
  const first = await dk.set(f.A, { kind: "custom", label: "One",
    month: 5, day: 1, visibility: "private",
    remindDaysBefore: 0, clientId: uuid() });
  const second = await dk.set(f.A, { kind: "custom", label: "Two",
    month: 5, day: 2, visibility: "private",
    remindDaysBefore: 0, clientId: uuid() });
  const delFlip = flipAfter({}, "id", 1,
    first.date.id, second.date.id);
  assert.equal((await dk.delete(f.A, delFlip)).id, first.date.id);
  const remaining = (await dk.list(f.A)).dates.map((x) => x.id);
  assert.ok(!remaining.includes(first.date.id));
  assert.ok(remaining.includes(second.date.id));
  // Throwing Proxy: pinned invalid_request on every op, no writes.
  const before = await f.rows("orbit_dates");
  const boom = new Proxy({}, { ownKeys() { throw new Error("boom"); },
    get() { throw new Error("boom"); } });
  await assert.rejects(dk.set(f.A, boom), code("invalid_request"));
  await assert.rejects(dk.delete(f.A, boom), code("invalid_request"));
  await assert.rejects(dk.remindSet(f.A, boom),
    code("invalid_request"));
  await assert.rejects(dk.timezoneSet(f.A, boom),
    code("invalid_request"));
  assert.equal(await f.rows("orbit_dates"), before);
  // NFC expansion: U+0344 x41 normalizes to 82 chars > the 80
  // cap (fairmeet parity): invalid_request, not a raw DB CHECK.
  await assert.rejects(dk.set(f.A, { kind: "custom",
    label: "\u0344".repeat(41), month: 7, day: 7,
    visibility: "private", remindDaysBefore: 0, clientId: uuid() }),
    code("invalid_request"));
  assert.equal(await f.rows("orbit_dates"), before);
  const atCap = await dk.set(f.A, { kind: "custom",
    label: "\u0344".repeat(40), month: 7, day: 7,
    visibility: "private", remindDaysBefore: 0, clientId: uuid() });
  assert.equal([...atCap.date.label].length, 80);
});

test("BA44-2 datekeeper list: 600 cap keeps soonest, not January-first", async (t) => {
  const f = await fixture(t);
  // Direct inserts past the 100/owner create cap (visible-to-me
  // set across friends can exceed 600 in production shape):
  // 600 dates on Jan 1 plus one tomorrow (Dec 29). Ordering by
  // month/day before LIMIT dropped tomorrow entirely.
  await f.db.transaction(async (q) => {
    for (let i = 0; i < 600; i++)
      await q.query(
        `INSERT INTO orbit_dates(id,owner,client_id,kind,label,
           month,day,visibility,remind_days_before)
         VALUES($1,$2,$3,'custom',$4,1,1,'private',0)`,
        [uuid(), f.a, uuid(), "jan" + i]);
    await q.query(
      `INSERT INTO orbit_dates(id,owner,client_id,kind,label,
         month,day,visibility,remind_days_before)
       VALUES($1,$2,$3,'custom','tomorrow',12,29,'private',0)`,
      [uuid(), f.a, uuid()]);
  });
  const list = await f.s.dateKeeper.list(f.A);
  assert.equal(list.dates.length, 600);
  assert.equal(list.dates[0].label, "tomorrow");
  assert.deepEqual(list.dates[0].nextOccurrence,
    { year: 2026, month: 12, day: 29 });
});

test("BA44-3 rpc snapshot-once: op getter cannot bypass flag-off, throwing request is 400", async (t) => {
  const f = await fixture(t);
  const off = rpc(f.s, featureFlags("", "lab", false));
  // op reads date_set for method dispatch, then friends (an
  // always-on account op) for the flag/allowlist/rate checks:
  // the disabled date_set handler must never run.
  const req = flipAfter({ version: 1, data: {
    kind: "birthday", month: 1, day: 2, visibility: "private",
    remindDaysBefore: 0, clientId: uuid() } },
    "op", 1, "date_set", "friends");
  const res = await off(f.A, req);
  assert.deepEqual([res.status, res.body.error.code],
    [403, "unavailable"]);
  assert.equal(await f.rows("orbit_dates"), 0);
  // Throwing Proxy request: pinned 400, never a raw throw out of
  // the handler (the catch path re-read request.op for metrics).
  const boom = new Proxy({}, { ownKeys() { throw new Error("boom"); },
    get() { throw new Error("boom"); } });
  const res2 = await off(f.A, boom);
  assert.deepEqual([res2.status, res2.body.error.code],
    [400, "invalid_request"]);
  // Pins: recent-slice flags default off in every mode.
  for (const mode of ["lab", "staging", "production", "unknown"])
    for (const ack of [false, true]) {
      const flags = featureFlags("", mode, ack);
      for (const flag of ["f44_date_keeper", "p3_fair_meet",
          "b37_webrtc_hardening", "b37_media_grants"])
        assert.equal(flags.enabled(flag), false, `${mode} ${flag}`);
      for (const op of ["date_set", "call_ice_servers",
          "fairmeet_create"])
        assert.equal(flags.opEnabled(op), false, `${mode} ${op}`);
    }
});

test("BA44-4 calls snapshot-once: signal payload, act id, invite callee retarget", async (t) => {
  const f = await fixture(t,
    { ...turnOn, webrtcSignalHardening: true }, Date.now);
  const FP = Array.from({ length: 32 }, () => "AB").join(":");
  const sdp = ["v=0", "o=- 4611733050430602911 2 IN IP4 127.0.0.1",
    "s=-", "t=0 0", "a=group:BUNDLE 0",
    "m=audio 9 UDP/TLS/RTP/SAVPF 111", "c=IN IP4 0.0.0.0",
    "a=mid:0", "a=ice-ufrag:abcd1234",
    "a=ice-pwd:abcdefghijklmnopqrstuvwx",
    `a=fingerprint:sha-256 ${FP}`, "a=setup:actpass", "a=rtcp-mux",
    ""].join("\r\n");
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const offer = enc({ type: "offer", sdp });
  const privateIce = enc({ candidate:
    "candidate:2 1 udp 2130706431 192.168.1.5 51234 typ host " +
    "generation 0" });
  const callAB = await f.s.calls.invite(f.A, { callee: f.b });
  await f.s.calls.accept(f.B, { id: callAB.id });
  const callCD = await f.s.calls.invite(f.C, { callee: f.d });
  await f.s.calls.accept(f.D, { id: callCD.id });
  // Payload getter: valid offer through hardening validation,
  // then a private-host ICE payload at enqueue. The peer must
  // only ever receive the validated payload.
  const sigFlip = flipAfter({ id: callAB.id, kind: "offer" },
    "payload", 5, offer, privateIce);
  await f.s.calls.signal(f.A, sigFlip);
  const polled = await f.s.calls.signalPoll(f.B,
    { id: callAB.id, after: 0 });
  assert.deepEqual(polled.signals.map((x) => x.payload), [offer]);
  // act() id getter: party/device checks run on callAB, then
  // the id flips to callCD for the work itself. A non-party
  // must not hang up (or mint/signal on) another pair's call.
  const hangFlip = flipAfter({}, "id", 2, callAB.id, callCD.id);
  assert.equal((await f.s.calls.hangup(f.A, hangFlip)).id, callAB.id);
  assert.equal((await f.s.calls.state(f.C, { id: callCD.id })).state,
    "accepted");
  await f.s.calls.hangup(f.C, { id: callCD.id });
  // Invite callee getter: friend through the permitted/busy
  // checks, then a stranger at creation.
  const inviteFlip = flipAfter({}, "callee", 4, f.b, f.e);
  const invited = await f.s.calls.invite(f.A, inviteFlip);
  assert.equal(invited.callee, f.b);
});

test("BA44-5 turn config + media store snapshot: getter retarget / throwing wiring fails closed", async (t) => {
  // TURN config getters flip urls/secret after the shape reads:
  // minting binds the first-read config, never the flipped one.
  const cfg = { enabled: true, mode: "lab" };
  flipAfter(cfg, "urls", 1, [...URLS],
    ["turn:evil.example.com:3478?transport=udp"]);
  flipAfter(cfg, "secret", 1, SECRET, EVIL_SECRET);
  const f = await fixture(t, { turnConfig: cfg }, Date.now);
  const call = await f.s.calls.invite(f.A, { callee: f.b });
  await f.s.calls.accept(f.B, { id: call.id });
  const out = await f.s.calls.iceServers(f.A, { id: call.id });
  assert.deepEqual(out.iceServers[0].urls, URLS);
  assert.equal(verifyTurnCredential({ secret: SECRET,
    username: out.iceServers[0].username,
    credential: out.iceServers[0].credential }), true);
  // Throwing turnConfig getter must not crash sessions()
  // construction (media wiring parity, B43-A): minting fails
  // closed unavailable, signalling untouched.
  const throwing = {};
  Object.defineProperty(throwing, "enabled",
    { get() { throw new Error("boom"); } });
  const broken = f.make({ turnConfig: throwing }, Date.now);
  const [BA, BB] = await Promise.all(
    [f.a, f.b].map((id) => f.issue(broken, id)));
  const call2 = await broken.calls.invite(BA, { callee: f.b });
  await broken.calls.accept(BB, { id: call2.id });
  await assert.rejects(broken.calls.iceServers(BA, { id: call2.id }),
    code("unavailable"));
  assert.equal((await broken.calls.state(BA, { id: call2.id })).state,
    "accepted");
  // Media: swapping store methods after construction must not
  // retarget upload/download (sessions() already snapshots;
  // the direct facade must too).
  const bytes = Buffer.from("client-ciphertext-b44a");
  const sha = createHash("sha256").update(bytes).digest("base64url");
  const manifest = { roomId: f.room, ownerAccountId: f.a,
    blobRef: "blob_b44a_1", kind: "image", sizeBytes: bytes.length,
    sha256: sha, encryption: { clientEncrypted: true,
      scheme: "mls-exporter-aead", keyId: "keyref1234",
      nonce: "nonce12345" } };
  const owner = { accountId: f.a, deviceId: f.dev.get(f.a) };
  let stored = null;
  const store = {
    put: async ({ bytes: b }) => {
      stored = Buffer.from(b);
      return { sizeBytes: b.length, duplicate: false };
    },
    get: async () => stored,
  };
  const media = mediaGrants({ enabled: true, mode: "lab",
    objectStore: store, authorize: async () => true });
  store.put = async () => ({ sizeBytes: bytes.length,
    duplicate: true });
  store.get = async () => Buffer.from("z".repeat(bytes.length));
  const up = await media.createUploadSession(owner, manifest);
  assert.equal((await media.upload(owner, up.token, bytes)).duplicate,
    false);
  const grant = await media.createDownloadGrant(owner, manifest);
  assert.deepEqual((await media.download(owner, grant.token)).bytes,
    bytes);
});
