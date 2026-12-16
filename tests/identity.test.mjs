import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { store, secret } from "../services/identity/store.mjs";
const cred = () => ({
  id: secret(),
  publicKey: new Uint8Array(32),
  counter: 0,
});
function setup(t) {
  let now = 10000000;
  const s = store(":memory:", () => now);
  t.after(() => s.close());
  const uid = s.account("a", "id", "Rokib").id,
    other = s.account("b", "id", "Nila").id;
  const a = s.register(uid, cred(), "Laptop").tokens.access,
    b = s.register(other, cred(), "Phone").tokens.access;
  return { s, uid, a, b, other, advance: (ms) => (now += ms) };
}
test("pairing needs the same account and a trusted approver with the exact unexpired code", (t) => {
  const { s, uid, a, b, advance } = setup(t);
  const phone = s.register(uid, cred(), "new"),
    p = phone.tokens.access;
  assert.deepEqual(Object.keys(s.state(p)), ["status", "deadline", "session"]);
  const id = s.state(a).devices.find((d) => !d.current).id;
  const accept = { op: "approve", id, code: phone.code };
  for (const k of [p, b]) assert.throws(() => s.mutate(k, accept));
  assert.throws(() => s.mutate(a, { ...accept, code: "000000" }));
  s.mutate(a, accept);
  assert.equal(s.state(p).status, "trusted");
  assert.throws(() => s.mutate(a, accept));
  const later = s.register(uid, cred(), "another");
  const stale = s.state(a).devices.find((d) => d.status === "pending").id;
  advance(300000);
  assert.throws(() => s.mutate(a, { ...accept, id: stale, code: later.code }));
  assert.throws(() => s.state(later.tokens.access));
});
test("revocation disables all sessions on one credential and cannot remove the current credential", (t) => {
  const { s, uid, a, b } = setup(t),
    k = cred(),
    phone = s.register(uid, k, "phone");
  const id = s.state(a).devices.find((x) => !x.current).id;
  s.mutate(a, { op: "approve", id, code: phone.code });
  const second = s.authenticate(uid, k.id, 0, 1);
  assert.throws(() => s.mutate(b, { op: "revoke", id }));
  assert.throws(() => s.mutate(second.access, { op: "revoke", id }));
  s.mutate(a, { op: "revoke", id });
  for (const x of [phone.tokens, second]) {
    assert.throws(() => s.state(x.access));
    assert.throws(() => s.rotate(x.refresh));
  }
  assert.throws(() => s.authenticate(uid, k.id, 1, 2));
  assert.equal(s.state(a).devices.length, 1);
});
test("refresh reuse invalidates the family. Expired access cannot mutate", (t) => {
  const { s, uid, a, advance } = setup(t);
  const k = s.devices(uid)[0];
  const old = s.authenticate(uid, k.credential, 0, 0);
  advance(600001);
  assert.throws(() => s.mutate(old.access, { op: "invite" }));
  const fresh = s.rotate(old.refresh);
  assert.equal(s.state(fresh.access).uid, uid);
  assert.throws(() => s.rotate(old.refresh));
  assert.throws(() => s.state(fresh.access));
});
test("one-use invite, reverse invitations, block and expiry", (t) => {
  const { s, a, b, uid, other, advance } = setup(t);
  const issue = (x) => s.mutate(x, { op: "invite" }).token;
  const accept = (x, code) => s.mutate(x, { op: "accept", code });
  const x = issue(a),
    y = issue(b);
  assert.throws(() => accept(a, x));
  accept(b, x);
  assert.throws(() => accept(b, x));
  accept(a, y);
  assert.equal(s.state(b).friends.length, 1);
  const old = issue(a);
  s.mutate(b, { op: "block", id: uid });
  assert.equal(s.state(a).friends.length, 0);
  assert.throws(() => accept(b, issue(a)));
  s.mutate(b, { op: "unblock", id: uid });
  assert.throws(() => accept(b, old));
  const third = s.register(
    s.account("a", "third", "Farhan").id,
    cred(),
    "3",
  ).tokens;
  accept(third.access, old);
  const expired = issue(a),
    k = s.devices(other)[0];
  advance(600001);
  const back = s.authenticate(other, k.credential, 0, 0);
  assert.throws(() => accept(back.access, expired), /invite_unavailable/);
});
test("SQLite restores account, trusted credential and session after a restart", (t) => {
  const dir = mkdtempSync(tmpdir() + "/orbit-test-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = dir + "/state.db";
  const s = store(db),
    uid = s.account("a", "id", "Rokib").id,
    a = s.register(uid, cred(), "laptop");
  s.close();
  const reopened = store(db);
  t.after(() => reopened.close());
  assert.equal(reopened.state(a.tokens.access).uid, uid);
});
