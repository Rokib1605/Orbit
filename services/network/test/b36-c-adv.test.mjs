// B36-C adversarial BF1-BF6. Synthetic/plaintext-labelled only.
import test from "node:test";
import assert from "node:assert/strict";
import { presenceService } from "../presence.mjs";
import { inbox } from "../inbox.mjs";
import { installPhone } from "../../alpha/phone.mjs";
import { workers } from "../workers.mjs";
import { parseFlags } from "../flags.mjs";
import { postgres } from "../database.mjs";

const U = (n) => `${n}${n}${n}${n}${n}${n}${n}${n}-${n}${n}${n}${n}-4${n}${n}${n}-8${n}${n}${n}-${n}${n}${n}${n}${n}${n}${n}${n}${n}${n}${n}${n}`;

test("BF1 presence snapshots room/visible across the resolve await", async () => {
  // setTyping validated data.room, then re-read it after
  // resolve()/authorizeRoom() awaits: mutating data.room in
  // between stored typing in a room never authorized.
  // setPresence likewise stored a mutated visible flag.
  const room1 = U(1), room2 = U(2), A = U(3), B = U(4);
  const mk = (mutate) => {
    const db = { query: async (sql) => {
      if (sql.includes("orbit_rooms")) return { rows: [{ kind: "group" }] };
      if (sql.includes("SELECT account_id FROM orbit_members"))
        return { rows: [{ account_id: A }, { account_id: B }] };
      if (sql.includes("orbit_blocks")) return { rows: [] };
      // B52-A: B51-B F12 typing suppression queries
      // orbit_blind_rounds; the stub must model an empty
      // rounds table, not the [{}] catch-all (which read as
      // a live blind round and suppressed all typing).
      if (sql.includes("orbit_blind_rounds")) return { rows: [] };
      // B99-A: B94-B batched the device-activity check into
      // one orbit_devices query returning (id, account_id)
      // pairs; the [{}] catch-all reads as no active device
      // and purges all typing. Model both live devices.
      if (sql.includes("orbit_devices"))
        return { rows: [{ id: U(5), account_id: A },
          { id: U(6), account_id: B }] };
      return { rows: [{}] };
    } };
    return presenceService(
      { transaction: async (fn) => fn(db) },
      async (_db, access) => {
        if (access === "a") mutate();
        return access === "a"
          ? { accountId: A, deviceId: U(5) }
          : { accountId: B, deviceId: U(6) };
      },
      () => 1000);
  };
  const typingData = { room: room1 };
  const svc = mk(() => { typingData.room = room2; });
  await svc.setTyping("a", typingData);
  assert.deepEqual((await svc.roomState("b", { room: room2 })).typing, []);
  assert.deepEqual((await svc.roomState("b", { room: room1 })).typing, [A]);

  const presenceData = { visible: true };
  const svc2 = mk(() => { presenceData.visible = false; });
  assert.deepEqual(await svc2.setPresence("a", presenceData),
    { visible: true });
  assert.deepEqual((await svc2.roomState("b", { room: room1 })).online, [A]);
});

test("BF2 inbox summary bounds adapter rows like syncAll", async () => {
  // BA4 bounded syncAll's adapter page, but summary trusted
  // rows verbatim: >limit+1 rows, a 5000-member list, a 100k
  // envelope and shapeless unread all rode to the client.
  let rows;
  const api = inbox(
    { transaction: async (fn) => fn({ query: async () => ({ rows }) }) },
    async () => ({ accountId: U(3) }));
  const row = () => ({ room: U(1), kind: "group", owner: U(3), rev: 1,
    seq: 2, floor: 0, members: [U(3)], unread: 1, pinned: false,
    archived: false, mute_until: null, last_id: U(7), last_seq_msg: 2,
    last_sender: U(3), last_envelope: "abc", last_at: new Date(1000),
    last_cursor_at: "1970-01-01T00:00:01.000000Z" });
  rows = [row(), row(), row()];
  const page = await api.summary("a", { limit: 2 });
  assert.equal(page.rooms.length, 2);
  assert.ok(page.nextCursor);
  const bad = [
    Array.from({ length: 5000 }, row),
    [{ ...row(), members: Array.from({ length: 5000 }, () => U(3)) }],
    [{ ...row(), last_envelope: "x".repeat(100000) }],
    [{ ...row(), unread: "12" }],
    [{ ...row(), unread: null }],
    [null],
    "not-rows",
  ];
  for (const b of bad) {
    rows = b;
    await assert.rejects(api.summary("a", { limit: 2 }),
      (e) => e.code === "unavailable", String(b).slice(0, 40));
  }
});

test("BF3 alpha phone refuses a broken clock before any write", () => {
  // BD6 fixed alpha delivery's send stamp; phone issue/redeem
  // still wrote until/expires from an unchecked now() (NaN
  // binds NULL against NOT NULL, fractional/negative stamps
  // break expiry ordering).
  class Rejected extends Error {
    constructor(status, code) { super(code); this.status = status; }
  }
  const check = (ok, status = 403, code = "unavailable") => {
    if (!ok) throw new Rejected(status, code);
  };
  let now = 1000, writes = 0, sessionExpires = 2000;
  const phone = installPhone({
    db: { exec() {} },
    get: () => ({ sid: "s1", uid: "u1", alias: "A",
      expires: sessionExpires }),
    all: () => [], run: () => { writes++; return {}; }, check,
    actor: () => ({ sid: "s1" }), now: () => now,
    tx: (fn) => fn(), digest: (x) => "d:" + x, secret: () => "tok",
    relationships: () => ({}), relationship: () => ({}),
  });
  assert.equal(phone.manage("a", { session: "s1", op: "issue" }).until,
    121000);
  assert.equal(phone.redeem({ op: "pair", code: "0123456789ABCDEF" })
    .expires, 2000);
  for (const badNow of [NaN, 1.5, -1, Infinity]) {
    now = badNow; writes = 0;
    assert.throws(() => phone.manage("a", { session: "s1", op: "issue" }),
      (e) => e.status === 500 && e.message === "unavailable",
      String(badNow));
    assert.throws(
      () => phone.redeem({ op: "pair", code: "0123456789ABCDEF" }),
      (e) => e.status === 500 && e.message === "unavailable",
      String(badNow));
    assert.equal(writes, 0, String(badNow));
  }
  now = 1000; sessionExpires = "x"; writes = 0;
  assert.throws(
    () => phone.redeem({ op: "pair", code: "0123456789ABCDEF" }),
    (e) => e.status === 500 && e.message === "unavailable");
  assert.equal(writes, 0);
});

test("BF4 workers refuse shapeless sweep/exhausted counts", async () => {
  // BE3 validated health counts; runOnce still embedded a
  // fractional/huge sweep count and read exhausted rows by
  // .length alone ("abc" counted as 3 settled jobs).
  const mk = (sweepValue, exhaustedRows) => workers({
    database: { transaction: async (fn) => fn({
      query: async () => ({ rows: exhaustedRows }) }) },
    scheduled: { dispatchDue: async () => [] },
    reminders: {}, sweeps: [async () => sweepValue], clock: () => 1000,
  });
  const ok = await mk(2, [{}, {}]).runOnce({});
  assert.equal(ok.swept, 2);
  assert.equal(ok.exhausted, 2);
  for (const bad of [1.5, 1e20, -1]) {
    await assert.rejects(mk(bad, []).runOnce({}),
      (e) => e.workerFailed?.includes("sweep0"), String(bad));
  }
  for (const badRows of ["abc", undefined, null]) {
    await assert.rejects(mk(0, badRows).runOnce({}),
      (e) => e.workerFailed?.includes("exhausted"), String(badRows));
  }
});

test("BF5 flag parser bounds its input before splitting", () => {
  // BE5 bounded trusted-proxy config; ADDA_FLAGS was split in
  // full however large (a 100k-comma value parsed to an empty
  // map). Legitimate values name <=22 features.
  assert.equal(parseFlags("b05:on,privacy:off").get("b05"), true);
  assert.throws(() => parseFlags(",".repeat(100000)), /ADDA_FLAGS/);
  assert.throws(() => parseFlags(" ".repeat(100000)), /ADDA_FLAGS/);
});

test("BF6 postgres() refuses shapeless options / coerced schema", async () => {
  // AT6/AV2 mirrored URL checks, but options/schema were
  // coerced: a schema object whose toString flips between the
  // regex test and the search_path concatenation injected
  // extra pg options; string/array options silently defaulted.
  const url = "postgres://u:p@127.0.0.1:54329/adda_staging";
  const ok = postgres(url, { schema: "public", poolMax: 2 });
  await ok.close();
  let calls = 0;
  const evil = { toString: () =>
    ++calls === 1 ? "public" : "public -c statement_timeout=0" };
  assert.throws(() => postgres(url, { schema: evil }), /schema/i);
  assert.throws(() => postgres(url, { schema: 123 }), /schema/i);
  assert.throws(() => postgres(url, "x"), /options/i);
  assert.throws(() => postgres(url, []), /options/i);
  assert.throws(() => postgres(url, null), /options/i);
});
