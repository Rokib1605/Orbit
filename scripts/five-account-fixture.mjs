#!/usr/bin/env node
// Reproducible five-account synthetic fixture (loopback/embedded
// only). Seeds accounts, friendships, direct chats and groups with
// Bangla/English/emoji envelopes, then prints inbox summaries.
// Usage: node scripts/five-account-fixture.mjs
import { randomUUID as uuid } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NET = new URL("../services/network/", import.meta.url);
const { PGlite } = await import(
  new URL("node_modules/@electric-sql/pglite/dist/index.js", NET).href
).catch(() => import("@electric-sql/pglite"));
const { migrate } = await import(new URL("database.mjs", NET).href);
const { sessions } = await import(new URL("sessions.mjs", NET).href);

const dir = await mkdtemp(join(tmpdir(), "adda-fixture-"));
const raw = new PGlite(dir);
const db = { transaction: (work) => raw.transaction(work), close: () => raw.close() };
try {
  await migrate(db);
  const names = ["Rahim", "Karim", "Fatima", "Nusrat", "Arif"];
  const people = names.map((name) => ({ name, accountId: uuid(), deviceId: uuid() }));
  await db.transaction(async (c) => {
    for (const p of people) {
      await c.query("INSERT INTO orbit_accounts VALUES($1,'fixture',$2)", [p.accountId, p.name]);
      await c.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)", [p.deviceId, p.accountId]);
    }
    for (let i = 0; i < people.length; i++) {
      for (let j = i + 1; j < people.length; j++) {
        const [x, y] = people[i].accountId < people[j].accountId
          ? [people[i], people[j]] : [people[j], people[i]];
        await c.query("INSERT INTO orbit_friends(a,b) VALUES($1,$2)", [x.accountId, y.accountId]);
      }
    }
  });
  const s = sessions(db);
  const tokens = {};
  for (const p of people) {
    tokens[p.name] = (await s.issue({
      issuer: "fixture", subject: p.name, deviceId: p.deviceId,
    })).access;
  }
  const env = (text) => Buffer.from(text).toString("base64url");
  const [rahim, karim, fatima, nusrat, arif] = people;
  const direct1 = (await s.relationships.create(tokens.Rahim,
    { room: uuid(), members: [karim.accountId] })).room;
  const direct2 = (await s.relationships.create(tokens.Rahim,
    { room: uuid(), members: [fatima.accountId] })).room;
  const group1 = (await s.relationships.create(tokens.Rahim,
    { room: uuid(), members: [karim.accountId, fatima.accountId, nusrat.accountId] })).room;
  const group2 = (await s.relationships.create(tokens.Fatima,
    { room: uuid(), members: [rahim.accountId, arif.accountId] })).room;
  await s.delivery.send(tokens.Karim, { room: direct1, rev: 1, clientId: uuid(), envelope: env("শুক্রবার দেখা হবে?") });
  await s.delivery.send(tokens.Fatima, { room: direct2, rev: 1, clientId: uuid(), envelope: env("Meeting at 5pm, don't be late") });
  await s.delivery.send(tokens.Nusrat, { room: group1, rev: 1, clientId: uuid(), envelope: env("সবাই আসো 🎉 cha adda!") });
  await s.delivery.send(tokens.Arif, { room: group2, rev: 1, clientId: uuid(), envelope: env("Match tonight 🏏") });

  const inbox = await s.inbox.summary(tokens.Rahim, { limit: 10 });
  console.log(JSON.stringify({
    accounts: names,
    rooms: { direct1, direct2, group1, group2 },
    rahimInbox: inbox.rooms.map((r) => ({
      room: r.room, kind: r.kind, unread: r.unread,
      members: r.members.length,
      lastEnvelope: r.lastMessage?.envelope ?? null,
    })),
  }, null, 2));
} finally {
  await db.close();
  await rm(dir, { recursive: true, force: true });
}
