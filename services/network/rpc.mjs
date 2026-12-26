// Transport-neutral v1 dispatch. No listener, token issuance endpoint,
// provider integration or production crypto in this module.
import { NetworkFailure } from "./delivery.mjs";
import { featureFlags } from "./flags.mjs";

const statuses = new Map(Object.entries({
  invalid_request: 400, bad_reply: 400, sign_in: 401, unavailable: 403,
  invite_unavailable: 409, roster_changed: 409, cursor_ahead: 409,
  id_conflict: 409, room_conflict: 409, room_full: 409, invite_limit: 429, rate_limited: 429,
  unsupported_version: 400, unsupported_operation: 400, last_device: 409,
}));
const reject=(code)=>{throw new NetworkFailure(code);};
const exact=(data,keys)=>data && typeof data==="object" && !Array.isArray(data) &&
  Object.keys(data).length===keys.length && keys.every(k=>Object.hasOwn(data,k));

export function rpc(session, flags = featureFlags()) {
  const r=session.relationships, d=session.delivery;
  const methods=new Map([
    ["friends", [[], access=>r.profile(access)]],
    ["invite", [[], access=>r.invite(access)]],
    ["accept", [["code"],(access,p)=>r.accept(access,p.code)]],
    ["block", [["id"],(access,p)=>r.block(access,p.id)]],
    ["unblock", [["id"],(access,p)=>r.unblock(access,p.id)]],
    ["rooms", [[],access=>r.rooms(access)]],
    ["inbox", [null,(access,p)=>session.inbox.summary(access,p)]],
    ["sync_all", [null,(access,p)=>session.inbox.syncAll(access,p)]],
    ["create", [null,(access,p)=>r.create(access,p)]],
    ["send", [null,(access,p)=>d.send(access,p)]],
    ["edit", [null,(access,p)=>d.edit(access,p)]],
    ["delete", [null,(access,p)=>d.delete(access,p)]],
    ["heart", [null,(access,p)=>d.heart(access,p)]],
    ["sync", [null,(access,p)=>d.sync(access,p)]],
    ["history", [null,(access,p)=>d.history(access,p)]],
    ["read", [null,(access,p)=>d.read(access,p)]],
    ["remove", [null,(access,p)=>d.remove(access,p)]],
    ["add_member", [null,(access,p)=>r.addMember(access,p)]],
    ["transfer_owner", [null,(access,p)=>r.transferOwner(access,p)]],
    ["poll_create", [null,(access,p)=>session.polls.create(access,p)]],
    ["poll_vote", [null,(access,p)=>session.polls.vote(access,p)]],
    ["poll_close", [null,(access,p)=>session.polls.close(access,p)]],
    ["poll_get", [null,(access,p)=>session.polls.get(access,p)]],
    ["poll_convert", [null,(access,p)=>session.polls.convert(access,p)]],
    ["meetup_create", [null,(access,p)=>session.meetups.create(access,p)]],
    ["meetup_list", [null,(access,p)=>session.meetups.list(access,p)]],
    ["meetup_rsvp", [null,(access,p)=>session.meetups.rsvp(access,p)]],
    ["meetup_cancel", [null,(access,p)=>session.meetups.cancel(access,p)]],
    ["scope", [[],access=>session.scope(access)]],
    ["devices", [[],access=>session.devices(access)]],
    ["device_rename", [["id","label"],(access,p)=>session.renameDevice(access,p.id,p.label)]],
    ["device_revoke", [["id"],(access,p)=>session.revokeDevice(access,p.id)]],
    ["presence_set", [null,(access,p)=>session.presence.setPresence(access,p)]],
    ["typing_set", [null,(access,p)=>session.presence.setTyping(access,p)]],
    ["typing_clear", [null,(access,p)=>session.presence.clearTyping(access,p)]],
    ["room_state", [null,(access,p)=>session.presence.roomState(access,p)]],
    ["schedule", [null,(access,p)=>session.scheduled.schedule(access,p)]],
    ["schedule_reschedule", [null,(access,p)=>session.scheduled.reschedule(access,p)]],
    ["schedule_cancel", [null,(access,p)=>session.scheduled.cancel(access,p)]],
    ["schedule_list", [[],access=>session.scheduled.list(access)]],
    ["chat_pref_set", [null,(access,p)=>session.chatControls.set(access,p)]],
    ["chat_pref_list", [[],access=>session.chatControls.list(access)]],
    ["saved_set", [null,(access,p)=>session.chatControls.save(access,p)]],
    ["saved_list", [[],access=>session.chatControls.savedList(access)]],
    ["call_incoming", [[],access=>session.calls.incoming(access)]],
    ["call_invite", [null,(access,p)=>session.calls.invite(access,p)]],
    ["call_accept", [null,(access,p)=>session.calls.accept(access,p)]],
    ["call_decline", [null,(access,p)=>session.calls.decline(access,p)]],
    ["call_cancel", [null,(access,p)=>session.calls.cancel(access,p)]],
    ["call_hangup", [null,(access,p)=>session.calls.hangup(access,p)]],
    ["call_state", [null,(access,p)=>session.calls.state(access,p)]],
    ["call_signal", [null,(access,p)=>session.calls.signal(access,p)]],
    ["call_signal_poll", [null,(access,p)=>session.calls.signalPoll(access,p)]],
    ["call_reconnect", [null,(access,p)=>session.calls.reconnect(access,p)]],
    ["availability_set", [null,(access,p)=>session.availability.set(access,p)]],
    ["availability_clear", [[],access=>session.availability.clear(access)]],
    ["availability_friends", [[],access=>session.availability.friends(access)]],
    ["attachment_reserve", [null,(access,p)=>session.attachments.reserve(access,p)]],
    ["attachment_complete", [null,(access,p)=>session.attachments.complete(access,p)]],
    ["attachment_list", [null,(access,p)=>session.attachments.list(access,p)]],
    ["attachment_remove", [null,(access,p)=>session.attachments.remove(access,p)]],
    ["attachment_grant", [null,(access,p)=>session.attachments.grant(access,p)]],
    ["attachment_grant_redeem", [null,(access,p)=>session.attachments.redeemGrant(access,p)]],
    ["push_register", [null,(access,p)=>session.pushTokens.register(access,p)]],
    ["push_unregister", [null,(access,p)=>session.pushTokens.unregister(access,p)]],
    ["mls_key_package_register", [null,(access,p)=>session.mls.registerKeyPackage(access,p)]],
    ["mls_key_package_claim", [null,(access,p)=>session.mls.claimKeyPackage(access,p)]],
    ["mls_group_create", [null,(access,p)=>session.mls.createGroup(access,p)]],
    ["mls_commit", [null,(access,p)=>session.mls.commit(access,p)]],
    ["mls_state", [null,(access,p)=>session.mls.state(access,p)]],
    ["mls_welcome_queue", [null,(access,p)=>session.mls.queueWelcome(access,p)]],
    ["mls_welcome_claim", [[],access=>session.mls.claimWelcomes(access)]],
    ["mls_key_package_status", [[],access=>session.mls.keyPackageStatus(access)]],
    ["mls_commit_fetch", [null,(access,p)=>session.mls.fetchCommits(access,p)]],
    ["logout", [[],async access=>{await session.logout(access);return {}; }]],
    ["logout_all", [[],access=>session.logoutAll(access)]],
    ["sessions_list", [[],access=>session.listSessions(access)]],
  ]);
  // Per-session token buckets for abuse-prone ops (prototype limits).
  const limits = new Map(Object.entries({
    send: 60, edit: 60, delete: 60, heart: 120, typing_set: 30, room_state: 60,
    call_invite: 5, call_signal: 120, call_signal_poll: 240, call_state: 120,
    call_incoming: 60, schedule: 20, invite: 10, accept: 20, inbox: 60,
    sync_all: 20, sync: 60, history: 60, friends: 60, rooms: 60, create: 10,
    add_member: 20, device_revoke: 10, presence_set: 60, chat_pref_set: 60,
    meetup_create: 10, poll_create: 10, poll_vote: 60,
    mls_key_package_claim: 20, mls_key_package_register: 20, mls_commit: 20,
    attachment_grant: 30, attachment_grant_redeem: 30, attachment_reserve: 30,
    // B1: previously unrate-limited ops (lock-holding read/remove,
    // poll/meetup/schedule/chat-pref reads and mutations).
    read: 120, remove: 20, poll_get: 60, poll_close: 20, poll_convert: 20,
    meetup_list: 60, meetup_rsvp: 60, meetup_cancel: 20,
    schedule_reschedule: 20, schedule_cancel: 20, schedule_list: 60,
    chat_pref_list: 60, saved_set: 60, saved_list: 60, typing_clear: 60,
    block: 20, unblock: 20, transfer_owner: 20, devices: 60,
    device_rename: 20, logout_all: 10, sessions_list: 60, scope: 120,
    attachment_list: 60, attachment_complete: 30, attachment_remove: 30,
    push_register: 20, push_unregister: 20, mls_state: 60,
    mls_group_create: 10, mls_welcome_queue: 30, mls_welcome_claim: 60,
    mls_key_package_status: 60, mls_commit_fetch: 60,
    call_accept: 30, call_decline: 30, call_cancel: 30,
    call_hangup: 30, call_reconnect: 30, availability_set: 60,
    availability_clear: 60, availability_friends: 60,
  }));
  const buckets = new Map();
  // Key buckets by resolved account+device so refresh-token rotation
  // cannot reset limits. REV-03 review B3: unauthenticated garbage
  // must NOT get per-token buckets — 10k distinct junk tokens filled
  // the bucket map and locked out every fresh legitimate identity.
  // Garbage shares ONE bucket per op (high ceiling, bounds rejected handler
  // outcomes, not identity lookups); it can never consume an authenticated identity's bucket
  // or grow the map.
  const rateCheck = async (access, op) => {
    const limit = limits.get(op);
    if (!limit || typeof access !== "string") return;
    let identity = null;
    try {
      const principal = await (session.admissionIdentity ?? session.scope)(access);
      if (principal?.accountId && principal?.deviceId)
        identity = principal.accountId + ":" + principal.deviceId;
    } catch (error) {
      if (!(error instanceof NetworkFailure) || error.code !== "sign_in") throw error;
    }
    if (!identity) {
      const key = op + ":unauthenticated";
      const now = Date.now();
      const bucket = buckets.get(key) ?? { count: 0, resetAt: now + 60000 };
      if (now >= bucket.resetAt) { bucket.count = 0; bucket.resetAt = now + 60000; }
      buckets.set(key, bucket);
      if (++bucket.count > 6000) reject("rate_limited");
      reject("sign_in");
    }
    const key = op + ":" + identity;
    const now = Date.now();
    const bucket = buckets.get(key) ?? { count: 0, resetAt: now + 60000 };
    if (now >= bucket.resetAt) { bucket.count = 0; bucket.resetAt = now + 60000; }
    if (++bucket.count > limit) reject("rate_limited");
    const isNew = !buckets.has(key);
    buckets.set(key, bucket);
    if (buckets.size > 10000) {
      for (const [k, b] of buckets) if (now >= b.resetAt) buckets.delete(k);
      // Never evict an unexpired bucket: flooding distinct identities
      // must not reset an existing bucket. New identities beyond the
      // cap are rate-limited until windows expire.
      if (buckets.size > 10000 && isNew) { buckets.delete(key); reject("rate_limited"); }
    }
  };
  // Bounded-cardinality counters: known op + outcome only. Unknown
  // operation names collapse into one fixed "unknown" counter so
  // attacker-chosen names cannot grow the map without limit.
  const counters = new Map();
  const count = (op, outcome) => {
    const key = (methods.has(op) ? op : "unknown") + ":" + outcome;
    counters.set(key, (counters.get(key) ?? 0) + 1);
  };
  // MB22 exact-field allowlists for prototype ops that previously
  // ignored unknown fields (mass-assignment / drift defence).
  const allowedFields = new Map(Object.entries({
    schedule: ["room","clientId","envelope","reply","sendAt"],
    schedule_reschedule: ["id","sendAt"], schedule_cancel: ["id"],
    chat_pref_set: ["room","pinned","archived","muteUntil","readReceipts","expectedVersion"],
    saved_set: ["room","eventId","saved"],
    call_invite: ["callee","video"],
    call_accept: ["id","cameraConsent"],
    call_decline: ["id"], call_cancel: ["id"], call_hangup: ["id"],
    call_state: ["id"], call_reconnect: ["id"],
    call_signal: ["id","kind","payload"], call_signal_poll: ["id","after"],
    availability_set: ["status","ttlMinutes","quietStart","quietEnd"],
    attachment_reserve: ["room","blobRef","sizeBytes","kind","sha256"],
    attachment_complete: ["id","sha256"], attachment_list: ["room","afterId"],
    attachment_remove: ["id"], attachment_grant: ["id"],
    attachment_grant_redeem: ["grant"],
    push_register: ["provider","token"], push_unregister: ["provider"],
    meetup_create: ["room","startsAt","title","location","clientId"],
    meetup_list: ["room"], meetup_rsvp: ["id","going"],
    meetup_cancel: ["id"],
    mls_commit: ["room","commitId","epoch","commit","add","remove"],
    mls_welcome_queue: ["room","deviceId","epoch","welcome"],
    mls_group_create: ["room"], mls_state: ["room"],
    mls_key_package_claim: ["deviceId"],
    mls_commit_fetch: ["room","afterEpoch","limit"],
  }));
  const handler = async (access,request)=>{
    try {
      if(!exact(request,["version","op","data"])) reject("invalid_request");
      if(request.version!==1) reject("unsupported_version");
      const method=methods.get(request.op);
      if(!method) reject("unsupported_operation");
      const [schema,handler]=method;
      if(schema!==null && !exact(request.data,schema)) reject("invalid_request");
      const allowed = allowedFields.get(request.op);
      if (allowed && !(request.data && typeof request.data === "object" &&
          !Array.isArray(request.data) &&
          Object.keys(request.data).every(k => allowed.includes(k))))
        reject("invalid_request");
      // Flags before rateCheck: disabled ops cost no bucket/DB lookup.
      if(!flags.opEnabled(request.op)) reject("unavailable");
      await rateCheck(access, request.op);
      const result = await handler(access,request.data);
      count(request.op, "ok");
      return {status:200,body:{version:1,result}};
    } catch(error) {
      const code=error instanceof NetworkFailure && statuses.has(error.code)
        ? error.code : "internal_error";
      count(request?.op, code);
      // Do not serialize stack traces, queries, credentials or packet content.
      return {status:statuses.get(code)??500,body:{version:1,error:{code}}};
    }
  };
  handler.metrics = () => Object.fromEntries(counters);
  return handler;
}
