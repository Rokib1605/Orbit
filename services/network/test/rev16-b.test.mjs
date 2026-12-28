// REV-16 adversarial (piece B): adjacent seams to REV-15's
// fail-open fixes — identity server alpha1/fixture truthiness
// (REV-15 fixed store() only), enrollment-lab ADDA_MODE flip
// between construction and listen(), unvalidated numeric
// options (watch timeout / presence TTL / quotas / log cap)
// where sibling factories already validate, and backup-drill
// helper falsy-component fallthrough to ambient PG* when the
// exported helpers bypass assertDrillAllowed. Embedded/unit
// only; flags off; no production/crypto/auth/capacity claim.
import assert from "node:assert/strict";
import test from "node:test";
import { request } from "node:http";
import { identity, listenLab } from "../../identity/server.mjs";
import { createEnrollmentLab } from "../enrollment-lab.mjs";
import { watchers } from "../../alpha/watch.mjs";
import { presence, presenceService } from "../presence.mjs";
import { memoryObjectStore, notificationQueue } from "../transfer.mjs";
import { syntheticPushProvider } from "../notifications.mjs";
import {
  pgChildEnv, pgClientConfig,
} from "../../../scripts/backup-drill.mjs";

const auth = { begin: async () => ({}), finish: async () => ({}) };
function call(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path,
      headers: { host: `localhost:${port}`,
        origin: `http://localhost:${port}`,
        "content-type": "application/json" } }, (res) => {
      let d = ""; res.on("data", c => d += c);
      res.on("end", () => resolve([res.statusCode, d]));
    });
    req.on("error", reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

test("REV-16 identity alpha1/fixture: exact-true in server too", async () => {
  // alpha1:"false" enabled /alpha + phone/delivery routes and
  // watchers (400 request_failed from db.phone undefined, vs
  // 404 when off); fixture:"false" selected fixture scope.
  const off = await listenLab({ fixture: true, alpha1: "false" }, auth, {});
  const offPort = off.server.address().port;
  assert.equal((await call(offPort, "GET", "/alpha"))[0], 404);
  assert.equal((await call(offPort, "POST", "/v1/alpha/link",
    { op: "status" }))[0], 404);
  assert.ok(!(await call(offPort, "GET", "/"))[1].includes("data-alpha"));
  off.server.close();

  const notFixture = await listenLab(
    { fixture: "false", alpha1: false }, auth, {});
  const nfPort = notFixture.server.address().port;
  assert.ok((await call(nfPort, "GET", "/"))[1]
    .includes('data-mode="provider"'));
  notFixture.server.close();

  // Exact true still installs the alpha lab (401 sign_in from
  // the real db.phone, not 404/400).
  const on = await listenLab({ fixture: true, alpha1: true }, auth, {});
  assert.equal((await call(on.server.address().port, "POST",
    "/v1/alpha/link", { op: "status" }))[0], 401);
  on.server.close();

  // identity() snapshots options once: a fixture getter cannot
  // flip between provider() and listenLab().
  const saved = process.env.ADDA_MODE;
  delete process.env.ADDA_MODE;
  try {
    let reads = 0;
    const app = await identity({
      get fixture() { return ++reads === 1; }, alpha1: false,
    });
    assert.equal(reads, 1);
    assert.ok((await call(app.server.address().port, "GET", "/"))[1]
      .includes('data-mode="fixture"'));
    app.server.close();
  } finally {
    if (saved === undefined) delete process.env.ADDA_MODE;
    else process.env.ADDA_MODE = saved;
  }
});

test("REV-16 enrollment lab: ADDA_MODE re-checked at listen", async () => {
  // Mode was checked only at construction; flipping
  // lab -> production before listen() still bound the
  // fixture-identity lab in a deployed mode.
  const saved = process.env.ADDA_MODE;
  process.env.ADDA_MODE = "lab";
  try {
    const lab = await createEnrollmentLab(
      { transaction: async () => {} }, { fixture: true, port: 0 });
    process.env.ADDA_MODE = "production";
    await assert.rejects(lab.listen(), /Enrollment lab/);
    process.env.ADDA_MODE = "lab";
    const address = await lab.listen();
    assert.equal(address.address, "127.0.0.1");
    await lab.close();
  } finally {
    if (saved === undefined) delete process.env.ADDA_MODE;
    else process.env.ADDA_MODE = saved;
  }
});

test("REV-16 numeric options: no Infinity/NaN/string fail-open", async () => {
  // watchers: NaN/Infinity/negative setTimeout clamps to 1 ms,
  // a busy wake/recheck loop against the snapshot.
  for (const t of [NaN, Infinity, -5, 0, "20000", 120_001])
    assert.throws(() => watchers(t), /watch_timeout/, String(t));
  assert.equal(watchers(20_000).size, 0);
  // presence: Infinity TTL = online/typing forever.
  for (const ttl of [Infinity, NaN, "45000", 0, -1]) {
    assert.throws(() => presence({ presenceTtlMs: ttl }), /TTL/, String(ttl));
    assert.throws(() => presenceService({}, async () => {}, Date.now,
      { typingTtlMs: ttl }), /TTL/, String(ttl));
  }
  const p = presence({ presenceTtlMs: 100, typingTtlMs: 100 });
  p.setVisible("a", true, 1000);
  assert.equal(p.isOnline("a", 1050), true);
  assert.equal(p.isOnline("a", 2000), false);
  // transfer: per-owner quotas and queue cap bypassed by
  // Infinity/string while global caps still bounded the store.
  for (const opts of [{ maxObjectsPerOwner: Infinity },
      { maxBytesPerOwner: "999" }, { maxObjectsPerOwner: NaN }])
    assert.throws(() => memoryObjectStore(opts), undefined,
      JSON.stringify(opts));
  assert.throws(() => notificationQueue({ maxPerAccount: Infinity }));
  const q = notificationQueue({ maxPerAccount: 2 });
  q.enqueue("a", "k1", "message"); q.enqueue("a", "k2", "message");
  assert.throws(() => q.enqueue("a", "k3", "message"),
    (e) => e.code === "rate_limited");
  // synthetic push: maxLog NaN made the bounded log unbounded.
  assert.throws(() => syntheticPushProvider({ maxLog: NaN }));
  assert.throws(() => syntheticPushProvider({ maxLog: Infinity }));
  const sp = syntheticPushProvider({ maxLog: 2 });
  for (let i = 0; i < 4; i++)
    await sp.send({ deviceId: "d", provider: "fcm", kind: "message",
      dedupKey: "k" + i });
  assert.equal(sp.log.length, 2);
});

test("REV-16 drill helpers: falsy components refuse, no PG* fallthrough", () => {
  // Direct helper callers bypassed assertDrillAllowed: port 0
  // fell through pg val() to ambient PGPORT, empty user to
  // PGUSER, empty host to PGHOST (all verified), while the
  // libpq child env omitted/defaulted the same components.
  for (const u of ["postgres://u:p@127.0.0.1:0/adda_staging",
      "postgres://:p@127.0.0.1:5432/adda_staging",
      "postgres:///adda_staging"]) {
    assert.throws(() => pgClientConfig(new URL(u)), /refused/, u);
    assert.throws(() => pgChildEnv(new URL(u)), /refused/, u);
  }
  const url = new URL("postgres://u:p@127.0.0.1/adda_staging");
  assert.equal(pgClientConfig(url).port, 5432);
  assert.equal(pgClientConfig(url).user, "u");
  assert.equal(pgChildEnv(url).PGUSER, "u");
  assert.equal(pgChildEnv(url).PGPORT, "5432");
});
