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
  if (!id || !caller || !callee || caller === callee) throw new Error("invalid_call");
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
  if (next === "accepted" && now > call.ringDeadline) {
    return { ...call, state: "ended", endReason: "timeout" };
  }
  if (!TRANSITIONS[call.state].includes(next)) {
    throw new Error(`invalid_transition:${call.state}->${next}`);
  }
  return {
    ...call,
    state: next,
    endReason: next === "ended" ? reason ?? "hangup" : call.endReason,
  };
}

export function expireIfRinging(call, now = Date.now()) {
  if ((call.state === "inviting" || call.state === "ringing") && now > call.ringDeadline) {
    return { ...call, state: "ended", endReason: "timeout" };
  }
  return call;
}
