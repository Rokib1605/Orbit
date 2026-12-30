// B52-B F08 Teleport: durable one-time device handover
// for a live call, behind flag f08_teleport (default OFF
// in every mode incl. lab, staging synthetic-ack opt-in
// only, production/unknown forced off in flags.mjs +
// startup-refused in config.mjs). Queue pri 14. 0/56
// promoted.
//
// The device currently bound to a live call offers a
// handover to another OWN active device. Only the SHA-256
// hash of the one-time token is stored; the token is
// returned exactly once (a same-clientId replay returns
// the handover with token null -- cancel and re-offer to
// get a fresh token). Claim from the target device within
// 60 s moves the call device binding (calls.mjs
// moveDevice, synchronous inside the claim transaction)
// and clears the signal queue + TURN mints for
// renegotiation; the source device loses the call, so
// presence/signalling never duplicate across devices.
// A fresh offer supersedes any pending handover for the
// same account+call. Cancel is account-level, idempotent.
// Every refusal is uniform `unavailable` (no oracle for
// call/handover/device existence), except shape errors and
// same-clientId-different-payload `id_conflict`.
// Signalling only: no WebRTC media, TURN or recording
// claim; renegotiation after the move is the client's
// offer/answer under the existing caps. Handover metadata
// is server-readable plaintext until P01 + P05.
import { createHash, randomBytes, randomUUID,
  timingSafeEqual } from "node:crypto";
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
const hash = (v) =>
  createHash("sha256").update(v).digest("base64url");
export const TELEPORT_TTL_MS = 60000;

// callsApi is the session's call service (internal
// teleportBinding/moveDevice, never RPC-exposed). Pinned
// at construction; missing wiring fails ops closed.
export function teleportService(database, resolve,
  clock = Date.now, callsApi = null) {
  // B58-C: database.transaction was re-read per op (swapping
  // it after wiring retargeted offer/pending/claim/cancel,
  // verified EVIL) and shapeless database/resolve crashed
  // raw; callsApi methods were read twice (typeof check +
  // bind), so a flipping getter validated the benign
  // binding/move and bound the evil one. Pin/read each
  // exactly once (intrinsic bind); unreadable wiring fails
  // ops closed unavailable/sign_in.
  let pinnedTx = null;
  try {
    // B62-C: array/function database pinned its transaction
    // (calls B61-C parity); plain-object database only.
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  const transact = (fn) => {
    check(pinnedTx !== null, "unavailable");
    return pinnedTx(fn);
  };
  const resolveFn = typeof resolve === "function" ? resolve : null;
  let bindingFn = null, moveFn = null;
  try {
    // B62-C: array/function callsApi wired binding/move.
    const calls = callsApi && typeof callsApi === "object" &&
      !Array.isArray(callsApi) ? callsApi : null;
    const binding = calls?.teleportBinding;
    if (typeof binding === "function")
      bindingFn = Function.prototype.bind.call(binding, calls);
    const move = calls?.moveDevice;
    if (typeof move === "function")
      moveFn = Function.prototype.bind.call(move, calls);
  } catch { bindingFn = null; moveFn = null; }
  const nowMs = () => {
    let now;
    try { now = clock(); } catch { now = NaN; }
    // B53-A BA53-4: |now| <= 8.64e15 alone (pre-BA52-1
    // bound) let now+TTL overflow Date (raw pg error on
    // offer) and year-10000 expiries leave the YYYY wire
    // shape. Blind-typing parity: only YYYY-range
    // instants whose expiry also stays in range.
    check(Number.isSafeInteger(now) &&
      Math.abs(now) <= 8.64e15 &&
      new Date(now).getUTCFullYear() >= 1000 &&
      new Date(now + TELEPORT_TTL_MS).getUTCFullYear() <= 9999,
      "unavailable");
    return now;
  };
  // B53-A BA53-6: snapshot the principal once (blind
  // parity): a flipping accountId/deviceId getter must
  // not check one account/device and write another.
  const resolveSnap = async (db, access) => {
    check(resolveFn !== null, "sign_in");
    const raw = await resolveFn(db, access);
    let accountId, deviceId;
    // B62-C: array/function principal bound identity.
    try { const p = raw && typeof raw === "object" &&
        !Array.isArray(raw) ? raw : null;
      accountId = p?.accountId; deviceId = p?.deviceId; }
    catch { accountId = null; deviceId = null; }
    check(uuidOk(accountId) && uuidOk(deviceId), "sign_in");
    return { accountId, deviceId };
  };
  // B53-A BA53-5: the pinned calls helpers are still a
  // provider surface: a throwing binding/move (fake
  // {code} included), a throwing binding.device getter,
  // or a truthy non-true move result must be the pinned
  // unavailable -- never a caller-chosen code, and never
  // a handover claimed without the binding moving.
  const bindingDevice = (accountId, callId) => {
    try {
      const binding = bindingFn(accountId, callId);
      // B62-C: array/function binding result bound device.
      const device = binding && typeof binding === "object" &&
        !Array.isArray(binding) ? binding.device : null;
      return typeof device === "string" ? device : null;
    } catch { return null; }
  };
  const moveOk = (accountId, callId, from, to) => {
    try { return moveFn(accountId, callId, from, to) === true; }
    catch { return false; }
  };
  const exact = (data, keys) => snap(() => {
    check(data && typeof data === "object" &&
      !Array.isArray(data));
    check(Object.keys(data).length === keys.length &&
      keys.every((k) => Object.hasOwn(data, k)));
    return Object.fromEntries(keys.map((k) => [k, data[k]]));
  });

  // {call, targetDevice, clientId} -> offer with one-time
  // token (null on exact replay).
  async function offer(access, data) {
    const input = exact(data, ["call", "targetDevice",
      "clientId"]);
    check(uuidOk(input.call) && uuidOk(input.targetDevice) &&
      uuidOk(input.clientId));
    check(bindingFn !== null, "unavailable");
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      check(input.targetDevice !== principal.deviceId);
      await db.query(
        "SELECT pg_advisory_xact_lock(246187127, hashtext($1))",
        [principal.accountId]);
      const prior = await one(db,
        `SELECT id, call_id, target_device, state, expires_at
         FROM orbit_teleport_handovers
         WHERE account_id=$1 AND client_id=$2 FOR UPDATE`,
        [principal.accountId, input.clientId]);
      if (prior) {
        check(prior.call_id === input.call &&
          prior.target_device === input.targetDevice,
          "id_conflict");
        return { handover: prior.id, call: prior.call_id,
          targetDevice: prior.target_device,
          expiresAt: new Date(prior.expires_at).toISOString(),
          token: null, duplicate: true };
      }
      // Source must be the device bound to a live call.
      check(bindingDevice(principal.accountId, input.call) ===
        principal.deviceId, "unavailable");
      // Target must be another own ACTIVE device.
      const target = await one(db,
        `SELECT 1 FROM orbit_devices
         WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL`,
        [input.targetDevice, principal.accountId]);
      check(target, "unavailable");
      const now = nowMs();
      // Supersede any pending handover for this call.
      await db.query(
        `UPDATE orbit_teleport_handovers
         SET state='cancelled', terminal_at=$3
         WHERE account_id=$1 AND call_id=$2
           AND state='pending'`,
        [principal.accountId, input.call, new Date(now)]);
      const token = randomBytes(32).toString("base64url");
      const row = await one(db,
        `INSERT INTO orbit_teleport_handovers
           (id, account_id, source_device, target_device,
            call_id, client_id, token_hash, state,
            created_at, expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9)
         RETURNING id, expires_at`,
        [randomUUID(), principal.accountId,
          principal.deviceId, input.targetDevice, input.call,
          input.clientId, hash(token), new Date(now),
          new Date(now + TELEPORT_TTL_MS)]);
      return { handover: row.id, call: input.call,
        targetDevice: input.targetDevice,
        expiresAt: new Date(row.expires_at).toISOString(),
        token, duplicate: false };
    });
  }

  // Pending handovers addressed to THIS device (no token).
  async function pending(access) {
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const now = nowMs();
      const { rows } = await db.query(
        `SELECT id, call_id, source_device, expires_at
         FROM orbit_teleport_handovers
         WHERE account_id=$1 AND target_device=$2
           AND state='pending' AND expires_at>$3
         ORDER BY created_at, id LIMIT 20`,
        [principal.accountId, principal.deviceId,
          new Date(now)]);
      return { handovers: rows.map((r) => ({
        handover: r.id, call: r.call_id,
        sourceDevice: r.source_device,
        expiresAt: new Date(r.expires_at).toISOString(),
      })) };
    });
  }

  // {handover, token} from the target device only.
  async function claim(access, data) {
    const input = exact(data, ["handover", "token"]);
    check(uuidOk(input.handover) &&
      typeof input.token === "string" &&
      /^[A-Za-z0-9_-]{43}$/.test(input.token));
    check(moveFn !== null, "unavailable");
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const row = await one(db,
        `SELECT account_id, source_device, target_device,
                call_id, token_hash, state, expires_at
         FROM orbit_teleport_handovers WHERE id=$1 FOR UPDATE`,
        [input.handover]);
      check(row && row.account_id === principal.accountId &&
        row.target_device === principal.deviceId,
        "unavailable");
      const given = Buffer.from(hash(input.token));
      const stored = Buffer.from(row.token_hash);
      check(given.length === stored.length &&
        timingSafeEqual(given, stored), "unavailable");
      if (row.state === "claimed")
        return { handover: input.handover, call: row.call_id,
          state: "claimed", duplicate: true };
      const now = nowMs();
      check(row.state === "pending" &&
        +new Date(row.expires_at) > now, "unavailable");
      // Move first (sync, in-memory): if the call ended or
      // the binding moved, refuse and roll back, leaving
      // the handover pending until expiry.
      check(moveOk(principal.accountId, row.call_id,
        row.source_device, row.target_device), "unavailable");
      await db.query(
        `UPDATE orbit_teleport_handovers
         SET state='claimed', terminal_at=$2 WHERE id=$1`,
        [input.handover, new Date(now)]);
      return { handover: input.handover, call: row.call_id,
        state: "claimed", duplicate: false };
    });
  }

  // {handover}: account-level, idempotent. Unknown/peer
  // handover is uniform unavailable; already-terminal own
  // handover reports cancelled:false.
  async function cancel(access, data) {
    const input = exact(data, ["handover"]);
    check(uuidOk(input.handover));
    return transact(async (db) => {
      const principal = await resolveSnap(db, access);
      const row = await one(db,
        `SELECT account_id, state FROM orbit_teleport_handovers
         WHERE id=$1 FOR UPDATE`, [input.handover]);
      check(row && row.account_id === principal.accountId,
        "unavailable");
      if (row.state !== "pending")
        return { handover: input.handover, cancelled: false };
      await db.query(
        `UPDATE orbit_teleport_handovers
         SET state='cancelled', terminal_at=$2 WHERE id=$1`,
        [input.handover, new Date(nowMs())]);
      return { handover: input.handover, cancelled: true };
    });
  }

  return { offer, pending, claim, cancel };
}
