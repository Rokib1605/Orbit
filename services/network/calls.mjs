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

// Absolute call lifetime: max ring (below) + connected ceiling
// (CALL_STALE_MS), enforced in transition()/expireIfStale().
export const CALL_MAX_LIFETIME_MS = 300_000 + 4 * 3600_000;

const checkCallArgs = (v) => {
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw new Error("invalid_call");
};
// B50-C: snapshot a call record exactly once (spread reads each
// field once, extras like callerDevice preserved); shapeless or
// throwing records are the pinned invalid_call, and the stamps
// validated are the stamps retained.
const snapshotCall = (call) => {
  checkCallArgs(call);
  try { return { ...call }; }
  catch { throw new Error("invalid_call"); }
};

// REV-17 adversarial: ringMs was any positive safe integer, so
// a caller could ring (and hold both parties busy / retain the
// call state) effectively forever, bypassing the ring timeout
// the stale-state expiry above relies on. Cap at 5 minutes;
// the service path uses the 45 s default.
export function createCall(args) {
  // B50-C: snapshot fields exactly once; shapeless/throwing
  // input is the pinned invalid_call, never a raw TypeError.
  let id, caller, callee, video, now, ringMs;
  try {
    checkCallArgs(args);
    id = args.id; caller = args.caller; callee = args.callee;
    // B54-C: read each field exactly once (the undefined-check
    // + value form read a flipping getter twice).
    video = args.video; if (video === undefined) video = false;
    now = args.now; if (now === undefined) now = Date.now();
    ringMs = args.ringMs; if (ringMs === undefined) ringMs = 45000;
  } catch { throw new Error("invalid_call"); }
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(ringMs) ||
      ringMs<=0 || ringMs>300_000 ||
      !Number.isSafeInteger(now+ringMs) || typeof video!=="boolean" ||
      // B23-B AS3: ids were unbounded retained strings.
      ![id,caller,callee].every(v=>typeof v==="string" && v.length>=1 && v.length<=128) || caller === callee) throw new Error("invalid_call");
  return {
    id, caller, callee, video,
    state: "inviting",
    createdAt: now,
    stateSince: now,
    ringDeadline: now + ringMs,
    endReason: null,
  };
}

// B35-C BE6: a known state with shapeless stamps (NaN/string
// createdAt, a present-but-shapeless stateSince, a ringing
// call with no safe ringDeadline) matched no deadline
// comparison, so expiry never fired and forward transitions
// moved the broken record on -- both parties busy forever
// (AV3 covered unknown states only). stateSince may be absent
// (expireIfStale falls back to createdAt); if present it must
// be a safe integer like every other stamp.
const stampsOk = (call) =>
  Number.isSafeInteger(call.createdAt) &&
  (call.stateSince === undefined ||
    Number.isSafeInteger(call.stateSince)) &&
  !((call.state === "inviting" || call.state === "ringing") &&
    !Number.isSafeInteger(call.ringDeadline));
const saneStamp = (...values) =>
  values.find((v) => Number.isSafeInteger(v)) ?? 0;

export function transition(call, next, options = {}) {
  const snap = snapshotCall(call);
  let now, reason;
  try {
    now = options?.now; if (now === undefined) now = Date.now();
    reason = options?.reason; if (reason === undefined) reason = null;
  } catch { now = NaN; reason = null; }
  if (snap.state === "ended") return call; // idempotent hang-up
  // REV-19 adversarial: a future-dated createdAt (clock stepped
  // forward at invite, then corrected) made every deadline
  // comparison negative, so the call never expired, and this
  // invalid_time throw also blocked hangup/disconnect/block
  // endings — both parties busy indefinitely (verified). Ending
  // a call must always be possible; only forward transitions
  // require a sane clock.
  if (next !== "ended" &&
      (!Number.isSafeInteger(now) || !stampsOk(snap) ||
        now < snap.createdAt))
    throw new Error("invalid_time");
  // A broken clock must not block ending either; stamp the end
  // at the last sane state time so retention still reclaims it.
  if (!Number.isSafeInteger(now))
    now = saneStamp(snap.stateSince, snap.createdAt);
  // B23-B AS3: reason was an unbounded retained string, and a
  // bogus/prototype state name ("__proto__") resolved through
  // Object.prototype and crashed with a TypeError, blocking
  // even hangup. Bound the reason; unknown states are an
  // invalid transition, never a crash.
  if (reason !== null && (typeof reason !== "string" ||
      reason.length < 1 || reason.length > 64))
    throw new Error("invalid_call");
  if (!Object.hasOwn(TRANSITIONS, snap.state) ||
      !TRANSITIONS[snap.state].includes(next)) {
    // BE6: a Symbol state/next crashed the message template
    // itself; refuse cleanly like any bogus state (AS3).
    throw new Error("invalid_transition:" +
      (typeof snap.state === "string" ? snap.state : "invalid") +
      "->" + (typeof next === "string" ? next : "invalid"));
  }
  if (next !== "ended" && now >= snap.ringDeadline &&
      (snap.state === "inviting" || snap.state === "ringing")) return expireIfRinging(snap,now);
  // REV-18 adversarial: the stale limits below are per-state,
  // so toggling connected <-> reconnecting reset stateSince
  // forever (verified still connected after ~6.6 h of 119 s
  // toggles; either party can drive reconnect alone), holding
  // both parties busy and retaining the signal queue past the
  // 4 h connected ceiling. An absolute lifetime from creation
  // (max ring + connected ceiling) cannot be reset.
  if (next !== "ended" && now - snap.createdAt >= CALL_MAX_LIFETIME_MS)
    return { ...snap, state: "ended", stateSince: now,
      endedAt: now, endReason: "timeout" };
  return {
    ...snap,
    state: next,
    stateSince: now,
    endedAt: next === "ended" ? now : (snap.endedAt ?? null),
    endReason: next === "ended" ? reason ?? "hangup" : snap.endReason,
  };
}

export function expireIfRinging(call, now = Date.now()) {
  const snap = snapshotCall(call);
  // B26-B AV3: an unknown state matched no expiry arm and was
  // returned unchanged until the absolute lifetime, so sweep
  // never reclaimed it. Unknown state is a broken record: end
  // it now, like the broken-clock arms below.
  if (!Object.hasOwn(TRANSITIONS, snap.state) ||
      (snap.state !== "ended" && !stampsOk(snap))) {
    const at = saneStamp(snap.stateSince, snap.createdAt,
      snap.ringDeadline, now);
    return { ...snap, state: "ended", stateSince: at,
      endedAt: at, endReason: "timeout" };
  }
  // REV-18 adversarial: a non-integer now (NaN from a broken
  // clock) made every deadline comparison false, so ringing
  // and stale calls never expired. Fail closed like
  // transition()'s invalid_time, by ending the snap.
  if (!Number.isSafeInteger(now) && snap.state !== "ended")
    return { ...snap, state: "ended", stateSince: snap.stateSince,
      endedAt: snap.ringDeadline, endReason: "timeout" };
  // REV-19 adversarial: future-dated createdAt (see transition)
  // — now - createdAt is negative, so ring/stale/lifetime
  // deadlines never fired. Fail closed and end the snap.
  if (snap.state !== "ended" && now < snap.createdAt)
    return { ...snap, state: "ended", stateSince: now,
      endedAt: now, endReason: "timeout" };
  if ((snap.state === "inviting" || snap.state === "ringing") && now >= snap.ringDeadline) {
    return { ...snap, state: "ended", stateSince: now, endedAt: now, endReason: "timeout" };
  }
  return call;
}

// REV-03 stale-state expiry. Ringing already times out above, but
// accepted/connecting/reconnecting calls previously never expired:
// a callee who accepted and vanished (or a reconnect that never
// recovered) kept both parties "busy" and the call+signal queue in
// memory forever. Connected calls get a generous 4h ceiling so
// abandoned state is always reclaimed; clients may simply re-call.
// REV-18 adversarial: this exported table was mutable, so any
// importer could set CALL_STALE_MS.connected = Infinity (or
// delete a state) and disable stale expiry process-wide
// (verified). Freeze it; the limits are policy, not config.
export const CALL_STALE_MS = Object.freeze({
  accepted: 120_000, connecting: 120_000,
  reconnecting: 120_000, connected: 4 * 3600_000,
});
export function expireIfStale(call, now = Date.now()) {
  const snap = snapshotCall(call);
  const ringing = expireIfRinging(snap, now);
  if (ringing !== snap) return ringing;
  if (snap.state === "ended") return call;
  if (now - snap.createdAt >= CALL_MAX_LIFETIME_MS)
    return { ...snap, state: "ended", stateSince: now,
      endedAt: now, endReason: "timeout" };
  const limit = CALL_STALE_MS[snap.state];
  const since = snap.stateSince ?? snap.createdAt;
  if (limit && now - since >= limit)
    return { ...snap, state: "ended", stateSince: now,
      endedAt: now, endReason: "timeout" };
  return call;
}

// --- B03/B04 session-bound signalling service (pure machine above) ---
// Authenticated invite/accept/decline/cancel/end with block, busy,
// revocation and ring-timeout rules. No media, SDP, ICE or relay
// credentials pass through here; WebRTC waits for infrastructure.
// B91-C restart honesty: call state (calls/signals/inviteLog/
// turnMints below) is in-memory only. A process restart loses
// every live call: state reads unavailable, nothing rings, busy
// clears, and clients must simply re-call. No durability or
// recovery is faked; durable call state is future work.
import { randomUUID as callUuid } from "node:crypto";
import { NetworkFailure as CallFailure } from "./delivery.mjs";
import { validateSignalPayload, turnConfigContract,
  validateIceServers } from "./webrtc-signaling.mjs";
const callUuidOk = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const callCheck = (c, code = "invalid_request") => {
  if (!c) throw new CallFailure(code);
};
const callOne = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];

// B40-C: signalHardening exact-true only (entrypoint threads
// flags.enabled("b37_webrtc_hardening") via sessions(); default
// OFF everywhere, staging synthetic-ack only, production forced
// off in flags.mjs). On: every offer/answer/ice payload must pass
// webrtc-signaling validateSignalPayload before enqueue -- DTLS-
// SRTP SDP only, no SDES/URL lines, private/loopback host
// candidates and private raddr refused (allowPrivateHost is
// deliberately not threaded: no env/config path re-enables LAN
// relay). Off (incl. truthy non-true): today's opaque relay,
// byte-identical.
// B43-C: TURN credential minting wired behind call-party
// authorization + rate limiting (the turn.mjs documented
// contract), gated by the same b37_webrtc_hardening flag:
// turn = { enabled, mode, urls, secret, ttlSeconds?,
// relayRequired? } where the entrypoint passes enabled =
// flags.enabled("b37_webrtc_hardening") && flags.enabled("b03")
// (default OFF everywhere, staging synthetic-ack only,
// production forced off in flags.mjs), mode = config.mode, and
// urls/secret are the integrator-injected coturn deployment
// config (server.mjs has none yet and passes nulls, so enabling
// the flag alone mints nothing). Config is snapshotted once at
// construction (urls copied+frozen, secret/ttl copied): mutating
// the injected object afterwards cannot retarget minting to a
// different relay/secret. Only lab/staging modes mint, even if
// handed in directly. Relay-required by default (stun-only
// fails closed); relayRequired exact-false is the only opt-out
// and no env/config/client path sets it. Minting additionally
// requires an accepted-or-later call (callee consent first:
// no relay credentials for ringing/ended calls), party+device
// binding via act(), and a per-call per-party cap below; the
// rpc layer adds its own per-identity limit. No coturn
// deployment, NAT traversal or media is claimed.
export function callService(database, resolve, clock = Date.now,
  options = {}) {
  // B50-C: snapshot options once; unreadable wiring keeps
  // hardening/TURN OFF (fail closed), never a construction
  // crash. database.transaction/resolve/clock are pinned at
  // construction; shapeless wiring fails ops closed
  // unavailable instead of crashing raw (push-tokens parity).
  let signalHardening = false, turn = null;
  try {
    // B61-C: array/function options carrying turn/hardening
    // wired TURN minting; shapeless options keep both OFF.
    if (!options || typeof options !== "object" ||
        Array.isArray(options)) throw new Error("options");
    signalHardening = options.signalHardening;
    const turnOpt = options.turn;
    turn = turnOpt === undefined ? null : turnOpt;
  } catch { signalHardening = false; turn = null; }
  const hardening = signalHardening === true;
  let transactionFn = null;
  try {
    // B61-C: array database pinned its transaction
    // (function database was already shapeless here).
    transactionFn = database && typeof database === "object" &&
        !Array.isArray(database)
      ? database.transaction : null;
  } catch { transactionFn = null; }
  if (typeof transactionFn === "function")
    // B52-C: intrinsic bind (B51-C provider parity) -- the
    // transaction fn's own bind must not substitute another fn
    // or crash construction by throwing.
    transactionFn = Function.prototype.bind.call(transactionFn, database);  else transactionFn = null;
  const resolveFn = typeof resolve === "function" ? resolve : null;
  const clockFn = typeof clock === "function" ? clock : null;
  const tick = () => {
    let at;
    try { at = clockFn(); } catch { callCheck(false, "unavailable"); }
    callCheck(Number.isSafeInteger(at), "unavailable");
    return at;
  };
  // Disconnect must still end calls under a broken clock:
  // transition() stamps the end at the last sane state time.
  const tickOrNaN = () => {
    try { const at = clockFn(); return Number.isSafeInteger(at) ? at : NaN; }
    catch { return NaN; }
  };
  const transact = (fn) => {
    callCheck(transactionFn !== null, "unavailable");
    return transactionFn(fn);
  };
  // Principal snapshotted once + shape-checked; a flipping
  // accountId/deviceId cannot bind party/device checks to one
  // identity and create/act as another.
  const resolvePrincipal = async (db, access) => {
    callCheck(resolveFn !== null, "unavailable");
    const raw = await resolveFn(db, access);
    let principal;
    try {
      // B61-C: array/function principal bound the caller.
      principal = raw && typeof raw === "object" &&
          !Array.isArray(raw)
        ? { accountId: raw.accountId, deviceId: raw.deviceId }
        : { accountId: null, deviceId: null };
    } catch { callCheck(false, "unavailable"); }
    callCheck([principal.accountId, principal.deviceId].every((v) =>
      typeof v === "string" && v.length >= 1 && v.length <= 128),
      "unavailable");
    return principal;
  };
  // B44-A adversarial: each config field was read more than
  // once (Array.isArray(urls) then [...urls]; typeof secret
  // then secret), so a getter flipping urls/secret between
  // reads retargeted minting to a relay/secret the shape
  // check never saw, and a throwing getter crashed wiring.
  // Snapshot every field exactly once; unreadable wiring
  // fails closed (no minting), never a construction crash.
  let turnConfig = null;
  try {
    // B61-C: array/function turn config minted credentials.
    const plainTurn = turn && typeof turn === "object" &&
      !Array.isArray(turn) ? turn : null;
    const enabled = plainTurn?.enabled, mode = plainTurn?.mode;
    const urls = plainTurn?.urls, secret = plainTurn?.secret;
    const ttlSeconds = plainTurn?.ttlSeconds;
    const relayRequired = plainTurn?.relayRequired;
    if (enabled === true && (mode === "lab" || mode === "staging"))
      turnConfig = Object.freeze({
        urls: Array.isArray(urls) ? Object.freeze([...urls]) : null,
        secret: typeof secret === "string" ? secret : null,
        ttlSeconds: ttlSeconds === undefined ? 600 : ttlSeconds,
        relayRequired: relayRequired !== false,
      });
  } catch { turnConfig = null; }
  const turnMints = new Map(); // call id -> Map(accountId -> count)
  const calls = new Map(); // id -> {...call, callerDevice, calleeDevice}
  const inviteLog = new Map(); // accountId -> [timestamps] (C-F6)
  const signals = new Map(); // call id -> [{seq,from,kind,payload,at}]
  const view = (call) => ({
    id: call.id, caller: call.caller, callee: call.callee,
    video: call.video, state: call.state, endReason: call.endReason,
  });
  // Advance deadlines on all paths, including when neither user polls.
  function sweep() {
    const now = tick();
    let removed = 0;
    for (const [id, current] of calls) {
      const call = expireIfStale(current, now);
      // REV-02 retention: ended calls (and their signal queues) are
      // kept 5 minutes after they ended, not after the ring
      // deadline, so long connected calls cannot linger and short
      // ones still allow idempotent hang-up/state reads.
      const endedAt = call.state === "ended"
        ? (call.endedAt ?? call.ringDeadline) : null;
      // REV-20 adversarial: REV-19 handled a future-dated
      // createdAt, but a call ENDED while the clock was stepped
      // forward stamps a future endedAt; after correction the
      // retention comparison stays negative and the ended call
      // + signal queue are retained indefinitely (verified
      // sweep removed 0, state still readable). A retention
      // stamp further in the future than the whole retention
      // window is a broken clock: reclaim, fail closed.
      if (call.state === "ended" &&
          (now > endedAt + 300_000 || endedAt - now > 300_000)) {
        calls.delete(id); signals.delete(id); turnMints.delete(id);
        removed++;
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
    const now = tick();
    const call = allowed ? expireIfStale(latest, now) :
      transition(latest, "ended", { now, reason: "disconnected" });
    calls.set(id, call);
    return call;
  }

  async function incoming(access) {
    return transact(async db => {
      const principal = await resolvePrincipal(db, access);
      sweep();
      const pending = [...calls.values()].find(c =>
        c.callee === principal.accountId && c.state === "ringing");
      const call = pending && await currentCall(db, pending.id);
      return { call: call?.state === "ringing" ? view(call) : null };
    });
  }

  async function invite(access, data) {
    // B44-A: callee was re-read after the friend/block and
    // busy checks, so a getter flipping it at creation rang a
    // stranger the checks never saw. Snapshot once.
    let callee, video;
    try {
      // B61-C: array/function data carrying callee rang it.
      if (data && typeof data === "object" && !Array.isArray(data)) {
        callee = data.callee; video = data.video;
      }
    } catch { callCheck(false); }
    callCheck(callUuidOk(callee) &&
      (video === undefined || typeof video === "boolean"));
    return transact(async (db) => {
      const principal = await resolvePrincipal(db, access);
      callCheck(callee !== principal.accountId);
      // B91-C: block/friendship loss mid-call was only enforced
      // when a party next acted on THAT call (act/incoming via
      // currentCall). A party who blocked (or was blocked) and
      // simply tried to call someone else stayed busy until
      // ring/stale expiry -- up to the 4 h connected ceiling.
      // Revalidate live calls involving the caller first (own
      // calls, before the new-pair check), then, once the new
      // pair is permitted, live calls involving the callee.
      // currentCall ends any no-longer-permitted or stale call.
      const revalidate = async (accountId) => {
        for (const c of [...calls.values()])
          if (c.state !== "ended" &&
              (c.caller === accountId || c.callee === accountId))
            await currentCall(db, c.id);
      };
      await revalidate(principal.accountId);
      callCheck(await permitted(db, principal.accountId, callee), "unavailable");
      await revalidate(callee);
      sweep();
      // B91-C: invite was the one non-idempotent lifecycle op
      // (accept/hangup/signal-offer already replay). A lost
      // invite response left the caller with no call id --
      // incoming() is callee-only -- and every retry failed
      // busy/unavailable. An exact retry (same caller device,
      // same callee, same video) returns the live call and
      // burns no rate allowance; the caller's other device or
      // a different video intent stays busy/unavailable. The
      // revalidation above already ended a blocked/stale call,
      // so a returned call is permitted and live. Synchronous
      // with the busy check + calls.set below.
      const existing = [...calls.values()].find(c =>
        c.state !== "ended" && c.caller === principal.accountId &&
        c.callee === callee &&
        c.callerDevice === principal.deviceId &&
        (video ?? false) === c.video);
      if (existing) return view(existing);
      // C-F6: per-account invite rate (10/min) so invite/cancel
      // loops cannot fill the global table or harass callees;
      // ended-retained calls no longer count toward the global cap.
      const nowMs = tick();
      // REV-20 adversarial: invite timestamps recorded while
      // the clock was stepped forward stay "recent" forever
      // after correction (nowMs - t negative < 60000), so 10
      // invites permanently rate-limit the account (verified).
      // Future-dated entries are a broken clock, not a rate.
      const recent = (inviteLog.get(principal.accountId) ?? [])
        .filter(t => t <= nowMs && nowMs - t < 60000);
      callCheck(recent.length < 10, "rate_limited");
      if (inviteLog.size > 10000)
        for (const [k, v] of inviteLog)
          if (!v.some(t => t <= nowMs && nowMs - t < 60000))
            inviteLog.delete(k);
      const live = [...calls.values()].filter(c => c.state !== "ended").length;
      callCheck(live < 10000, "rate_limited");
      // Recheck busy synchronously with the map write below: no await
      // between this check and calls.set, so concurrent invites
      // cannot both pass.
      callCheck(!busy(principal.accountId) && !busy(callee), "unavailable");
      // B3-B: record the invite only once it will actually ring.
      // Recording before the busy/live-cap checks burned the
      // 10/min allowance on invites that never rang (10 busy
      // retries rate-limited the caller after hangup, verified).
      // This segment is synchronous with calls.set below, so
      // concurrent invites cannot both slip past the count.
      recent.push(nowMs);
      inviteLog.set(principal.accountId, recent);
      let call = createCall({
        id: callUuid(), caller: principal.accountId, callee,
        video: video ?? false, now: tick(),
      });
      call = transition(call, "ringing", { now: tick() });
      calls.set(call.id, { ...call, callerDevice: principal.deviceId });
      return view(call);
    });
  }

  // B91-C: stateRead lets the callee's non-accepting devices
  // read state only (answered-elsewhere arbitration below);
  // every action op keeps full device binding.
  async function act(access, data, work, stateRead = false) {
    // B44-A: data.id was re-read for the party/device check,
    // the currentCall reload and the identity re-check, so a
    // getter flipping it mid-act ran work (hangup, signal,
    // TURN mint) on another pair's call the authorization
    // never saw; kind/payload/cameraConsent/after were likewise
    // re-read after validation (a payload flipping after
    // hardening validation enqueued the unvalidated payload).
    // Snapshot every field work may read, exactly once.
    let snap;
    try {
      // B61-C: array/function data carrying id acted on it.
      const plainData = data && typeof data === "object" &&
        !Array.isArray(data) ? data : null;
      snap = { id: plainData?.id,
        cameraConsent: plainData?.cameraConsent,
        kind: plainData?.kind, payload: plainData?.payload,
        after: plainData?.after,
        reconnecting: plainData?.reconnecting };
    } catch { callCheck(false); }
    callCheck(callUuidOk(snap.id));
    return transact(async (db) => {
      const principal = await resolvePrincipal(db, access);
      // B3-B: the device-binding check and the work below must
      // run against the SAME call object that is still current
      // after the currentCall() await. Previously both callee
      // devices could accept concurrently (each checked before
      // calleeDevice was set, each worked on its stale ringing
      // snapshot; the second overwrote calleeDevice), and an
      // accept racing a hangup resurrected the ended call --
      // verified with concurrent transactions (a real pg pool;
      // embedded PGlite serializes and masks it). Loop: re-read
      // and re-check binding whenever the map entry changed
      // under us. The final identity check and work() run in
      // one synchronous segment (every work fn is sync), so no
      // concurrent act can interleave between them.
      for (let attempt = 0; attempt < 4; attempt++) {
        let call = calls.get(snap.id);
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
        else if (call.calleeDevice && !stateRead)
          callCheck(principal.deviceId === call.calleeDevice, "unavailable");
        call = await currentCall(db, snap.id);
        callCheck(call, "unavailable");
        if (calls.get(snap.id) !== call) continue; // changed: re-validate
        if (call.state === "ended") {
          signals.delete(call.id); turnMints.delete(call.id);
        }
        return work(principal, call, snap);
      }
      callCheck(false, "unavailable");
    });
  }

  const accept = (access, data) => act(access, data,
    (principal, call, snap) => {
    callCheck(principal.accountId === call.callee, "unavailable");
    // Video requires explicit callee consent; default camera off.
    if (call.video) callCheck(snap.cameraConsent === true);
    // B15-B AK5: accept was not desired-state -- an exact
    // lost-response retry failed unavailable although this
    // device had already accepted, indistinguishable from a
    // lost/ended call (hangup/decline/cancel already replay
    // via the ended return). act() binds callee actions to
    // calleeDevice once set, so a replay here can only come
    // from the accepting device; return the live view
    // unchanged. Ended calls still fail below.
    if (["accepted", "connecting", "connected", "reconnecting"]
        .includes(call.state)) return view(call);
    callCheck(call.state === "ringing", "unavailable");
    let next = transition(call, "accepted", { now: tick() });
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
    const next = transition(call, "ended", { now: tick(), reason });
    calls.set(call.id, next);
    // C-F5: signal queue (SDP/ICE incl. IP candidates) is deleted
    // at end, not re-readable through the retention window.
    signals.delete(call.id); turnMints.delete(call.id);
    return view(next);
  });

  // B91-C multi-device arbitration: first-accept wins, and the
  // callee devices that rang but lost must be able to learn
  // that -- previously state() from them failed unavailable,
  // indistinguishable from cancel/decline/timeout/block, even
  // after the call later ended. Read-only: a losing device
  // sees a synthetic ended/answered_elsewhere while the call
  // is live (no live-state leak) and the real ended view once
  // it ends. Accept/decline/hangup/signal/poll/reconnect/TURN
  // from that device stay unavailable (device binding intact),
  // and the caller's other devices never rang, so they keep
  // no visibility at all.
  const state = (access, data) => act(access, data, (principal, call) => {
    if (principal.accountId === call.callee && call.calleeDevice &&
        principal.deviceId !== call.calleeDevice &&
        call.state !== "ended")
      return { ...view(call), state: "ended",
        endReason: "answered_elsewhere" };
    return view(call);
  }, true);

  // Device revocation/logout ends that device's live calls.
  function disconnect(accountId, deviceId) {
    for (const call of calls.values()) {
      if (call.state === "ended") continue;
      if ((call.caller === accountId && call.callerDevice === deviceId) ||
          (call.callee === accountId && call.calleeDevice === deviceId)) {
        calls.set(call.id, transition(call, "ended",
          { now: tickOrNaN(), reason: "disconnected" }));
        signals.delete(call.id); turnMints.delete(call.id);
      }
    }
  }

  // MB19 WebRTC signalling exchange. Opaque SDP/ICE payloads,
  // parties only, bounded queue. Signalling only: no media, NAT
  // traversal or TURN relay is exercised or claimed here.
  const signal = (access, data) => act(access, data,
    (principal, call, data) => {
    callCheck(["offer","answer","ice"].includes(data.kind) &&
      typeof data.payload === "string" && data.payload.length >= 1 &&
      data.payload.length <= 16384 && /^[A-Za-z0-9_-]+$/.test(data.payload));
    callCheck(["accepted","connecting","connected","reconnecting"]
      .includes(call.state), "unavailable");
    if (data.kind === "offer")
      callCheck(principal.accountId === call.caller, "unavailable");
    if (data.kind === "answer")
      callCheck(principal.accountId === call.callee, "unavailable");
    // B40-C: validate before dedupe/quota/enqueue so a refused
    // payload burns no quota, advances no state and never
    // reaches the peer's poll. Role/state checks above run
    // first, so a non-party learns nothing from validation.
    const validated = hardening
      ? validateSignalPayload(data.kind, data.payload) : null;
    const queue = signals.get(call.id) ?? [];
    // B16-B AL5: offer/answer are one-shot (REV-03 below), but
    // an exact lost-response retry appended a second copy --
    // burning the 4-per-kind cap and re-delivering the SDP to
    // the peer with a new seq. An identical offer/answer from
    // the same party is that retry: return its original seq
    // and the current state, appending nothing. ICE is
    // deliberately excluded: identical ICE candidates append
    // per send (existing pagination contract).
    if (data.kind !== "ice") {
      const prior = queue.find(s2 => s2.from === principal.accountId &&
        s2.kind === data.kind && s2.payload === data.payload);
      if (prior) return { seq: prior.seq, state: call.state };
    }
    // B89-A (hardening only; opaque relay above/below is
    // byte-identical off-flag): cross-message signalling
    // binding. Previously an answer could precede any offer,
    // distinct second offer/answer SDPs (renegotiation / ICE
    // restart shapes) were enqueued while server state tracked
    // no renegotiation, ICE could carry a ufrag that is not
    // the sender's SDP ufrag, and trickle continued after
    // end-of-candidates.
    // Prior payloads were validated at enqueue under the same
    // construction-fixed flag, so revalidating them to derive
    // the binding is exact; refused payloads burn no quota.
    if (hardening) {
      const priorSdp = (kind) => {
        const e = queue.find((s2) => s2.kind === kind);
        return e ? validateSignalPayload(kind, e.payload).sdp : null;
      };
      const iceUfragOf = (summary) => summary.endOfCandidates
        ? summary.usernameFragment
        : summary.candidate.ufrag ?? summary.usernameFragment;
      if (data.kind === "offer") {
        // Exact retry already deduped above; any other second
        // offer is renegotiation this protocol does not track.
        callCheck(priorSdp("offer") === null);
        for (const e of queue.filter((s2) => s2.kind === "ice" &&
            s2.from === principal.accountId)) {
          const u = iceUfragOf(validateSignalPayload("ice", e.payload));
          callCheck(u === null || u === validated.sdp.iceUfrag);
        }
      } else if (data.kind === "answer") {
        const offerSdp = priorSdp("offer");
        callCheck(offerSdp !== null && priorSdp("answer") === null);
        // Note: answer fingerprint/ufrag equality with the
        // offer is NOT refused: the pinned B40-C fixture (and
        // loopback clients) use one synthetic identity both
        // sides; DTLS itself fails a real same-cert handshake.
        for (const e of queue.filter((s2) => s2.kind === "ice" &&
            s2.from === principal.accountId)) {
          const u = iceUfragOf(validateSignalPayload("ice", e.payload));
          callCheck(u === null || u === validated.sdp.iceUfrag);
        }
      } else {
        const ownSdp = priorSdp(principal.accountId === call.caller
          ? "offer" : "answer");
        const u = iceUfragOf(validated);
        callCheck(ownSdp === null || u === null ||
          u === ownSdp.iceUfrag);
        // Nothing trickles after this sender's end-of-candidates
        // (a duplicate EOC included).
        for (const e of queue.filter((s2) => s2.kind === "ice" &&
            s2.from === principal.accountId))
          callCheck(!validateSignalPayload("ice", e.payload)
            .endOfCandidates);
      }
    }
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
      kind: data.kind, payload: data.payload, at: tick() };
    queue.push(entry);
    signals.set(call.id, queue);
    let next = call;
    if (data.kind === "offer" && call.state === "accepted")
      next = transition(call, "connecting", { now: tick() });
    if (data.kind === "answer" && call.state === "connecting")
      next = transition(call, "connected", { now: tick() });
    if (next !== call) calls.set(call.id, next);
    return { seq: entry.seq, state: next.state };
  });

  const signalPoll = (access, data) => act(access, data,
    (principal, call, snap) => {
    const after = snap.after ?? 0;
    callCheck(Number.isInteger(after) && after >= 0);
    const all = signals.get(call.id) ?? [];
    const queue = all
      .filter(s => s.seq > after && s.from !== principal.accountId);
    // B20-B AP3: page entries were the internal queue objects,
    // so a caller mutating a returned signal rewrote the stored
    // SDP payload, seq cursor and sender in place. Hand out
    // copies; the queue stays private to the service.
    const page = queue.slice(0, 50).map((s) => ({ ...s }));
    // next is the last RETURNED seq; using the queue tail would
    // silently skip signals 51+ for the polling party.
    // B13-B AI3: an after beyond the queue tail echoed back as
    // next, so the cursor stuck ahead and every future signal
    // (seq <= after) was silently never delivered. Clamp an
    // empty page's next to the tail; a sane after is unchanged.
    return { signals: page,
      next: page.at(-1)?.seq ?? Math.min(after, all.length),
      state: call.state };
  });

  // B91-C: reconnect was a bare toggle, so a lost-response
  // retry of "enter reconnecting" declared the call connected
  // again (and vice versa). Optional desired state
  // {reconnecting: boolean} is idempotent: already in the
  // desired state returns the live view unchanged. Absent
  // field keeps the legacy toggle; shapeless refuses.
  const reconnect = (access, data) => act(access, data,
    (principal, call, snap) => {
    callCheck(snap.reconnecting === undefined ||
      typeof snap.reconnecting === "boolean");
    callCheck(["connected","reconnecting"].includes(call.state), "unavailable");
    const target = snap.reconnecting === undefined
      ? (call.state === "connected" ? "reconnecting" : "connected")
      : (snap.reconnecting ? "reconnecting" : "connected");
    if (target === call.state) return view(call);
    const next = transition(call, target, { now: tick() });
    calls.set(call.id, next);
    return view(next);
  });

  // B43-C: short-lived TURN credentials for an authorized call
  // party only. act() binds party+device and re-checks
  // friend/block state (currentCall ends the call if the pair
  // is no longer permitted, which then fails the state check
  // below). Every refusal is the same `unavailable` (config
  // errors included: a misconfigured/absent provider is not a
  // client-distinguishable oracle), except the mint cap.
  const iceServers = (access, data) => act(access, data,
    (principal, call) => {
      callCheck(turnConfig !== null, "unavailable");
      callCheck(["accepted", "connecting", "connected",
        "reconnecting"].includes(call.state), "unavailable");
      const perCall = turnMints.get(call.id) ?? new Map();
      const minted = perCall.get(principal.accountId) ?? 0;
      // 30 mints/party/call: credential TTL <=600 s, call
      // lifetime <=4 h + ring, so honest reconnect refresh
      // fits with headroom; relay-credential farming does not.
      callCheck(minted < 30, "rate_limited");
      const now = tick();
      let out;
      try {
        out = turnConfigContract({ enabled: true,
          urls: turnConfig.urls, secret: turnConfig.secret,
          accountId: principal.accountId,
          ttlSeconds: turnConfig.ttlSeconds,
          relayRequired: turnConfig.relayRequired, now });
        // Self-check the exact list about to be handed out:
        // short-lived TURN entries only, no static credentials.
        validateIceServers(out.iceServers, { now });
      } catch { callCheck(false, "unavailable"); }
      perCall.set(principal.accountId, minted + 1);
      turnMints.set(call.id, perCall);
      // deploymentRequirements/secret never leave the server;
      // username is opaque (turn.mjs), expiry is ISO for RPC.
      return { iceServers: out.iceServers,
        expiresAt: out.expiresAt.toISOString(),
        credentialTtlSeconds: out.credentialTtlSeconds,
        relayRequired: out.relayRequired };
    });

  // B52-B F02/F08 internal helpers (never RPC-exposed):
  // inCall drives invisible-call presence hiding;
  // teleportBinding/moveDevice drive the F08 handover.
  // moveDevice swaps the party's bound device, clears the
  // signal queue (renegotiation on the new device; SDP/ICE
  // for the old device never carries over) and drops
  // connected -> reconnecting. B90-B: the TURN mint ledger
  // is NOT cleared -- the cap is 30 mints per party per
  // call, and resetting it per handover let repeated moves
  // farm relay credentials past the cap in one call.
  // Returns false
  // (no change) unless the call is live and bound exactly
  // to fromDevice for this account.
  const inCall = (accountId) => {
    sweep();
    // B53-A BA53-1: busy() also counts a ringing callee, so
    // any caller could hide (and oracle) an invisible-opted
    // victim's presence for the whole ring window before
    // they joined anything. The caller chose to call; the
    // callee is in a call only once accept bound a device
    // (teleportBinding parity). busy() itself is unchanged
    // for invite admission.
    return [...calls.values()].some(c =>
      c.state !== "ended" && (c.caller === accountId ||
        (c.callee === accountId && c.calleeDevice)));
  };
  const teleportBinding = (accountId, callId) => {
    sweep();
    const call = calls.get(callId);
    if (!call || call.state === "ended") return null;
    if (call.caller === accountId)
      return { device: call.callerDevice, state: call.state };
    if (call.callee === accountId && call.calleeDevice)
      return { device: call.calleeDevice, state: call.state };
    return null;
  };
  const moveDevice = (accountId, callId, fromDevice,
    toDevice) => {
    sweep();
    const call = calls.get(callId);
    if (!call || call.state === "ended") return false;
    const role = call.caller === accountId ? "callerDevice"
      : call.callee === accountId ? "calleeDevice" : null;
    if (!role || call[role] !== fromDevice ||
        fromDevice === toDevice) return false;
    let next = { ...call, [role]: toDevice };
    if (next.state === "connected")
      next = transition(next, "reconnecting", { now: tick() });
    calls.set(callId, next);
    signals.delete(callId); // turnMints kept: B90-B cap ledger
    return true;
  };

  return {
    invite, incoming, accept, state, disconnect, sweep,
    inCall, teleportBinding, moveDevice,
    decline: end("declined"), cancel: end("cancelled"), hangup: end("hangup"),
    signal, signalPoll, reconnect, iceServers,
  };
}
