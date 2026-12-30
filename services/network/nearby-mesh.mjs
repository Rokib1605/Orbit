// B58-B F42 Nearby Mesh: synthetic offline-relay
// envelope queue, behind flag f42_nearby_mesh
// (default OFF every mode incl. lab, staging
// synthetic-ack opt-in only, production/unknown forced
// off in flags.mjs + startup-refused in config.mjs).
// Queue pri 47. 0/56 promoted.
//
// Relay core only: opted-in accounts (mode ble /
// wifi_direct + a battery budget; any other mode is
// refused -- unsupported modes stay disabled) post
// small envelopes to opted-in recipients; a third
// opted-in account may claim + deliver (relayer never
// sees the payload); recipient inbox + ack clears the
// payload. Payload is server-readable PLAINTEXT
// synthetic data -- NOT encryption, NOT a real mesh
// transport; privacy/battery must be measured on
// device (Muse 2 lead) until P01 + P02 + P03.
import { createHash, randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
const snap = (read) => {
  try { return read(); }
  catch (e) {
    if (e instanceof NetworkFailure) throw e;
    check(false);
  }
};
const uuidOk = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const textOk = (v, min, max) => typeof v === "string" &&
  v.isWellFormed() &&
  [...v].length >= min && [...v].length <= max &&
  (min === 0 || v.trim() === v) &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/u.test(v);
export const MESH_MODES = ["ble", "wifi_direct"];
export const MESH_TTL_MIN = 300;
export const MESH_TTL_MAX = 86400;
export const MESH_MAX_HOPS = 5;
export const MESH_QUEUED_PER_SENDER = 20;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");

export function nearbyMeshService(database, resolve,
    clock = Date.now) {
  // B59-A BA59-3: database.transaction was re-read per
  // op, so swapping it after wiring retargeted every
  // op (verified EVIL; sessions passes a frozen facade,
  // direct construction must pin too -- BA58-3 parity),
  // and shapeless database/resolve crashed raw. Pin
  // transaction (intrinsic bind) + resolve exactly
  // once; shapeless wiring refuses pinned.
  let pinnedTx = null;
  try {
    // B63-C: array/function database pinned its
    // transaction; plain-object database only.
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  const resolveFn = typeof resolve === "function" ? resolve : null;
  const transact = (fn) => {
    check(pinnedTx !== null, "unavailable");
    check(resolveFn !== null, "sign_in");
    return pinnedTx(fn);
  };
  const nowMs = () => {
    let now;
    try { now = clock(); } catch { now = NaN; }
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15 &&
      new Date(now).getUTCFullYear() >= 1000 &&
      new Date(now + MESH_TTL_MAX * 1000)
        .getUTCFullYear() <= 9999, "unavailable");
    return now;
  };
  const resolveSnap = async (db, access) => {
    const raw = await resolveFn(db, access);
    let accountId, deviceId;
    try { accountId = raw?.accountId; deviceId = raw?.deviceId; }
    catch { accountId = null; deviceId = null; }
    check(uuidOk(accountId) && uuidOk(deviceId), "sign_in");
    return { accountId, deviceId };
  };
  const exact = (data, keys) => snap(() => {
    check(data && typeof data === "object" &&
      !Array.isArray(data));
    check(Object.keys(data).length === keys.length &&
      keys.every((k) => Object.hasOwn(data, k)));
    return Object.fromEntries(keys.map((k) => [k, data[k]]));
  });
  // Lock: resolve -> 147 account; envelope row lock
  // serialises claim/deliver/ack races (namespace
  // 246187147, new).
  const lock = async (db, p) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187147, hashtext($1))",
      [`a:${p.accountId}`]);
  };
  const optinRow = (db, accountId) => one(db,
    `SELECT * FROM orbit_mesh_optins WHERE account_id=$1`,
    [accountId]);
  const optedIn = async (db, accountId) => {
    const row = await optinRow(db, accountId);
    return row?.state === "active" ? row : null;
  };
  const byId = (db, id) => one(db,
    `SELECT * FROM orbit_mesh_envelopes
     WHERE id=$1 FOR UPDATE`, [id]);
  const settle = async (db, row, now) => {
    if (!row ||
        !["queued", "claimed", "delivered"].includes(row.state) ||
        +new Date(row.expires_at) > now) return row;
    const updated = await one(db,
      `UPDATE orbit_mesh_envelopes
       SET state='expired', payload=NULL, terminal_at=$2
       WHERE id=$1
         AND state IN ('queued','claimed','delivered')
       RETURNING *`, [row.id, new Date(now)]);
    return updated ?? { ...row, state: "expired",
      payload: null };
  };
  const preSettle = async (access, envelope) => {
    await transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p);
      const row = await byId(db, envelope);
      if (!row) return;
      if ([row.sender, row.recipient, row.claimed_by]
          .includes(p.accountId) ||
          await optedIn(db, p.accountId))
        await settle(db, row, nowMs());
    });
  };
  // B59-A BA59-2: post had no pre-settle, so expired
  // envelopes counted toward the sender cap (sender at
  // cap stayed rate_limited past expiry) and a refused
  // post retained the expired payload (verified).
  // Sender-tied pre-settle in its own committed
  // transaction before post.
  const preSettlePost = async (access) => {
    await transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p);
      const now = nowMs();
      const rows = (await db.query(
        `SELECT * FROM orbit_mesh_envelopes
         WHERE sender=$1
           AND state IN ('queued','claimed','delivered')
         FOR UPDATE`, [p.accountId])).rows;
      for (const row of rows) await settle(db, row, now);
    });
  };
  const view = (row, accountId, duplicate) => ({
    id: row.id, state: row.state, hops: row.hops,
    maxHops: row.max_hops,
    // Payload: sender + recipient only, never relayer.
    ...(row.sender === accountId ||
        row.recipient === accountId
      ? { payload: row.payload } : {}),
    expiresAt: new Date(row.expires_at).toISOString(),
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function optin(access, data) {
    const input = exact(data,
      ["mode", "batteryBudgetPct"]);
    // Unsupported modes are refused, never enabled.
    check(MESH_MODES.includes(input.mode) &&
      Number.isInteger(input.batteryBudgetPct) &&
      input.batteryBudgetPct >= 1 &&
      input.batteryBudgetPct <= 50);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p);
      const now = nowMs();
      await db.query(
        `INSERT INTO orbit_mesh_optins
           (account_id, mode, battery_budget_pct, state,
            updated_at)
         VALUES($1,$2,$3,'active',$4)
         ON CONFLICT (account_id) DO UPDATE
           SET mode=EXCLUDED.mode,
             battery_budget_pct=EXCLUDED.battery_budget_pct,
             state='active', updated_at=EXCLUDED.updated_at`,
        [p.accountId, input.mode, input.batteryBudgetPct,
          new Date(now)]);
      return { state: "active", mode: input.mode,
        batteryBudgetPct: input.batteryBudgetPct };
    });
  }

  async function optout(access, data) {
    exact(data, []);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p);
      const now = nowMs();
      const row = await optinRow(db, p.accountId);
      if (!row || row.state !== "active")
        return { state: row?.state ?? "opted_out",
          optedOut: false };
      await db.query(
        `UPDATE orbit_mesh_optins
         SET state='opted_out', updated_at=$2
         WHERE account_id=$1`,
        [p.accountId, new Date(now)]);
      return { state: "opted_out", optedOut: true };
    });
  }

  async function post(access, data) {
    const input = exact(data, ["recipient", "clientId",
      "payload", "maxHops", "ttlSeconds"]);
    check(uuidOk(input.recipient) &&
      uuidOk(input.clientId) &&
      textOk(input.payload, 1, 512) &&
      Number.isInteger(input.maxHops) &&
      input.maxHops >= 1 &&
      input.maxHops <= MESH_MAX_HOPS &&
      Number.isInteger(input.ttlSeconds) &&
      input.ttlSeconds >= MESH_TTL_MIN &&
      input.ttlSeconds <= MESH_TTL_MAX);
    const payloadHash = hashOf([input.recipient,
      input.payload, input.maxHops, input.ttlSeconds]);
    await preSettlePost(access);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p);
      const now = nowMs();
      const prior = await one(db,
        `SELECT * FROM orbit_mesh_envelopes
         WHERE sender=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return view(await settle(db, prior, now),
          p.accountId, true);
      }
      // Both sides must have opted in (consent);
      // uniform refusal, no existence oracle.
      check(input.recipient !== p.accountId &&
        await optedIn(db, p.accountId) &&
        await optedIn(db, input.recipient), "unavailable");
      const agg = await one(db,
        `SELECT count(*)::int AS n
         FROM orbit_mesh_envelopes
         WHERE sender=$1
           AND state IN ('queued','claimed','delivered')`,
        [p.accountId]);
      check(agg.n < MESH_QUEUED_PER_SENDER, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_mesh_envelopes
           (id, sender, recipient, client_id, payload_hash,
            payload, hops, max_hops, state, created_at,
            expires_at)
         VALUES($1,$2,$3,$4,$5,$6,0,$7,'queued',$8,$9)
         RETURNING *`,
        [randomUUID(), p.accountId, input.recipient,
          input.clientId, payloadHash, input.payload,
          input.maxHops, new Date(now),
          new Date(now + input.ttlSeconds * 1000)]);
      return view(row, p.accountId, false);
    });
  }

  async function claim(access, data) {
    const input = exact(data, ["envelope"]);
    check(uuidOk(input.envelope));
    await preSettle(access, input.envelope);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.envelope), now);
      // B59-A BA59-5: claim/deliver ignored opt-outs
      // after posting; live consent of sender,
      // recipient and relayer is required to relay.
      check(row && row.state === "queued" &&
        row.sender !== p.accountId &&
        row.recipient !== p.accountId &&
        row.hops < row.max_hops &&
        await optedIn(db, p.accountId) &&
        await optedIn(db, row.sender) &&
        await optedIn(db, row.recipient), "unavailable");
      const updated = await one(db,
        `UPDATE orbit_mesh_envelopes
         SET state='claimed', claimed_by=$2, hops=hops+1
         WHERE id=$1 RETURNING *`,
        [row.id, p.accountId]);
      return view(updated, p.accountId);
    });
  }

  async function deliver(access, data) {
    const input = exact(data, ["envelope"]);
    check(uuidOk(input.envelope));
    await preSettle(access, input.envelope);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.envelope), now);
      check(row && row.claimed_by === p.accountId,
        "unavailable");
      if (row.state !== "claimed")
        return { id: row.id, state: row.state,
          delivered: false };
      check(await optedIn(db, row.sender) &&
        await optedIn(db, row.recipient) &&
        await optedIn(db, p.accountId), "unavailable");
      await db.query(
        `UPDATE orbit_mesh_envelopes SET state='delivered'
         WHERE id=$1`, [row.id]);
      return { id: row.id, state: "delivered",
        delivered: true };
    });
  }

  async function inbox(access, data) {
    exact(data, []);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p);
      const now = nowMs();
      const rows = (await db.query(
        `SELECT * FROM orbit_mesh_envelopes
         WHERE recipient=$1
           AND state IN ('queued','claimed','delivered')
         ORDER BY created_at, id FOR UPDATE`,
        [p.accountId])).rows;
      const envelopes = [];
      for (const row of rows) {
        const settled = await settle(db, row, now);
        if (["queued", "claimed", "delivered"]
            .includes(settled.state))
          envelopes.push(view(settled, p.accountId));
      }
      return { envelopes };
    });
  }

  async function ack(access, data) {
    const input = exact(data, ["envelope"]);
    check(uuidOk(input.envelope));
    await preSettle(access, input.envelope);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.envelope), now);
      check(row && row.recipient === p.accountId,
        "unavailable");
      if (!["queued", "claimed", "delivered"]
          .includes(row.state))
        return { id: row.id, state: row.state,
          acked: false };
      await db.query(
        `UPDATE orbit_mesh_envelopes
         SET state='acked', payload=NULL, terminal_at=$2
         WHERE id=$1`, [row.id, new Date(now)]);
      return { id: row.id, state: "acked", acked: true };
    });
  }

  async function state(access, data) {
    const input = exact(data, ["envelope"]);
    check(uuidOk(input.envelope));
    await preSettle(access, input.envelope);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.envelope), now);
      check(row && [row.sender, row.recipient,
        row.claimed_by].includes(p.accountId),
        "unavailable");
      return view(row, p.accountId);
    });
  }

  async function withdraw(access, data) {
    const input = exact(data, ["envelope"]);
    check(uuidOk(input.envelope));
    await preSettle(access, input.envelope);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p);
      const now = nowMs();
      const row = await settle(db,
        await byId(db, input.envelope), now);
      check(row && row.sender === p.accountId,
        "unavailable");
      if (!["queued", "claimed", "delivered"]
          .includes(row.state))
        return { id: row.id, state: row.state,
          withdrawn: false };
      await db.query(
        `UPDATE orbit_mesh_envelopes
         SET state='withdrawn', payload=NULL,
             terminal_at=$2
         WHERE id=$1`, [row.id, new Date(now)]);
      return { id: row.id, state: "withdrawn",
        withdrawn: true };
    });
  }

  return { optin, optout, post, claim, deliver, inbox,
    ack, state, withdraw };
}
