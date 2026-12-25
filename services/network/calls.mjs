// B03/B04 one-to-one call signalling state machine (pure logic).
// One call ID, idempotent hang-up; decline/cancel/expire beats late
// accept. No media, SDP or credentials pass through this module.
const TRANSITIONS = {
  inviting: ["ringing", "ended"],
  ringing: ["accepted", "ended"],
  accepted: ["connecting", "ended"],
  connecting: ["connected", "ended"],
  connected: ["reconnecting", "ended"],
  reconnecting: ["connected", "ended"],
  ended: [],
};

export function createCall({ id, caller, callee, video = false, now = Date.now(), ringMs = 45000 }) {
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(ringMs) || ringMs<=0 ||
      !Number.isSafeInteger(now+ringMs) || typeof video!=="boolean" ||
      ![id,caller,callee].every(v=>typeof v==="string" && v.length) || caller === callee) throw new Error("invalid_call");
  return {
    id, caller, callee, video,
    state: "inviting",
    createdAt: now,
    stateSince: now,
    ringDeadline: now + ringMs,
    endReason: null,
  };
}

export function transition(call, next, { now = Date.now(), reason = null } = {}) {
  if (call.state === "ended") return call; // idempotent hang-up
  if (!Number.isSafeInteger(now) || now < call.createdAt) throw new Error("invalid_time");
  if (!TRANSITIONS[call.state].includes(next)) {
    throw new Error(`invalid_transition:${call.state}->${next}`);
  }
  if (next !== "ended" && now >= call.ringDeadline &&
      (call.state === "inviting" || call.state === "ringing")) return expireIfRinging(call,now);
  return {
    ...call,
    state: next,
    stateSince: now,
    endedAt: next === "ended" ? now : (call.endedAt ?? null),
    endReason: next === "ended" ? reason ?? "hangup" : call.endReason,
  };
}

export function expireIfRinging(call, now = Date.now()) {
  if ((call.state === "inviting" || call.state === "ringing") && now >= call.ringDeadline) {
    return { ...call, state: "ended", stateSince: now, endedAt: now, endReason: "timeout" };
  }
  return call;
}

// REV-03 stale-state expiry. Ringing already times out above, but
// accepted/connecting/reconnecting calls previously never expired:
// a callee who accepted and vanished (or a reconnect that never
// recovered) kept both parties "busy" and the call+signal queue in
// memory forever. Connected calls get a generous 4h ceiling so
// abandoned state is always reclaimed; clients may simply re-call.
export const CALL_STALE_MS = {
  accepted: 120_000, connecting: 120_000,
  reconnecting: 120_000, connected: 4 * 3600_000,
};
export function expireIfStale(call, now = Date.now()) {
  const ringing = expireIfRinging(call, now);
  if (ringing !== call || call.state === "ended") return ringing;
  const limit = CALL_STALE_MS[call.state];
  const since = call.stateSince ?? call.createdAt;
  if (limit && now - since >= limit)
    return { ...call, state: "ended", stateSince: now,
      endedAt: now, endReason: "timeout" };
  return call;
}

// --- B03/B04 session-bound signalling service (pure machine above) ---
// Authenticated invite/accept/decline/cancel/end with block, busy,
// revocation and ring-timeout rules. No media, SDP, ICE or relay
// credentials pass through here; WebRTC waits for infrastructure.
import { randomUUID as callUuid } from "node:crypto";
import { NetworkFailure as CallFailure } from "./delivery.mjs";
const callUuidOk = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const callCheck = (c, code = "invalid_request") => {
  if (!c) throw new CallFailure(code);
};
const callOne = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];

export function callService(database, resolve, clock = Date.now) {
  const calls = new Map(); // id -> {...call, callerDevice, calleeDevice}
  const inviteLog = new Map(); // accountId -> [timestamps] (C-F6)
  const signals = new Map(); // call id -> [{seq,from,kind,payload,at}]
  const view = (call) => ({
    id: call.id, caller: call.caller, callee: call.callee,
    video: call.video, state: call.state, endReason: call.endReason,
  });
  // Advance deadlines on all paths, including when neither user polls.
  function sweep() {
    const now = clock();
    let removed = 0;
    for (const [id, current] of calls) {
      const call = expireIfStale(current, now);
      // REV-02 retention: ended calls (and their signal queues) are
      // kept 5 minutes after they ended, not after the ring
      // deadline, so long connected calls cannot linger and short
      // ones still allow idempotent hang-up/state reads.
      const endedAt = call.state === "ended"
        ? (call.endedAt ?? call.ringDeadline) : null;
      if (call.state === "ended" && now > endedAt + 300_000) {
        calls.delete(id); signals.delete(id); removed++;
      } else if (current !== call) calls.set(id, call);
    }
    return removed;
  }
  const busy = accountId => [...calls.values()].some(c =>
    c.state !== "ended" && (c.caller === accountId || c.callee === accountId));

  const permitted = (db, a, b) => callOne(db,
    `SELECT 1 FROM orbit_friends WHERE ((a=$1 AND b=$2) OR (a=$2 AND b=$1))
       AND NOT EXISTS (SELECT 1 FROM orbit_blocks WHERE
         (actor=$1 AND target=$2) OR (actor=$2 AND target=$1))`, [a, b]);

  async function currentCall(db, id) {
    const before = calls.get(id);
    if (!before || before.state === "ended") return before;
    const allowed = await permitted(db, before.caller, before.callee);
    // Another request can cancel, accept or disconnect during the SQL read.
    const latest = calls.get(id);
    if (!latest) return;
    const now = clock();
    const call = allowed ? expireIfStale(latest, now) :
      transition(latest, "ended", { now, reason: "disconnected" });
    calls.set(id, call);
    return call;
  }

  async function incoming(access) {
    return database.transaction(async db => {
      const principal = await resolve(db, access);
      sweep();
      const pending = [...calls.values()].find(c =>
        c.callee === principal.accountId && c.state === "ringing");
      const call = pending && await currentCall(db, pending.id);
      return { call: call?.state === "ringing" ? view(call) : null };
    });
  }

  async function invite(access, data) {
    callCheck(data && callUuidOk(data.callee) &&
      (data.video === undefined || typeof data.video === "boolean"));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      callCheck(data.callee !== principal.accountId);
      callCheck(await permitted(db, principal.accountId, data.callee), "unavailable");
      sweep();
      // C-F6: per-account invite rate (10/min) so invite/cancel
      // loops cannot fill the global table or harass callees;
      // ended-retained calls no longer count toward the global cap.
      const nowMs = clock();
      const recent = (inviteLog.get(principal.accountId) ?? [])
        .filter(t => nowMs - t < 60000);
      callCheck(recent.length < 10, "rate_limited");
      recent.push(nowMs);
      inviteLog.set(principal.accountId, recent);
      if (inviteLog.size > 10000)
        for (const [k, v] of inviteLog)
          if (!v.some(t => nowMs - t < 60000)) inviteLog.delete(k);
      const live = [...calls.values()].filter(c => c.state !== "ended").length;
      callCheck(live < 10000, "rate_limited");
      // Recheck busy synchronously with the map write below: no await
      // between this check and calls.set, so concurrent invites
      // cannot both pass.
      callCheck(!busy(principal.accountId) && !busy(data.callee), "unavailable");
      let call = createCall({
        id: callUuid(), caller: principal.accountId, callee: data.callee,
        video: data.video ?? false, now: clock(),
      });
      call = transition(call, "ringing", { now: clock() });
      calls.set(call.id, { ...call, callerDevice: principal.deviceId });
      return view(call);
    });
  }

  async function act(access, data, work) {
    callCheck(data && callUuidOk(data.id));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      let call = calls.get(data.id);
      callCheck(call, "unavailable");
      callCheck([call.caller, call.callee].includes(principal.accountId),
        "unavailable");
      // C-F5: bind actions to the call's devices, not just the
      // account. Caller acts only from callerDevice. Callee may
      // ring/accept/decline from any own device (that device
      // becomes calleeDevice on accept); after accept, callee
      // actions (signal/poll/hangup/state/reconnect) require it.
      // SDP/ICE therefore never reach the account's other devices.
      if (principal.accountId === call.caller)
        callCheck(principal.deviceId === call.callerDevice, "unavailable");
      else if (call.calleeDevice)
        callCheck(principal.deviceId === call.calleeDevice, "unavailable");
      call = await currentCall(db, data.id);
      callCheck(call, "unavailable");
      if (call.state === "ended") signals.delete(call.id);
      return work(principal, call);
    });
  }

  const accept = (access, data) => act(access, data, (principal, call) => {
    callCheck(principal.accountId === call.callee, "unavailable");
    callCheck(call.state === "ringing", "unavailable");
    // Video requires explicit callee consent; default camera off.
    if (call.video) callCheck(data.cameraConsent === true);
    let next = transition(call, "accepted", { now: clock() });
    next = { ...next, calleeDevice: principal.deviceId };
    calls.set(call.id, next);
    return view(next);
  });

  const end = (reason) => (access, data) => act(access, data, (principal, call) => {
    if (call.state === "ended") return view(call); // idempotent
    if (reason === "declined" || reason === "cancelled") {
      callCheck(call.state === "ringing" && principal.accountId ===
        (reason === "declined" ? call.callee : call.caller), "unavailable");
    }
    const next = transition(call, "ended", { now: clock(), reason });
    calls.set(call.id, next);
    // C-F5: signal queue (SDP/ICE incl. IP candidates) is deleted
    // at end, not re-readable through the retention window.
    signals.delete(call.id);
    return view(next);
  });

  const state = (access, data) => act(access, data, (principal, call) =>
    view(call));

  // Device revocation/logout ends that device's live calls.
  function disconnect(accountId, deviceId) {
    for (const call of calls.values()) {
      if (call.state === "ended") continue;
      if ((call.caller === accountId && call.callerDevice === deviceId) ||
          (call.callee === accountId && call.calleeDevice === deviceId)) {
        calls.set(call.id, transition(call, "ended",
          { now: clock(), reason: "disconnected" }));
        signals.delete(call.id);
      }
    }
  }

  // MB19 WebRTC signalling exchange. Opaque SDP/ICE payloads,
  // parties only, bounded queue. Signalling only: no media, NAT
  // traversal or TURN relay is exercised or claimed here.
  const signal = (access, data) => act(access, data, (principal, call) => {
    callCheck(["offer","answer","ice"].includes(data.kind) &&
      typeof data.payload === "string" && data.payload.length >= 1 &&
      data.payload.length <= 16384 && /^[A-Za-z0-9_-]+$/.test(data.payload));
    callCheck(["accepted","connecting","connected","reconnecting"]
      .includes(call.state), "unavailable");
    if (data.kind === "offer")
      callCheck(principal.accountId === call.caller, "unavailable");
    if (data.kind === "answer")
      callCheck(principal.accountId === call.callee, "unavailable");
    const queue = signals.get(call.id) ?? [];
    // REV-02 per-sender quota: neither party can fill the whole
    // queue (200 x 16 KiB) and starve the other's ICE candidates.
    callCheck(queue.length < 200 &&
      queue.filter(s => s.from === principal.accountId).length < 100,
      "rate_limited");
    // REV-03: offer/answer are one-shot negotiation messages (no
    // renegotiation in this protocol); cap each kind at 4 per call
    // so SDP floods cannot consume the ICE queue quota.
    if (data.kind !== "ice")
      callCheck(queue.filter(s => s.kind === data.kind).length < 4,
        "rate_limited");
    const entry = { seq: queue.length + 1, from: principal.accountId,
      kind: data.kind, payload: data.payload, at: clock() };
    queue.push(entry);
    signals.set(call.id, queue);
    let next = call;
    if (data.kind === "offer" && call.state === "accepted")
      next = transition(call, "connecting", { now: clock() });
    if (data.kind === "answer" && call.state === "connecting")
      next = transition(call, "connected", { now: clock() });
    if (next !== call) calls.set(call.id, next);
    return { seq: entry.seq, state: next.state };
  });

  const signalPoll = (access, data) => act(access, data, (principal, call) => {
    const after = data.after ?? 0;
    callCheck(Number.isInteger(after) && after >= 0);
    const queue = (signals.get(call.id) ?? [])
      .filter(s => s.seq > after && s.from !== principal.accountId);
    const page = queue.slice(0, 50);
    // next is the last RETURNED seq; using the queue tail would
    // silently skip signals 51+ for the polling party.
    return { signals: page,
      next: page.at(-1)?.seq ?? after, state: call.state };
  });

  const reconnect = (access, data) => act(access, data, (principal, call) => {
    callCheck(["connected","reconnecting"].includes(call.state), "unavailable");
    const next = transition(call,
      call.state === "connected" ? "reconnecting" : "connected",
      { now: clock() });
    calls.set(call.id, next);
    return view(next);
  });

  return {
    invite, incoming, accept, state, disconnect, sweep,
    decline: end("declined"), cancel: end("cancelled"), hangup: end("hangup"),
    signal, signalPoll, reconnect,
  };
}
