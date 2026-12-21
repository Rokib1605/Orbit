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
    endReason: next === "ended" ? reason ?? "hangup" : call.endReason,
  };
}

export function expireIfRinging(call, now = Date.now()) {
  if ((call.state === "inviting" || call.state === "ringing") && now >= call.ringDeadline) {
    return { ...call, state: "ended", endReason: "timeout" };
  }
  return call;
}
