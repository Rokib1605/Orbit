import test from "node:test";
import assert from "node:assert/strict";
import { pilot } from "../services/dev/server.mjs";
import { apply, fresh, view } from "../packages/contracts/model.ts";
import { randomUUID } from "node:crypto";

const cmd = (room = "friday") => ({
  kind: "send",
  id: randomUUID(),
  text: "চলো! 🚀",
  room,
});
test("denies an outsider, hidden reply and content reuse. Retrying the original inserts once", () => {
  const s = fresh(),
    m = cmd();
  apply(s, "nila", m);
  apply(s, "nila", m);
  assert.equal(view(s, "maya").messages.filter((x) => x.id === m.id).length, 1);
  assert.throws(() => apply(s, "nila", { ...m, text: "changed" }));
  assert.throws(() => apply(s, "nila", cmd("campus")));
  assert.throws(() => apply(s, "nila", { ...cmd(), reply: "m2" }));
  assert(!view(s, "nila").messages.some((x) => x.room === "campus"));
});
test("only recipients accept requests. Blocks stop both directions, preserving group chat", () => {
  const s = fresh();
  apply(s, "ayan", { kind: "request", id: "rokib" });
  assert.throws(() => apply(s, "ayan", { kind: "accept", id: "rokib" }));
  apply(s, "rokib", { kind: "accept", id: "ayan" });
  apply(s, "ayan", cmd("ayan-rokib"));
  apply(s, "rokib", { kind: "block", id: "ayan" });
  for (const user of ["rokib", "ayan"]) {
    assert.throws(() => apply(s, user, cmd("ayan-rokib")));
    assert(!view(s, user).rooms.some((x) => x.id === "ayan-rokib"));
    apply(s, user, cmd());
  }
  apply(s, "rokib", { kind: "unblock", id: "ayan" });
  apply(s, "rokib", cmd("ayan-rokib"));
});
test("saves and mute remain personal. Meetup responses reach the whole room", () => {
  const s = fresh();
  apply(s, "rokib", { kind: "save", id: "m9" });
  apply(s, "rokib", { kind: "mute", id: "friday" });
  apply(s, "rokib", { kind: "rsvp", id: "friday" });
  assert.deepEqual(view(s, "nila").prefs.saved, []);
  assert.deepEqual(view(s, "nila").prefs.muted, []);
  assert(view(s, "maya").going.includes("rokib"));
  assert.throws(() => apply(s, "ayan", { kind: "save", id: "m2" }));
});
test("sessions scope device revocation and authorship and support resync", async (t) => {
  const server = pilot().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const call = async (path, token, body = {}) => {
    const res = await fetch(
      "http://127.0.0.1:" + server.address().port + "/" + path,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: "Bearer " + token,
        },
        body: JSON.stringify(body),
      },
    );
    return [res.status, await res.json()];
  };
  const session = async (id) => (await call("session", "", { id }))[1].token;
  const a = await session("rokib"),
    b = await session("nila"),
    a2 = await session("rokib");
  assert.equal((await call("state", "bad"))[0], 401);
  const before = (await call("state", a))[1];
  const device = before.devices.find((d) => !d.current).id;
  assert.equal(
    (await call("action", b, { kind: "revoke", id: device }))[0],
    403,
  );
  await call("action", b, { ...cmd(), from: "rokib" });
  const sync = (await call("state", a, { version: before.version }))[1];
  assert.equal(sync.messages.at(-1).from, "nila");
  assert.equal((await call("state", a, { version: sync.version }))[1], null);
  assert.equal(
    (await call("action", a, { kind: "revoke", id: device }))[0],
    200,
  );
  assert.equal((await call("action", a2, cmd()))[0], 401);
  assert.equal((await call("state", a2))[0], 401);
  assert.equal((await call("state", a))[0], 200);
});
