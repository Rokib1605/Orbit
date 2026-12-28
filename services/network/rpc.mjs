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
    // B40-B F14: fail closed unavailable if the delivery wiring
    // predates reactionSet, never fall back to heart.
    ["reaction_set", [null,(access,p)=>{
      if(!d.reactionSet) reject("unavailable");
      return d.reactionSet(access,p);
    }]],
    // B41-B F07: fail closed unavailable if sessions wiring
    // predates branchService, never fall back to the main log.
    ["branch_create", [null,(access,p)=>{
      if(!session.branches?.create) reject("unavailable");
      return session.branches.create(access,p);
    }]],
    ["branch_list", [null,(access,p)=>{
      if(!session.branches?.list) reject("unavailable");
      return session.branches.list(access,p);
    }]],
    ["branch_close", [null,(access,p)=>{
      if(!session.branches?.close) reject("unavailable");
      return session.branches.close(access,p);
    }]],
    ["branch_send", [null,(access,p)=>{
      if(!session.branches?.send) reject("unavailable");
      return session.branches.send(access,p);
    }]],
    ["branch_sync", [null,(access,p)=>{
      if(!session.branches?.sync) reject("unavailable");
      return session.branches.sync(access,p);
    }]],
    ["branch_history", [null,(access,p)=>{
      if(!session.branches?.history) reject("unavailable");
      return session.branches.history(access,p);
    }]],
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
    // B42-B F31: fail closed unavailable if sessions wiring
    // predates fairMeetService, never fall back to meetups.
    ["fairmeet_create", [null,(access,p)=>{
      if(!session.fairMeet?.create) reject("unavailable");
      return session.fairMeet.create(access,p);
    }]],
    ["fairmeet_list", [null,(access,p)=>{
      if(!session.fairMeet?.list) reject("unavailable");
      return session.fairMeet.list(access,p);
    }]],
    ["fairmeet_report", [null,(access,p)=>{
      if(!session.fairMeet?.report) reject("unavailable");
      return session.fairMeet.report(access,p);
    }]],
    ["fairmeet_get", [null,(access,p)=>{
      if(!session.fairMeet?.get) reject("unavailable");
      return session.fairMeet.get(access,p);
    }]],
    ["fairmeet_cancel", [null,(access,p)=>{
      if(!session.fairMeet?.cancel) reject("unavailable");
      return session.fairMeet.cancel(access,p);
    }]],
    // B43-B F44: fail closed unavailable if sessions wiring
    // predates dateKeeperService, never fall back to meetups.
    ["date_set", [null,(access,p)=>{
      if(!session.dateKeeper?.set) reject("unavailable");
      return session.dateKeeper.set(access,p);
    }]],
    ["date_list", [[],access=>{
      if(!session.dateKeeper?.list) reject("unavailable");
      return session.dateKeeper.list(access);
    }]],
    ["date_delete", [null,(access,p)=>{
      if(!session.dateKeeper?.delete) reject("unavailable");
      return session.dateKeeper.delete(access,p);
    }]],
    ["date_remind_set", [null,(access,p)=>{
      if(!session.dateKeeper?.remindSet) reject("unavailable");
      return session.dateKeeper.remindSet(access,p);
    }]],
    ["date_timezone_set", [null,(access,p)=>{
      if(!session.dateKeeper?.timezoneSet) reject("unavailable");
      return session.dateKeeper.timezoneSet(access,p);
    }]],
    // B44-B F30: fail closed unavailable if sessions wiring
    // predates sinceLeftService, never fall back to inbox.
    ["digest_get", [null,(access,p)=>{
      if(!session.sinceLeft?.get) reject("unavailable");
      return session.sinceLeft.get(access,p);
    }]],
    ["digest_ack", [null,(access,p)=>{
      if(!session.sinceLeft?.ack) reject("unavailable");
      return session.sinceLeft.ack(access,p);
    }]],
    // B45-B F32: fail closed unavailable if sessions wiring
    // predates claimCoverService, never fall back to meetups.
    ["cover_offer", [null,(access,p)=>{
      if(!session.claimCover?.offer) reject("unavailable");
      return session.claimCover.offer(access,p);
    }]],
    ["cover_claim", [null,(access,p)=>{
      if(!session.claimCover?.claim) reject("unavailable");
      return session.claimCover.claim(access,p);
    }]],
    ["cover_accept", [null,(access,p)=>{
      if(!session.claimCover?.accept) reject("unavailable");
      return session.claimCover.accept(access,p);
    }]],
    ["cover_decline", [null,(access,p)=>{
      if(!session.claimCover?.decline) reject("unavailable");
      return session.claimCover.decline(access,p);
    }]],
    ["cover_end", [null,(access,p)=>{
      if(!session.claimCover?.end) reject("unavailable");
      return session.claimCover.end(access,p);
    }]],
    ["cover_list", [null,(access,p)=>{
      if(!session.claimCover?.list) reject("unavailable");
      return session.claimCover.list(access,p);
    }]],
    // B46-B F10: fail closed unavailable if sessions wiring
    // predates universeService, never scrape presence/friends.
    ["universe_consent_set", [null,(access,p)=>{
      if(!session.universe?.consentSet) reject("unavailable");
      return session.universe.consentSet(access,p);
    }]],
    ["universe_consent_list", [[],access=>{
      if(!session.universe?.consentList) reject("unavailable");
      return session.universe.consentList(access);
    }]],
    ["universe_view", [[],access=>{
      if(!session.universe?.view) reject("unavailable");
      return session.universe.view(access);
    }]],
    ["universe_appearance_set", [null,(access,p)=>{
      if(!session.universe?.appearanceSet) reject("unavailable");
      return session.universe.appearanceSet(access,p);
    }]],
    ["universe_appearance_list", [[],access=>{
      if(!session.universe?.appearanceList) reject("unavailable");
      return session.universe.appearanceList(access);
    }]],
    // B46-B F36: fail closed unavailable if sessions wiring
    // predates homeCircleService, never fall back to presence.
    ["circle_create", [null,(access,p)=>{
      if(!session.homeCircle?.create) reject("unavailable");
      return session.homeCircle.create(access,p);
    }]],
    ["circle_invite", [null,(access,p)=>{
      if(!session.homeCircle?.invite) reject("unavailable");
      return session.homeCircle.invite(access,p);
    }]],
    ["circle_respond", [null,(access,p)=>{
      if(!session.homeCircle?.respond) reject("unavailable");
      return session.homeCircle.respond(access,p);
    }]],
    ["circle_leave", [null,(access,p)=>{
      if(!session.homeCircle?.leave) reject("unavailable");
      return session.homeCircle.leave(access,p);
    }]],
    ["circle_pause", [null,(access,p)=>{
      if(!session.homeCircle?.pause) reject("unavailable");
      return session.homeCircle.pause(access,p);
    }]],
    ["circle_checkin", [null,(access,p)=>{
      if(!session.homeCircle?.checkin) reject("unavailable");
      return session.homeCircle.checkin(access,p);
    }]],
    ["circle_list", [[],access=>{
      if(!session.homeCircle?.list) reject("unavailable");
      return session.homeCircle.list(access);
    }]],
    ["circle_view", [null,(access,p)=>{
      if(!session.homeCircle?.view) reject("unavailable");
      return session.homeCircle.view(access,p);
    }]],
    ["circle_remind_set", [null,(access,p)=>{
      if(!session.homeCircle?.remindSet) reject("unavailable");
      return session.homeCircle.remindSet(access,p);
    }]],
    ["circle_delete", [null,(access,p)=>{
      if(!session.homeCircle?.delete) reject("unavailable");
      return session.homeCircle.delete(access,p);
    }]],
    // B47-B F51: fail closed unavailable if sessions wiring
    // predates skyClockService; no coordinate fallback exists.
    ["sky_pref_set", [null,(access,p)=>{
      if(!session.sky?.set) reject("unavailable");
      return session.sky.set(access,p);
    }]],
    ["sky_pref_get", [[],access=>{
      if(!session.sky?.get) reject("unavailable");
      return session.sky.get(access);
    }]],
    // B47-B F47: fail closed unavailable if sessions wiring
    // predates focusOrbitService, never fall back to presence.
    ["focus_start", [null,(access,p)=>{
      if(!session.focus?.start) reject("unavailable");
      return session.focus.start(access,p);
    }]],
    ["focus_end", [null,(access,p)=>{
      if(!session.focus?.end) reject("unavailable");
      return session.focus.end(access,p);
    }]],
    ["focus_state", [[],access=>{
      if(!session.focus?.state) reject("unavailable");
      return session.focus.state(access);
    }]],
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
    // B39-B F20: fail closed unavailable if sessions.mjs wiring
    // is absent, never fall back to an unauthenticated pref.
    ["mood_set", [null,(access,p)=>{
      if(!session.mood?.set) reject("unavailable");
      return session.mood.set(access,p);
    }]],
    ["mood_list", [[],access=>{
      if(!session.mood?.list) reject("unavailable");
      return session.mood.list(access);
    }]],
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
    // B43-C: TURN minting, gated by b37_webrtc_hardening in
    // flags.mjs (flag-off = uniform unavailable, no schema
    // oracle); fail closed if sessions wiring predates it,
    // never fall back to static ICE credentials.
    ["call_ice_servers", [null,(access,p)=>{
      if(!session.calls?.iceServers) reject("unavailable");
      return session.calls.iceServers(access,p);
    }]],
    ["availability_set", [null,(access,p)=>session.availability.set(access,p)]],
    ["availability_clear", [null,(access,p)=>session.availability.clear(access,p)]],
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
    // REV-07 privacy previews: exact-field (data must be {}),
    // auth required inside the service, gated by the `privacy`
    // flag (default off, staging synthetic only, production
    // forced off). Fail closed `unavailable` until sessions.mjs
    // wires session.privacy (integrator one-liner, see
    // privacy.mjs); never fall back to an unauthenticated count.
    ["account_export_preview", [[],access=>{
      if(!session.privacy?.exportPreview) reject("unavailable");
      return session.privacy.exportPreview(access);
    }]],
    ["account_deletion_preview", [[],access=>{
      if(!session.privacy?.deletionPreview) reject("unavailable");
      return session.privacy.deletionPreview(access);
    }]],
    // REV-08 next preview step, same contract: exact-field {},
    // auth inside the service, privacy flag, preview-only (no
    // export file, no deletion, no schedule is created).
    ["account_export_manifest_preview", [[],access=>{
      if(!session.privacy?.exportManifestPreview) reject("unavailable");
      return session.privacy.exportManifestPreview(access);
    }]],
    ["account_deletion_schedule_preview", [[],access=>{
      if(!session.privacy?.deletionSchedulePreview) reject("unavailable");
      return session.privacy.deletionSchedulePreview(access);
    }]],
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
    fairmeet_create: 10, fairmeet_list: 60, fairmeet_report: 60,
    fairmeet_get: 60, fairmeet_cancel: 20,
    date_set: 20, date_list: 60, date_delete: 20,
    date_remind_set: 60, date_timezone_set: 20,
    digest_get: 60, digest_ack: 60,
    cover_offer: 20, cover_claim: 20, cover_accept: 20,
    cover_decline: 20, cover_end: 20, cover_list: 60,
    universe_consent_set: 20, universe_consent_list: 60,
    universe_view: 60, universe_appearance_set: 60,
    universe_appearance_list: 60,
    circle_create: 10, circle_invite: 20, circle_respond: 20,
    circle_leave: 20, circle_pause: 20, circle_checkin: 60,
    circle_list: 60, circle_view: 60, circle_remind_set: 20,
    circle_delete: 10,
    sky_pref_set: 60, sky_pref_get: 60,
    focus_start: 20, focus_end: 20, focus_state: 60,
    schedule_reschedule: 20, schedule_cancel: 20, schedule_list: 60,
    chat_pref_list: 60, saved_set: 60, saved_list: 60, typing_clear: 60,
    mood_set: 60, mood_list: 60, reaction_set: 60,
    branch_create: 20, branch_list: 60, branch_close: 20,
    branch_send: 60, branch_sync: 60, branch_history: 60,
    block: 20, unblock: 20, transfer_owner: 20, devices: 60,
    device_rename: 20, logout_all: 10, sessions_list: 60, scope: 120,
    // AUTONOMOUS-NEXT2-A: logout was the only one of 81 ops
    // with no limit, so unauthenticated garbage logout hit the
    // session DB lookup unbounded (rateCheck returns early
    // when an op has no limit). Same class as logout_all.
    logout: 20,
    attachment_list: 60, attachment_complete: 30, attachment_remove: 30,
    push_register: 20, push_unregister: 20, mls_state: 60,
    mls_group_create: 10, mls_welcome_queue: 30, mls_welcome_claim: 60,
    mls_key_package_status: 60, mls_commit_fetch: 60,
    call_accept: 30, call_decline: 30, call_cancel: 30,
    call_hangup: 30, call_reconnect: 30, call_ice_servers: 10,
    availability_set: 60,
    availability_clear: 60, availability_friends: 60,
    // REV-07: preview counts scan many tables; keep them rare.
    account_export_preview: 5, account_deletion_preview: 5,
    account_export_manifest_preview: 5,
    account_deletion_schedule_preview: 5,
  }));
  const buckets = new Map();
  let lastBucketPrune = 0;
  // Key buckets by resolved account+device so refresh-token rotation
  // cannot reset limits. REV-03 review B3: unauthenticated garbage
  // must NOT get per-token buckets — 10k distinct junk tokens filled
  // the bucket map and locked out every fresh legitimate identity.
  // Garbage shares ONE bucket per op (high ceiling, bounds DB scope
  // lookups); it can never consume an authenticated identity's bucket
  // or grow the map.
  // REV-08: the four privacy previews share ONE 5/min bucket per
  // identity; per-op buckets would let a caller run 20 multi-table
  // count scans a minute by rotating ops.
  const PRIVACY_PREVIEW_OPS = new Set(["account_export_preview",
    "account_deletion_preview", "account_export_manifest_preview",
    "account_deletion_schedule_preview"]);
  const rateCheck = async (access, op) => {
    const limit = limits.get(op);
    const bucketOp = PRIVACY_PREVIEW_OPS.has(op)
      ? "account_privacy_preview" : op;
    if (!limit || typeof access !== "string") return;
    let identity = null;
    let malformedIdentity = false;
    try {
      const principal = await (session.admissionIdentity ?? session.scope)(access);
      // B25-B AU6: AT5 bounded http limiter keys, but this
      // bucket map keyed on the resolved ids verbatim, so a
      // broken scope adapter's oversize ids were retained per
      // bucket. Real ids are uuids; a present-but-malformed
      // identity is a broken adapter -- fail closed below
      // instead of retaining it or sharing the garbage bucket.
      if (principal?.accountId && principal?.deviceId) {
        if (typeof principal.accountId !== "string" ||
            principal.accountId.length > 128 ||
            typeof principal.deviceId !== "string" ||
            principal.deviceId.length > 128)
          malformedIdentity = true;
        // B28-B AX4: colon-joining collided ("a:b","c") with
        // ("a","b:c") into one bucket, so one identity could
        // exhaust another's allowance. JSON key, like the
        // notification dedup key.
        else identity = JSON.stringify(
          [principal.accountId, principal.deviceId]);
      }
    } catch (error) {
      // REV12 hand-port: only an auth refusal falls through to the
      // shared unauthenticated bucket; DB/other failures are 500s,
      // never silently downgraded to a garbage-token 401.
      if (!(error instanceof NetworkFailure) || error.code !== "sign_in")
        throw error;
    }
    if (malformedIdentity) reject("rate_limited");
    if (!identity) {
      const key = bucketOp + ":unauthenticated";
      const now = Date.now();
      const bucket = buckets.get(key) ?? { count: 0, resetAt: now + 60000 };
      // B9-B AE3: future-dated resetAt (stepped clock, then
      // corrected) pinned the bucket count for years; a reset
      // further out than the 60 s window starts fresh.
      if (now >= bucket.resetAt || bucket.resetAt - now > 60000) {
        bucket.count = 0; bucket.resetAt = now + 60000;
      }
      buckets.set(key, bucket);
      if (++bucket.count > 6000) reject("rate_limited");
      // REV12 hand-port: no admission identity on a rate-limited op
      // is a 401 here; the handler (and its DB work) never runs.
      reject("sign_in");
    }
    const key = bucketOp + ":" + identity;
    const now = Date.now();
    const bucket = buckets.get(key) ?? { count: 0, resetAt: now + 60000 };
    if (now >= bucket.resetAt || bucket.resetAt - now > 60000) {
      bucket.count = 0; bucket.resetAt = now + 60000;
    }
    if (++bucket.count > limit) reject("rate_limited");
    const isNew = !buckets.has(key);
    buckets.set(key, bucket);
    if (buckets.size > 10000) {
      // AUTONOMOUS-NEXT2-A: prune scan is rate-limited like
      // http.mjs createBucketLimiter; past 10k unexpired
      // buckets every request otherwise paid an O(n) scan.
      if (now - lastBucketPrune >= 1000 || lastBucketPrune > now) {
        lastBucketPrune = now;
        for (const [k, b] of buckets)
          if (now >= b.resetAt || b.resetAt - now > 60000)
            buckets.delete(k);
      }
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
    mood_set: ["scope","room","mood","expectedVersion"],
    reaction_set: ["room","rev","clientId","target","reaction","active"],
    branch_create: ["room","rev","clientId","anchor"],
    branch_list: ["room"], branch_close: ["room","branch"],
    branch_send: ["room","branch","rev","clientId","envelope","reply"],
    branch_sync: ["room","branch","after","limit"],
    branch_history: ["room","branch","before","limit"],
    saved_set: ["room","eventId","saved"],
    call_invite: ["callee","video"],
    call_accept: ["id","cameraConsent"],
    call_decline: ["id"], call_cancel: ["id"], call_hangup: ["id"],
    call_state: ["id"], call_reconnect: ["id"],
    call_signal: ["id","kind","payload"], call_signal_poll: ["id","after"],
    call_ice_servers: ["id"],
    availability_set: ["status","ttlMinutes","quietStart","quietEnd","clientAt"],
    availability_clear: ["clientAt"],
    attachment_reserve: ["room","blobRef","sizeBytes","kind","sha256"],
    attachment_complete: ["id","sha256"], attachment_list: ["room","afterId"],
    attachment_remove: ["id"], attachment_grant: ["id"],
    attachment_grant_redeem: ["grant"],
    push_register: ["provider","token"], push_unregister: ["provider"],
    meetup_create: ["room","startsAt","title","location","clientId"],
    meetup_list: ["room"], meetup_rsvp: ["id","going"],
    meetup_cancel: ["id"],
    fairmeet_create: ["room","clientId","candidates"],
    fairmeet_list: ["room"], fairmeet_report: ["id","reports"],
    fairmeet_get: ["id"], fairmeet_cancel: ["id"],
    date_set: ["id","kind","label","month","day","year",
      "visibility","rooms","remindDaysBefore","clientId"],
    date_delete: ["id"], date_remind_set: ["id","on"],
    digest_get: ["sinceCursor"], digest_ack: ["cursor"],
    cover_offer: ["room","meetupId","taskLabel","to","expiresAt","clientId"],
    cover_claim: ["id"], cover_accept: ["id"],
    cover_decline: ["id"], cover_end: ["id"], cover_list: ["room"],
    universe_consent_set: ["source","scope","rooms","clientId"],
    universe_appearance_set: ["kind","target","appearance","expectedVersion"],
    circle_create: ["label","clientId"], circle_invite: ["id","to"],
    circle_respond: ["id","accept"], circle_leave: ["id"],
    circle_pause: ["id","paused"],
    circle_checkin: ["id","clientId","status","clientAt"],
    circle_view: ["id"], circle_remind_set: ["id","on"],
    circle_delete: ["id"],
    sky_pref_set: ["zone","overrideMinutes","clientAt"],
    focus_start: ["clientId","minutes","clientAt"],
    focus_end: ["session"],
    date_timezone_set: ["timezone"],
    mls_commit: ["room","commitId","epoch","commit","add","remove"],
    mls_welcome_queue: ["room","deviceId","epoch","welcome"],
    mls_group_create: ["room"], mls_state: ["room"],
    mls_key_package_claim: ["deviceId"],
    mls_commit_fetch: ["room","afterEpoch","limit"],
  }));
  const handler = async (access,request)=>{
    // B44-A adversarial: version/op/data were re-read at every
    // step, so an op getter returning a disabled op for method
    // dispatch and an always-on account op for the flag check
    // executed the disabled handler with the flag off (and a
    // throwing request Proxy threw raw out of the catch path's
    // metrics re-read). Snapshot each field exactly once; a
    // throwing getter/Proxy is the pinned invalid_request.
    let op;
    try {
      let version, data;
      try {
        if(!exact(request,["version","op","data"])) reject("invalid_request");
        version=request.version; op=request.op; data=request.data;
      } catch(error) {
        if(error instanceof NetworkFailure) throw error;
        reject("invalid_request");
      }
      if(version!==1) reject("unsupported_version");
      const method=methods.get(op);
      if(!method) reject("unsupported_operation");
      const [schema,handler]=method;
      // B13-B AI2: flags before shape validation, not only
      // before rateCheck. Shape-first made a disabled op a
      // schema oracle in production (malformed -> 400
      // invalid_request, well-formed -> 403 unavailable),
      // leaking which ops/fields exist while the feature is
      // off -- the ceremony routes already 404 flag-off
      // indistinguishably. Disabled is now uniformly
      // unavailable; enabled ops validate shape as before.
      if(!flags.opEnabled(op)) reject("unavailable");
      try {
        if(schema!==null && !exact(data,schema)) reject("invalid_request");
        const allowed = allowedFields.get(op);
        if (allowed && !(data && typeof data === "object" &&
            !Array.isArray(data) &&
            Object.keys(data).every(k => allowed.includes(k))))
          reject("invalid_request");
      } catch(error) {
        if(error instanceof NetworkFailure) throw error;
        reject("invalid_request");
      }
      await rateCheck(access, op);
      const result = await handler(access,data);
      count(op, "ok");
      return {status:200,body:{version:1,result}};
    } catch(error) {
      const code=error instanceof NetworkFailure && statuses.has(error.code)
        ? error.code : "internal_error";
      count(op, code);
      // Do not serialize stack traces, queries, credentials or packet content.
      return {status:statuses.get(code)??500,body:{version:1,error:{code}}};
    }
  };
  handler.metrics = () => Object.fromEntries(counters);
  return handler;
}
