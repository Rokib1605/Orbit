// Transport-neutral v1 dispatch. No listener, token issuance endpoint,
// provider integration or production crypto in this module.
import { performance } from "node:perf_hooks";
import { NetworkFailure } from "./delivery.mjs";
import { featureFlags } from "./flags.mjs";
import { pinMetrics } from "./metrics.mjs";

const statuses = new Map(Object.entries({
  invalid_request: 400, bad_reply: 400, sign_in: 401, unavailable: 403,
  invite_unavailable: 409, roster_changed: 409, cursor_ahead: 409,
  id_conflict: 409, room_conflict: 409, room_full: 409, invite_limit: 429, rate_limited: 429,
  unsupported_version: 400, unsupported_operation: 400, last_device: 409,
}));
const reject=(code)=>{throw new NetworkFailure(code);};
const exact=(data,keys)=>data && typeof data==="object" && !Array.isArray(data) &&
  Object.keys(data).length===keys.length && keys.every(k=>Object.hasOwn(data,k));

export function rpc(session, flags = featureFlags(), metrics = null) {
  // B93-A: optional per-operation latency histogram, pinned
  // once, fail-open (pinMetrics swallows throwing metrics).
  // Labels are the known op name (unknown collapses, exactly
  // like the bounded counters below) + fixed outcome code.
  const m = pinMetrics(metrics);
  // B51-C provider/auth wiring snapshot: the MLS/media/push/
  // calling facades and flags.opEnabled were re-read per op, so
  // swapping session.mls (or session.calls/attachments/
  // pushTokens) after wiring retargeted dispatch, a missing
  // facade crashed internal_error instead of the pinned
  // unavailable, a throwing flags getter/opEnabled 500'd, and a
  // truthy non-boolean opEnabled ("false") ENABLED the op.
  // B52-C: the same held for every non-provider facade
  // (relationships/delivery/inbox/branches/polls/meetups/
  // presence/scheduled/chatControls/mood/availability/privacy
  // and the F-feature services) and the direct session methods
  // (scope/devices/rename/revoke/logout/logoutAll/
  // listSessions): post-wiring swaps retargeted dispatch
  // (verified EVIL results), and a missing/throwing facade
  // 500'd internal_error instead of the pinned unavailable the
  // guarded ops already returned. Pin EVERY dispatched method,
  // opEnabled, and admission identity exactly once at wiring
  // (intrinsic bind); unreadable/missing wiring is the uniform
  // unavailable, and only exact true enables an op. Late
  // wiring after rpc() construction is therefore inert by
  // design: construct rpc after sessions() (http.mjs does).
  const pin = (obj, name) => {
    try {
      // B63-C: array/function facade/flags pinned methods.
      if (!obj || typeof obj !== "object" ||
          Array.isArray(obj)) return null;
      const fn = obj[name];
      return typeof fn === "function"
        ? Function.prototype.bind.call(fn, obj) : null;
    } catch { return null; }
  };
  const facade = (field, names) => {
    let obj = null;
    try {
      // B63-C: array/function session supplied facades.
      obj = session && typeof session === "object" &&
        !Array.isArray(session) ? session[field] : null;
    } catch { obj = null; }
    return Object.freeze(Object.fromEntries(
      names.map((name) => [name, pin(obj, name)])));
  };
  const relApi = facade("relationships", ["profile", "invite",
    "accept", "block", "unblock", "rooms", "create", "addMember",
    "transferOwner"]);
  const deliveryApi = facade("delivery", ["send", "edit",
    "delete", "heart", "reactionSet", "sync", "history",
    "historyJump", "read", "remove", "interactiveSend",
    "interactiveRespond"]);
  const inboxApi = facade("inbox", ["summary", "syncAll"]);
  const branchesApi = facade("branches", ["create", "list",
    "close", "send", "sync", "history"]);
  const pollsApi = facade("polls", ["create", "vote", "close",
    "get", "convert"]);
  const meetupsApi = facade("meetups", ["create", "list",
    "rsvp", "cancel"]);
  const fairMeetApi = facade("fairMeet", ["create", "list",
    "report", "get", "cancel"]);
  const dateKeeperApi = facade("dateKeeper", ["set", "list",
    "delete", "remindSet", "timezoneSet"]);
  const sinceLeftApi = facade("sinceLeft", ["get", "ack"]);
  const claimCoverApi = facade("claimCover", ["offer", "claim",
    "accept", "decline", "end", "list"]);
  const universeApi = facade("universe", ["consentSet",
    "consentList", "view", "appearanceSet", "appearanceList"]);
  const homeCircleApi = facade("homeCircle", ["create",
    "invite", "respond", "leave", "pause", "checkin", "list",
    "view", "remindSet", "delete"]);
  const skyApi = facade("sky", ["set", "get"]);
  const focusApi = facade("focus", ["start", "end", "state"]);
  const pulseApi = facade("pulse", ["optInSet", "send",
    "today"]);
  const echoApi = facade("echo", ["today", "submit",
    "answers", "delete"]);
  const wrappedApi = facade("wrapped", ["consentSet",
    "consentGet", "consentedFriends"]);
  const thoughtsApi = facade("thoughts", ["optIn", "state",
    "update", "revoke"]);
  const blindApi = facade("blind", ["open", "state", "commit",
    "revoke"]);
  const invisibleCallApi = facade("invisibleCall", ["set", "get"]);
  const teleportApi = facade("teleport", ["offer", "pending",
    "claim", "cancel"]);
  const touchApi = facade("digitalTouch", ["optInSet", "send",
    "inbox", "ack"]);
  const watchApi = facade("parallelWatch", ["start", "join",
    "control", "state", "leave"]);
  const ghostApi = facade("ghost", ["send", "list", "revoke"]);
  const doubleLockApi = facade("doubleLock",
    ["optIn", "state", "unlock", "relock", "revoke"]);
  const layerApi = facade("messageLayers",
    ["create", "list", "state", "consent", "revoke", "close"]);
  const vaultApi = facade("vault",
    ["propose", "consent", "state", "recoveryApprove",
     "recoveryCancel", "revoke"]);
  const wishesApi = facade("mutualWishes", ["set", "state",
    "clear"]);
  const memoryApi = facade("memoryEngine", ["optInSet",
    "add", "list", "remove"]);
  const memorySearchApi = facade("memorySearch", ["search",
    "save", "list", "remove"]);
  const translationApi = facade("liveTranslation",
    ["glossarySet", "glossaryList", "glossaryDelete",
     "lookup"]);
  const draftApi = facade("messageTeleport", ["offer",
    "list", "claim", "cancel"]);
  const switchApi = facade("addaSwitch", ["propose",
    "state", "vote", "unvote", "cancel"]);
  const saidApi = facade("whoSaidIt", ["open", "join",
    "submit", "start", "state", "guess", "reveal",
    "next", "leave", "end"]);
  const jokeApi = facade("insideJoke", ["propose",
    "consent", "list", "withdraw"]);
  const micApi = facade("passTheMic", ["open", "join",
    "start", "state", "pass", "leave", "end"]);
  const minuteApi = facade("sameMinute", ["open", "join",
    "clip", "start", "state", "withdraw", "leave",
    "end"]);
  const tableApi = facade("soundTables", ["open", "list",
    "join", "state", "note", "leave", "close"]);
  const bluffApi = facade("bluffMeter", ["open", "join",
    "vote", "state", "reveal", "leave", "end"]);
  const shieldApi = facade("timeShield", ["post", "list",
    "state", "release", "withdraw"]);
  // B58-B F37/F41/F48/F42/F38 facades.
  const verseApi = facade("multiverse", ["open", "join", "scene", "ack", "state", "leave", "end"]);
  const fusionApi = facade("fusion", ["open", "join", "sample", "state", "leave", "end"]);
  const shotApi = facade("groupShot", ["open", "join", "offer", "consent", "state", "withdraw", "leave", "end"]);
  const meshApi = facade("nearbyMesh", ["optin", "optout", "post", "claim", "deliver", "inbox", "ack", "state", "withdraw"]);
  const mysteryApi = facade("mystery", ["open", "join", "post", "state", "leave", "end"]);
  // B59-B F43/F39/F45/F50/F53/F54/F49 facades.
  const surpriseApi = facade("surpriseRoom", ["open", "invite", "respond", "state", "reveal", "leave", "end"]);
  const favourApi = facade("favourLoop", ["offer", "claim", "done", "cancel", "state"]);
  const splitApi = facade("splitSettle", ["open", "share", "dispute", "edit", "state", "settle", "cancel"]);
  const pactApi = facade("promisePact", ["open", "join", "checkin", "state", "leave", "end"]);
  const drawApi = facade("fairDraw", ["open", "join", "reroll", "reveal", "state", "leave", "end"]);
  const borrowApi = facade("borrowBoard", ["post", "claim", "return", "confirm", "withdraw", "state"]);
  const poolApi = facade("momentPool", ["open", "join", "consent", "submit", "state", "withdraw", "leave", "end"]);
  const xGateApi = facade("xGates", ["x01Evaluate", "x01State", "x02Evaluate", "x02State",
    "x03Evaluate", "x03State", "x04Evaluate", "x04State",
    "x05Evaluate", "x05State", "g01Evaluate", "g01State",
    "g02Evaluate", "g02State", "g03Evaluate", "g03State"]);
  const presenceApi = facade("presence", ["setPresence",
    "setTyping", "clearTyping", "roomState"]);
  const scheduledApi = facade("scheduled", ["schedule",
    "reschedule", "cancel", "list"]);
  const chatControlsApi = facade("chatControls", ["set",
    "list", "save", "savedList"]);
  const moodApi = facade("mood", ["set", "list"]);
  const availabilityApi = facade("availability", ["set",
    "clear", "friends"]);
  const privacyApi = facade("privacy", ["exportPreview",
    "deletionPreview", "exportManifestPreview",
    "deletionSchedulePreview"]);
  const callsApi = facade("calls", ["incoming", "invite", "accept",
    "decline", "cancel", "hangup", "state", "signal", "signalPoll",
    "reconnect", "iceServers"]);
  const attachmentsApi = facade("attachments", ["reserve",
    "complete", "list", "remove", "grant", "redeemGrant"]);
  const pushTokensApi = facade("pushTokens",
    ["register", "unregister"]);
  const mlsApi = facade("mls", ["registerKeyPackage",
    "claimKeyPackage", "createGroup", "commit", "state",
    "queueWelcome", "claimWelcomes", "keyPackageStatus",
    "fetchCommits"]);
  const opEnabled = pin(flags, "opEnabled");
  const scopeFn = pin(session, "scope");
  const devicesFn = pin(session, "devices");
  const renameDeviceFn = pin(session, "renameDevice");
  const revokeDeviceFn = pin(session, "revokeDevice");
  const logoutFn = pin(session, "logout");
  const logoutAllFn = pin(session, "logoutAll");
  const listSessionsFn = pin(session, "listSessions");
  const admissionIdentity = pin(session, "admissionIdentity") ??
    scopeFn;
  const pinnedCall = (fn, access, data) => {
    if (typeof fn !== "function") reject("unavailable");
    return data === undefined ? fn(access) : fn(access, data);
  };
  const methods=new Map([
    ["friends", [[],(access)=>pinnedCall(relApi.profile,access)]],
    ["invite", [[],(access)=>pinnedCall(relApi.invite,access)]],
    ["accept", [["code"],(access,p)=>pinnedCall(relApi.accept,access,p.code)]],
    ["block", [["id"],(access,p)=>pinnedCall(relApi.block,access,p.id)]],
    ["unblock", [["id"],(access,p)=>pinnedCall(relApi.unblock,access,p.id)]],
    ["rooms", [[],(access)=>pinnedCall(relApi.rooms,access)]],
    ["inbox", [null,(access,p)=>pinnedCall(inboxApi.summary,access,p)]],
    ["sync_all", [null,(access,p)=>pinnedCall(inboxApi.syncAll,access,p)]],
    ["create", [null,(access,p)=>pinnedCall(relApi.create,access,p)]],
    ["send", [null,(access,p)=>pinnedCall(deliveryApi.send,access,p)]],
    ["edit", [null,(access,p)=>pinnedCall(deliveryApi.edit,access,p)]],
    ["delete", [null,(access,p)=>pinnedCall(deliveryApi.delete,access,p)]],
    ["heart", [null,(access,p)=>pinnedCall(deliveryApi.heart,access,p)]],
    ["reaction_set", [null,(access,p)=>pinnedCall(deliveryApi.reactionSet,access,p)]],
    ["branch_create", [null,(access,p)=>pinnedCall(branchesApi.create,access,p)]],
    ["branch_list", [null,(access,p)=>pinnedCall(branchesApi.list,access,p)]],
    ["branch_close", [null,(access,p)=>pinnedCall(branchesApi.close,access,p)]],
    ["branch_send", [null,(access,p)=>pinnedCall(branchesApi.send,access,p)]],
    ["branch_sync", [null,(access,p)=>pinnedCall(branchesApi.sync,access,p)]],
    ["branch_history", [null,(access,p)=>pinnedCall(branchesApi.history,access,p)]],
    ["sync", [null,(access,p)=>pinnedCall(deliveryApi.sync,access,p)]],
    ["history", [null,(access,p)=>pinnedCall(deliveryApi.history,access,p)]],
    ["history_jump", [null,(access,p)=>pinnedCall(deliveryApi.historyJump,access,p)]],
    ["read", [null,(access,p)=>pinnedCall(deliveryApi.read,access,p)]],
    ["remove", [null,(access,p)=>pinnedCall(deliveryApi.remove,access,p)]],
    ["add_member", [null,(access,p)=>pinnedCall(relApi.addMember,access,p)]],
    ["transfer_owner", [null,(access,p)=>pinnedCall(relApi.transferOwner,access,p)]],
    ["poll_create", [null,(access,p)=>pinnedCall(pollsApi.create,access,p)]],
    ["poll_vote", [null,(access,p)=>pinnedCall(pollsApi.vote,access,p)]],
    ["poll_close", [null,(access,p)=>pinnedCall(pollsApi.close,access,p)]],
    ["poll_get", [null,(access,p)=>pinnedCall(pollsApi.get,access,p)]],
    ["poll_convert", [null,(access,p)=>pinnedCall(pollsApi.convert,access,p)]],
    ["meetup_create", [null,(access,p)=>pinnedCall(meetupsApi.create,access,p)]],
    ["meetup_list", [null,(access,p)=>pinnedCall(meetupsApi.list,access,p)]],
    ["meetup_rsvp", [null,(access,p)=>pinnedCall(meetupsApi.rsvp,access,p)]],
    ["meetup_cancel", [null,(access,p)=>pinnedCall(meetupsApi.cancel,access,p)]],
    ["fairmeet_create", [null,(access,p)=>pinnedCall(fairMeetApi.create,access,p)]],
    ["fairmeet_list", [null,(access,p)=>pinnedCall(fairMeetApi.list,access,p)]],
    ["fairmeet_report", [null,(access,p)=>pinnedCall(fairMeetApi.report,access,p)]],
    ["fairmeet_get", [null,(access,p)=>pinnedCall(fairMeetApi.get,access,p)]],
    ["fairmeet_cancel", [null,(access,p)=>pinnedCall(fairMeetApi.cancel,access,p)]],
    ["date_set", [null,(access,p)=>pinnedCall(dateKeeperApi.set,access,p)]],
    ["date_list", [[],(access)=>pinnedCall(dateKeeperApi.list,access)]],
    ["date_delete", [null,(access,p)=>pinnedCall(dateKeeperApi.delete,access,p)]],
    ["date_remind_set", [null,(access,p)=>pinnedCall(dateKeeperApi.remindSet,access,p)]],
    ["date_timezone_set", [null,(access,p)=>pinnedCall(dateKeeperApi.timezoneSet,access,p)]],
    ["digest_get", [null,(access,p)=>pinnedCall(sinceLeftApi.get,access,p)]],
    ["digest_ack", [null,(access,p)=>pinnedCall(sinceLeftApi.ack,access,p)]],
    ["cover_offer", [null,(access,p)=>pinnedCall(claimCoverApi.offer,access,p)]],
    ["cover_claim", [null,(access,p)=>pinnedCall(claimCoverApi.claim,access,p)]],
    ["cover_accept", [null,(access,p)=>pinnedCall(claimCoverApi.accept,access,p)]],
    ["cover_decline", [null,(access,p)=>pinnedCall(claimCoverApi.decline,access,p)]],
    ["cover_end", [null,(access,p)=>pinnedCall(claimCoverApi.end,access,p)]],
    ["cover_list", [null,(access,p)=>pinnedCall(claimCoverApi.list,access,p)]],
    ["universe_consent_set", [null,(access,p)=>pinnedCall(universeApi.consentSet,access,p)]],
    ["universe_consent_list", [[],(access)=>pinnedCall(universeApi.consentList,access)]],
    ["universe_view", [[],(access)=>pinnedCall(universeApi.view,access)]],
    ["universe_appearance_set", [null,(access,p)=>pinnedCall(universeApi.appearanceSet,access,p)]],
    ["universe_appearance_list", [[],(access)=>pinnedCall(universeApi.appearanceList,access)]],
    ["circle_create", [null,(access,p)=>pinnedCall(homeCircleApi.create,access,p)]],
    ["circle_invite", [null,(access,p)=>pinnedCall(homeCircleApi.invite,access,p)]],
    ["circle_respond", [null,(access,p)=>pinnedCall(homeCircleApi.respond,access,p)]],
    ["circle_leave", [null,(access,p)=>pinnedCall(homeCircleApi.leave,access,p)]],
    ["circle_pause", [null,(access,p)=>pinnedCall(homeCircleApi.pause,access,p)]],
    ["circle_checkin", [null,(access,p)=>pinnedCall(homeCircleApi.checkin,access,p)]],
    ["circle_list", [[],(access)=>pinnedCall(homeCircleApi.list,access)]],
    ["circle_view", [null,(access,p)=>pinnedCall(homeCircleApi.view,access,p)]],
    ["circle_remind_set", [null,(access,p)=>pinnedCall(homeCircleApi.remindSet,access,p)]],
    ["circle_delete", [null,(access,p)=>pinnedCall(homeCircleApi.delete,access,p)]],
    ["sky_pref_set", [null,(access,p)=>pinnedCall(skyApi.set,access,p)]],
    ["sky_pref_get", [[],(access)=>pinnedCall(skyApi.get,access)]],
    ["focus_start", [null,(access,p)=>pinnedCall(focusApi.start,access,p)]],
    ["focus_end", [null,(access,p)=>pinnedCall(focusApi.end,access,p)]],
    ["focus_state", [[],access=>pinnedCall(focusApi.state,access)]],
    ["pulse_opt_in_set", [null,(access,p)=>pinnedCall(pulseApi.optInSet,access,p)]],
    ["pulse_send", [null,(access,p)=>pinnedCall(pulseApi.send,access,p)]],
    ["pulse_today", [[],access=>pinnedCall(pulseApi.today,access)]],
    ["echo_today", [null,(access,p)=>pinnedCall(echoApi.today,access,p)]],
    ["echo_submit", [null,(access,p)=>pinnedCall(echoApi.submit,access,p)]],
    ["echo_answers", [null,(access,p)=>pinnedCall(echoApi.answers,access,p)]],
    ["echo_delete", [null,(access,p)=>pinnedCall(echoApi.delete,access,p)]],
    ["wrapped_consent_set", [null,(access,p)=>pinnedCall(wrappedApi.consentSet,access,p)]],
    ["wrapped_consent_get", [[],(access)=>pinnedCall(wrappedApi.consentGet,access)]],
    ["wrapped_consented_friends", [[],(access)=>pinnedCall(wrappedApi.consentedFriends,access)]],
    ["thoughts_opt_in", [null,(access,p)=>pinnedCall(thoughtsApi.optIn,access,p)]],
    ["thoughts_state", [null,(access,p)=>pinnedCall(thoughtsApi.state,access,p)]],
    ["thoughts_update", [null,(access,p)=>pinnedCall(thoughtsApi.update,access,p)]],
    ["thoughts_revoke", [null,(access,p)=>pinnedCall(thoughtsApi.revoke,access,p)]],
    ["blind_open", [null,(access,p)=>pinnedCall(blindApi.open,access,p)]],
    ["blind_state", [null,(access,p)=>pinnedCall(blindApi.state,access,p)]],
    ["blind_commit", [null,(access,p)=>pinnedCall(blindApi.commit,access,p)]],
    ["blind_revoke", [null,(access,p)=>pinnedCall(blindApi.revoke,access,p)]],
    ["interactive_send", [null,(access,p)=>pinnedCall(deliveryApi.interactiveSend,access,p)]],
    ["interactive_respond", [null,(access,p)=>pinnedCall(deliveryApi.interactiveRespond,access,p)]],
    ["invisible_call_set", [null,(access,p)=>pinnedCall(invisibleCallApi.set,access,p)]],
    ["invisible_call_get", [[],(access)=>pinnedCall(invisibleCallApi.get,access)]],
    ["teleport_offer", [null,(access,p)=>pinnedCall(teleportApi.offer,access,p)]],
    ["teleport_pending", [[],(access)=>pinnedCall(teleportApi.pending,access)]],
    ["teleport_claim", [null,(access,p)=>pinnedCall(teleportApi.claim,access,p)]],
    ["teleport_cancel", [null,(access,p)=>pinnedCall(teleportApi.cancel,access,p)]],
    ["touch_opt_in_set", [null,(access,p)=>pinnedCall(touchApi.optInSet,access,p)]],
    ["touch_send", [null,(access,p)=>pinnedCall(touchApi.send,access,p)]],
    ["touch_inbox", [[],(access)=>pinnedCall(touchApi.inbox,access)]],
    ["touch_ack", [null,(access,p)=>pinnedCall(touchApi.ack,access,p)]],
    ["watch_start", [null,(access,p)=>pinnedCall(watchApi.start,access,p)]],
    ["watch_join", [null,(access,p)=>pinnedCall(watchApi.join,access,p)]],
    ["watch_control", [null,(access,p)=>pinnedCall(watchApi.control,access,p)]],
    ["watch_state", [null,(access,p)=>pinnedCall(watchApi.state,access,p)]],
    ["watch_leave", [null,(access,p)=>pinnedCall(watchApi.leave,access,p)]],
    ["ghost_send", [null,(access,p)=>pinnedCall(ghostApi.send,access,p)]],
    ["ghost_list", [null,(access,p)=>pinnedCall(ghostApi.list,access,p)]],
    ["ghost_revoke", [null,(access,p)=>pinnedCall(ghostApi.revoke,access,p)]],
    ["double_lock_opt_in", [null,(access,p)=>pinnedCall(doubleLockApi.optIn,access,p)]],
    ["double_lock_state", [null,(access,p)=>pinnedCall(doubleLockApi.state,access,p)]],
    ["double_lock_unlock", [null,(access,p)=>pinnedCall(doubleLockApi.unlock,access,p)]],
    ["double_lock_relock", [null,(access,p)=>pinnedCall(doubleLockApi.relock,access,p)]],
    ["double_lock_revoke", [null,(access,p)=>pinnedCall(doubleLockApi.revoke,access,p)]],
    ["layer_create", [null,(access,p)=>pinnedCall(layerApi.create,access,p)]],
    ["layer_list", [null,(access,p)=>pinnedCall(layerApi.list,access,p)]],
    ["layer_state", [null,(access,p)=>pinnedCall(layerApi.state,access,p)]],
    ["layer_consent", [null,(access,p)=>pinnedCall(layerApi.consent,access,p)]],
    ["layer_revoke", [null,(access,p)=>pinnedCall(layerApi.revoke,access,p)]],
    ["layer_close", [null,(access,p)=>pinnedCall(layerApi.close,access,p)]],
    ["vault_propose", [null,(access,p)=>pinnedCall(vaultApi.propose,access,p)]],
    ["vault_state", [null,(access,p)=>pinnedCall(vaultApi.state,access,p)]],
    ["vault_consent", [null,(access,p)=>pinnedCall(vaultApi.consent,access,p)]],
    ["vault_recovery_approve", [null,(access,p)=>pinnedCall(vaultApi.recoveryApprove,access,p)]],
    ["vault_recovery_cancel", [null,(access,p)=>pinnedCall(vaultApi.recoveryCancel,access,p)]],
    ["vault_revoke", [null,(access,p)=>pinnedCall(vaultApi.revoke,access,p)]],
    ["wish_set", [null,(access,p)=>pinnedCall(wishesApi.set,access,p)]],
    ["wish_state", [null,(access,p)=>pinnedCall(wishesApi.state,access,p)]],
    ["wish_clear", [null,(access,p)=>pinnedCall(wishesApi.clear,access,p)]],
    ["memory_opt_in_set", [null,(access,p)=>pinnedCall(memoryApi.optInSet,access,p)]],
    ["memory_add", [null,(access,p)=>pinnedCall(memoryApi.add,access,p)]],
    ["memory_list", [[],(access)=>pinnedCall(memoryApi.list,access)]],
    ["memory_delete", [null,(access,p)=>pinnedCall(memoryApi.remove,access,p)]],
    ["memory_search", [null,(access,p)=>pinnedCall(memorySearchApi.search,access,p)]],
    ["memory_search_save", [null,(access,p)=>pinnedCall(memorySearchApi.save,access,p)]],
    ["memory_search_list", [[],(access)=>pinnedCall(memorySearchApi.list,access)]],
    ["memory_search_delete", [null,(access,p)=>pinnedCall(memorySearchApi.remove,access,p)]],
    ["glossary_set", [null,(access,p)=>pinnedCall(translationApi.glossarySet,access,p)]],
    ["glossary_list", [[],(access)=>pinnedCall(translationApi.glossaryList,access)]],
    ["glossary_delete", [null,(access,p)=>pinnedCall(translationApi.glossaryDelete,access,p)]],
    ["translate_lookup", [null,(access,p)=>pinnedCall(translationApi.lookup,access,p)]],
    ["draft_offer", [null,(access,p)=>pinnedCall(draftApi.offer,access,p)]],
    ["draft_list", [[],(access)=>pinnedCall(draftApi.list,access)]],
    ["draft_claim", [null,(access,p)=>pinnedCall(draftApi.claim,access,p)]],
    ["draft_cancel", [null,(access,p)=>pinnedCall(draftApi.cancel,access,p)]],
    ["switch_propose", [null,(access,p)=>pinnedCall(switchApi.propose,access,p)]],
    ["switch_state", [null,(access,p)=>pinnedCall(switchApi.state,access,p)]],
    ["switch_vote", [null,(access,p)=>pinnedCall(switchApi.vote,access,p)]],
    ["switch_unvote", [null,(access,p)=>pinnedCall(switchApi.unvote,access,p)]],
    ["switch_cancel", [null,(access,p)=>pinnedCall(switchApi.cancel,access,p)]],
    ["said_open", [null,(access,p)=>pinnedCall(saidApi.open,access,p)]],
    ["said_join", [null,(access,p)=>pinnedCall(saidApi.join,access,p)]],
    ["said_submit", [null,(access,p)=>pinnedCall(saidApi.submit,access,p)]],
    ["said_start", [null,(access,p)=>pinnedCall(saidApi.start,access,p)]],
    ["said_state", [null,(access,p)=>pinnedCall(saidApi.state,access,p)]],
    ["said_guess", [null,(access,p)=>pinnedCall(saidApi.guess,access,p)]],
    ["said_reveal", [null,(access,p)=>pinnedCall(saidApi.reveal,access,p)]],
    ["said_next", [null,(access,p)=>pinnedCall(saidApi.next,access,p)]],
    ["said_leave", [null,(access,p)=>pinnedCall(saidApi.leave,access,p)]],
    ["said_end", [null,(access,p)=>pinnedCall(saidApi.end,access,p)]],
    ["joke_propose", [null,(access,p)=>pinnedCall(jokeApi.propose,access,p)]],
    ["joke_consent", [null,(access,p)=>pinnedCall(jokeApi.consent,access,p)]],
    ["joke_list", [null,(access,p)=>pinnedCall(jokeApi.list,access,p)]],
    ["joke_withdraw", [null,(access,p)=>pinnedCall(jokeApi.withdraw,access,p)]],
    ["mic_open", [null,(access,p)=>pinnedCall(micApi.open,access,p)]],
    ["mic_join", [null,(access,p)=>pinnedCall(micApi.join,access,p)]],
    ["mic_start", [null,(access,p)=>pinnedCall(micApi.start,access,p)]],
    ["mic_state", [null,(access,p)=>pinnedCall(micApi.state,access,p)]],
    ["mic_pass", [null,(access,p)=>pinnedCall(micApi.pass,access,p)]],
    ["mic_leave", [null,(access,p)=>pinnedCall(micApi.leave,access,p)]],
    ["mic_end", [null,(access,p)=>pinnedCall(micApi.end,access,p)]],
    ["minute_open", [null,(access,p)=>pinnedCall(minuteApi.open,access,p)]],
    ["minute_join", [null,(access,p)=>pinnedCall(minuteApi.join,access,p)]],
    ["minute_clip", [null,(access,p)=>pinnedCall(minuteApi.clip,access,p)]],
    ["minute_start", [null,(access,p)=>pinnedCall(minuteApi.start,access,p)]],
    ["minute_state", [null,(access,p)=>pinnedCall(minuteApi.state,access,p)]],
    ["minute_withdraw", [null,(access,p)=>pinnedCall(minuteApi.withdraw,access,p)]],
    ["minute_leave", [null,(access,p)=>pinnedCall(minuteApi.leave,access,p)]],
    ["minute_end", [null,(access,p)=>pinnedCall(minuteApi.end,access,p)]],
    ["table_open", [null,(access,p)=>pinnedCall(tableApi.open,access,p)]],
    ["table_list", [null,(access,p)=>pinnedCall(tableApi.list,access,p)]],
    ["table_join", [null,(access,p)=>pinnedCall(tableApi.join,access,p)]],
    ["table_state", [null,(access,p)=>pinnedCall(tableApi.state,access,p)]],
    ["table_note", [null,(access,p)=>pinnedCall(tableApi.note,access,p)]],
    ["table_leave", [null,(access,p)=>pinnedCall(tableApi.leave,access,p)]],
    ["table_close", [null,(access,p)=>pinnedCall(tableApi.close,access,p)]],
    ["bluff_open", [null,(access,p)=>pinnedCall(bluffApi.open,access,p)]],
    ["bluff_join", [null,(access,p)=>pinnedCall(bluffApi.join,access,p)]],
    ["bluff_vote", [null,(access,p)=>pinnedCall(bluffApi.vote,access,p)]],
    ["bluff_state", [null,(access,p)=>pinnedCall(bluffApi.state,access,p)]],
    ["bluff_reveal", [null,(access,p)=>pinnedCall(bluffApi.reveal,access,p)]],
    ["bluff_leave", [null,(access,p)=>pinnedCall(bluffApi.leave,access,p)]],
    ["bluff_end", [null,(access,p)=>pinnedCall(bluffApi.end,access,p)]],
    ["shield_post", [null,(access,p)=>pinnedCall(shieldApi.post,access,p)]],
    ["shield_list", [null,(access,p)=>pinnedCall(shieldApi.list,access,p)]],
    ["shield_state", [null,(access,p)=>pinnedCall(shieldApi.state,access,p)]],
    ["shield_release", [null,(access,p)=>pinnedCall(shieldApi.release,access,p)]],
    ["shield_withdraw", [null,(access,p)=>pinnedCall(shieldApi.withdraw,access,p)]],
    ["verse_open", [null,(access,p)=>pinnedCall(verseApi.open,access,p)]],
    ["verse_join", [null,(access,p)=>pinnedCall(verseApi.join,access,p)]],
    ["verse_scene", [null,(access,p)=>pinnedCall(verseApi.scene,access,p)]],
    ["verse_ack", [null,(access,p)=>pinnedCall(verseApi.ack,access,p)]],
    ["verse_state", [null,(access,p)=>pinnedCall(verseApi.state,access,p)]],
    ["verse_leave", [null,(access,p)=>pinnedCall(verseApi.leave,access,p)]],
    ["verse_end", [null,(access,p)=>pinnedCall(verseApi.end,access,p)]],
    ["fusion_open", [null,(access,p)=>pinnedCall(fusionApi.open,access,p)]],
    ["fusion_join", [null,(access,p)=>pinnedCall(fusionApi.join,access,p)]],
    ["fusion_sample", [null,(access,p)=>pinnedCall(fusionApi.sample,access,p)]],
    ["fusion_state", [null,(access,p)=>pinnedCall(fusionApi.state,access,p)]],
    ["fusion_leave", [null,(access,p)=>pinnedCall(fusionApi.leave,access,p)]],
    ["fusion_end", [null,(access,p)=>pinnedCall(fusionApi.end,access,p)]],
    ["shot_open", [null,(access,p)=>pinnedCall(shotApi.open,access,p)]],
    ["shot_join", [null,(access,p)=>pinnedCall(shotApi.join,access,p)]],
    ["shot_offer", [null,(access,p)=>pinnedCall(shotApi.offer,access,p)]],
    ["shot_consent", [null,(access,p)=>pinnedCall(shotApi.consent,access,p)]],
    ["shot_state", [null,(access,p)=>pinnedCall(shotApi.state,access,p)]],
    ["shot_withdraw", [null,(access,p)=>pinnedCall(shotApi.withdraw,access,p)]],
    ["shot_leave", [null,(access,p)=>pinnedCall(shotApi.leave,access,p)]],
    ["shot_end", [null,(access,p)=>pinnedCall(shotApi.end,access,p)]],
    ["mesh_optin", [null,(access,p)=>pinnedCall(meshApi.optin,access,p)]],
    ["mesh_optout", [null,(access,p)=>pinnedCall(meshApi.optout,access,p)]],
    ["mesh_post", [null,(access,p)=>pinnedCall(meshApi.post,access,p)]],
    ["mesh_claim", [null,(access,p)=>pinnedCall(meshApi.claim,access,p)]],
    ["mesh_deliver", [null,(access,p)=>pinnedCall(meshApi.deliver,access,p)]],
    ["mesh_inbox", [null,(access,p)=>pinnedCall(meshApi.inbox,access,p)]],
    ["mesh_ack", [null,(access,p)=>pinnedCall(meshApi.ack,access,p)]],
    ["mesh_state", [null,(access,p)=>pinnedCall(meshApi.state,access,p)]],
    ["mesh_withdraw", [null,(access,p)=>pinnedCall(meshApi.withdraw,access,p)]],
    ["mystery_open", [null,(access,p)=>pinnedCall(mysteryApi.open,access,p)]],
    ["mystery_join", [null,(access,p)=>pinnedCall(mysteryApi.join,access,p)]],
    ["mystery_post", [null,(access,p)=>pinnedCall(mysteryApi.post,access,p)]],
    ["mystery_state", [null,(access,p)=>pinnedCall(mysteryApi.state,access,p)]],
    ["mystery_leave", [null,(access,p)=>pinnedCall(mysteryApi.leave,access,p)]],
    ["mystery_end", [null,(access,p)=>pinnedCall(mysteryApi.end,access,p)]],
    ["surprise_open", [null,(access,p)=>pinnedCall(surpriseApi.open,access,p)]],
    ["surprise_invite", [null,(access,p)=>pinnedCall(surpriseApi.invite,access,p)]],
    ["surprise_respond", [null,(access,p)=>pinnedCall(surpriseApi.respond,access,p)]],
    ["surprise_state", [null,(access,p)=>pinnedCall(surpriseApi.state,access,p)]],
    ["surprise_reveal", [null,(access,p)=>pinnedCall(surpriseApi.reveal,access,p)]],
    ["surprise_leave", [null,(access,p)=>pinnedCall(surpriseApi.leave,access,p)]],
    ["surprise_end", [null,(access,p)=>pinnedCall(surpriseApi.end,access,p)]],
    ["favour_offer", [null,(access,p)=>pinnedCall(favourApi.offer,access,p)]],
    ["favour_claim", [null,(access,p)=>pinnedCall(favourApi.claim,access,p)]],
    ["favour_done", [null,(access,p)=>pinnedCall(favourApi.done,access,p)]],
    ["favour_cancel", [null,(access,p)=>pinnedCall(favourApi.cancel,access,p)]],
    ["favour_state", [null,(access,p)=>pinnedCall(favourApi.state,access,p)]],
    ["split_open", [null,(access,p)=>pinnedCall(splitApi.open,access,p)]],
    ["split_share", [null,(access,p)=>pinnedCall(splitApi.share,access,p)]],
    ["split_dispute", [null,(access,p)=>pinnedCall(splitApi.dispute,access,p)]],
    ["split_edit", [null,(access,p)=>pinnedCall(splitApi.edit,access,p)]],
    ["split_state", [null,(access,p)=>pinnedCall(splitApi.state,access,p)]],
    ["split_settle", [null,(access,p)=>pinnedCall(splitApi.settle,access,p)]],
    ["split_cancel", [null,(access,p)=>pinnedCall(splitApi.cancel,access,p)]],
    ["pact_open", [null,(access,p)=>pinnedCall(pactApi.open,access,p)]],
    ["pact_join", [null,(access,p)=>pinnedCall(pactApi.join,access,p)]],
    ["pact_checkin", [null,(access,p)=>pinnedCall(pactApi.checkin,access,p)]],
    ["pact_state", [null,(access,p)=>pinnedCall(pactApi.state,access,p)]],
    ["pact_leave", [null,(access,p)=>pinnedCall(pactApi.leave,access,p)]],
    ["pact_end", [null,(access,p)=>pinnedCall(pactApi.end,access,p)]],
    ["draw_open", [null,(access,p)=>pinnedCall(drawApi.open,access,p)]],
    ["draw_join", [null,(access,p)=>pinnedCall(drawApi.join,access,p)]],
    ["draw_reroll", [null,(access,p)=>pinnedCall(drawApi.reroll,access,p)]],
    ["draw_reveal", [null,(access,p)=>pinnedCall(drawApi.reveal,access,p)]],
    ["draw_state", [null,(access,p)=>pinnedCall(drawApi.state,access,p)]],
    ["draw_leave", [null,(access,p)=>pinnedCall(drawApi.leave,access,p)]],
    ["draw_end", [null,(access,p)=>pinnedCall(drawApi.end,access,p)]],
    ["borrow_post", [null,(access,p)=>pinnedCall(borrowApi.post,access,p)]],
    ["borrow_claim", [null,(access,p)=>pinnedCall(borrowApi.claim,access,p)]],
    ["borrow_return", [null,(access,p)=>pinnedCall(borrowApi.return,access,p)]],
    ["borrow_confirm", [null,(access,p)=>pinnedCall(borrowApi.confirm,access,p)]],
    ["borrow_withdraw", [null,(access,p)=>pinnedCall(borrowApi.withdraw,access,p)]],
    ["borrow_state", [null,(access,p)=>pinnedCall(borrowApi.state,access,p)]],
    ["pool_open", [null,(access,p)=>pinnedCall(poolApi.open,access,p)]],
    ["pool_join", [null,(access,p)=>pinnedCall(poolApi.join,access,p)]],
    ["pool_consent", [null,(access,p)=>pinnedCall(poolApi.consent,access,p)]],
    ["pool_submit", [null,(access,p)=>pinnedCall(poolApi.submit,access,p)]],
    ["pool_state", [null,(access,p)=>pinnedCall(poolApi.state,access,p)]],
    ["pool_withdraw", [null,(access,p)=>pinnedCall(poolApi.withdraw,access,p)]],
    ["pool_leave", [null,(access,p)=>pinnedCall(poolApi.leave,access,p)]],
    ["pool_end", [null,(access,p)=>pinnedCall(poolApi.end,access,p)]],
    ["x01_evaluate", [null,(access,p)=>pinnedCall(xGateApi.x01Evaluate,access,p)]],
    ["x01_state", [null,(access,p)=>pinnedCall(xGateApi.x01State,access,p)]],
    ["x02_evaluate", [null,(access,p)=>pinnedCall(xGateApi.x02Evaluate,access,p)]],
    ["x02_state", [null,(access,p)=>pinnedCall(xGateApi.x02State,access,p)]],
    ["x03_evaluate", [null,(access,p)=>pinnedCall(xGateApi.x03Evaluate,access,p)]],
    ["x03_state", [null,(access,p)=>pinnedCall(xGateApi.x03State,access,p)]],
    ["x04_evaluate", [null,(access,p)=>pinnedCall(xGateApi.x04Evaluate,access,p)]],
    ["x04_state", [null,(access,p)=>pinnedCall(xGateApi.x04State,access,p)]],
    ["x05_evaluate", [null,(access,p)=>pinnedCall(xGateApi.x05Evaluate,access,p)]],
    ["x05_state", [null,(access,p)=>pinnedCall(xGateApi.x05State,access,p)]],
    ["g01_evaluate", [null,(access,p)=>pinnedCall(xGateApi.g01Evaluate,access,p)]],
    ["g01_state", [null,(access,p)=>pinnedCall(xGateApi.g01State,access,p)]],
    ["g02_evaluate", [null,(access,p)=>pinnedCall(xGateApi.g02Evaluate,access,p)]],
    ["g02_state", [null,(access,p)=>pinnedCall(xGateApi.g02State,access,p)]],
    ["g03_evaluate", [null,(access,p)=>pinnedCall(xGateApi.g03Evaluate,access,p)]],
    ["g03_state", [null,(access,p)=>pinnedCall(xGateApi.g03State,access,p)]],
    ["scope", [[],(access)=>pinnedCall(scopeFn,access)]],
    ["devices", [[],(access)=>pinnedCall(devicesFn,access)]],
    ["device_rename", [["id","label"],(access,p)=>{ if(typeof renameDeviceFn!=="function") reject("unavailable"); return renameDeviceFn(access,p.id,p.label); }]],
    ["device_revoke", [["id"],(access,p)=>pinnedCall(revokeDeviceFn,access,p.id)]],
    ["presence_set", [null,(access,p)=>pinnedCall(presenceApi.setPresence,access,p)]],
    ["typing_set", [null,(access,p)=>pinnedCall(presenceApi.setTyping,access,p)]],
    ["typing_clear", [null,(access,p)=>pinnedCall(presenceApi.clearTyping,access,p)]],
    ["room_state", [null,(access,p)=>pinnedCall(presenceApi.roomState,access,p)]],
    ["schedule", [null,(access,p)=>pinnedCall(scheduledApi.schedule,access,p)]],
    ["schedule_reschedule", [null,(access,p)=>pinnedCall(scheduledApi.reschedule,access,p)]],
    ["schedule_cancel", [null,(access,p)=>pinnedCall(scheduledApi.cancel,access,p)]],
    ["schedule_list", [[],(access)=>pinnedCall(scheduledApi.list,access)]],
    ["chat_pref_set", [null,(access,p)=>pinnedCall(chatControlsApi.set,access,p)]],
    ["chat_pref_list", [[],(access)=>pinnedCall(chatControlsApi.list,access)]],
    ["saved_set", [null,(access,p)=>pinnedCall(chatControlsApi.save,access,p)]],
    ["saved_list", [[],(access)=>pinnedCall(chatControlsApi.savedList,access)]],
    ["mood_set", [null,(access,p)=>pinnedCall(moodApi.set,access,p)]],
    ["mood_list", [[],(access)=>pinnedCall(moodApi.list,access)]],
    ["call_incoming", [[],(access)=>pinnedCall(callsApi.incoming,access)]],
    ["call_invite", [null,(access,p)=>pinnedCall(callsApi.invite,access,p)]],
    ["call_accept", [null,(access,p)=>pinnedCall(callsApi.accept,access,p)]],
    ["call_decline", [null,(access,p)=>pinnedCall(callsApi.decline,access,p)]],
    ["call_cancel", [null,(access,p)=>pinnedCall(callsApi.cancel,access,p)]],
    ["call_hangup", [null,(access,p)=>pinnedCall(callsApi.hangup,access,p)]],
    ["call_state", [null,(access,p)=>pinnedCall(callsApi.state,access,p)]],
    ["call_signal", [null,(access,p)=>pinnedCall(callsApi.signal,access,p)]],
    ["call_signal_poll", [null,(access,p)=>pinnedCall(callsApi.signalPoll,access,p)]],
    ["call_reconnect", [null,(access,p)=>pinnedCall(callsApi.reconnect,access,p)]],
    ["call_ice_servers", [null,(access,p)=>pinnedCall(callsApi.iceServers,access,p)]],
    ["availability_set", [null,(access,p)=>pinnedCall(availabilityApi.set,access,p)]],
    ["availability_clear", [null,(access,p)=>pinnedCall(availabilityApi.clear,access,p)]],
    ["availability_friends", [[],access=>pinnedCall(availabilityApi.friends,access)]],
    ["attachment_reserve", [null,(access,p)=>pinnedCall(attachmentsApi.reserve,access,p)]],
    ["attachment_complete", [null,(access,p)=>pinnedCall(attachmentsApi.complete,access,p)]],
    ["attachment_list", [null,(access,p)=>pinnedCall(attachmentsApi.list,access,p)]],
    ["attachment_remove", [null,(access,p)=>pinnedCall(attachmentsApi.remove,access,p)]],
    ["attachment_grant", [null,(access,p)=>pinnedCall(attachmentsApi.grant,access,p)]],
    ["attachment_grant_redeem", [null,(access,p)=>pinnedCall(attachmentsApi.redeemGrant,access,p)]],
    ["push_register", [null,(access,p)=>pinnedCall(pushTokensApi.register,access,p)]],
    ["push_unregister", [null,(access,p)=>pinnedCall(pushTokensApi.unregister,access,p)]],
    ["mls_key_package_register", [null,(access,p)=>pinnedCall(mlsApi.registerKeyPackage,access,p)]],
    ["mls_key_package_claim", [null,(access,p)=>pinnedCall(mlsApi.claimKeyPackage,access,p)]],
    ["mls_group_create", [null,(access,p)=>pinnedCall(mlsApi.createGroup,access,p)]],
    ["mls_commit", [null,(access,p)=>pinnedCall(mlsApi.commit,access,p)]],
    ["mls_state", [null,(access,p)=>pinnedCall(mlsApi.state,access,p)]],
    ["mls_welcome_queue", [null,(access,p)=>pinnedCall(mlsApi.queueWelcome,access,p)]],
    ["mls_welcome_claim", [[],(access)=>pinnedCall(mlsApi.claimWelcomes,access)]],
    ["mls_key_package_status", [[],(access)=>pinnedCall(mlsApi.keyPackageStatus,access)]],
    ["mls_commit_fetch", [null,(access,p)=>pinnedCall(mlsApi.fetchCommits,access,p)]],
    ["account_export_preview", [[],(access)=>pinnedCall(privacyApi.exportPreview,access)]],
    ["account_deletion_preview", [[],(access)=>pinnedCall(privacyApi.deletionPreview,access)]],
    ["account_export_manifest_preview", [[],(access)=>pinnedCall(privacyApi.exportManifestPreview,access)]],
    ["account_deletion_schedule_preview", [[],(access)=>pinnedCall(privacyApi.deletionSchedulePreview,access)]],
    ["logout", [[],async access=>{ if(typeof logoutFn!=="function") reject("unavailable"); await logoutFn(access); return {}; }]],
    ["logout_all", [[],(access)=>pinnedCall(logoutAllFn,access)]],
    ["sessions_list", [[],(access)=>pinnedCall(listSessionsFn,access)]],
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
    pulse_opt_in_set: 20, pulse_send: 20, pulse_today: 60,
    history_jump: 60,
    echo_today: 60, echo_submit: 20, echo_answers: 60,
    echo_delete: 20,
    wrapped_consent_set: 20, wrapped_consent_get: 60,
    wrapped_consented_friends: 60,
    // B50-B F01: state/update poll at the contract 4/s cap
    // (in-module 250 ms gap also enforced); opt-in/revoke rare.
    thoughts_opt_in: 20, thoughts_state: 240,
    thoughts_update: 240, thoughts_revoke: 20,
    // B51-B F12/F19: open/commit/revoke rare, state polls
    // at room_state parity, interactive at send parity
    // (contract propose 60/min for interaction events).
    blind_open: 20, blind_state: 60,
    blind_commit: 20, blind_revoke: 20,
    interactive_send: 60, interactive_respond: 60,
    invisible_call_set: 20, invisible_call_get: 60,
    teleport_offer: 20, teleport_pending: 60,
    teleport_claim: 20, teleport_cancel: 20,
    // B53-B: touch send/inbox poll at typing parity, watch
    // state polls at room_state parity, ghost at send
    // parity, wish set rare (anti-probing) + state poll.
    touch_opt_in_set: 20, touch_send: 60, touch_inbox: 60,
    touch_ack: 60,
    watch_start: 10, watch_join: 20, watch_control: 60,
    watch_state: 60, watch_leave: 20,
    ghost_send: 60, ghost_list: 60, ghost_revoke: 20,
    // B62-B F03: consent/unlock rare, state at room parity.
    double_lock_opt_in: 20, double_lock_state: 60,
    double_lock_unlock: 20, double_lock_relock: 20,
    double_lock_revoke: 20,
    // B63-B F13/F24: create/propose rare, consent/approve/
    // revoke/close/cancel at consent parity, list/state poll.
    layer_create: 10, layer_list: 60, layer_state: 60,
    layer_consent: 20, layer_revoke: 20, layer_close: 20,
    vault_propose: 10, vault_state: 60, vault_consent: 20,
    vault_recovery_approve: 20, vault_recovery_cancel: 20,
    vault_revoke: 20,
    wish_set: 10, wish_state: 60, wish_clear: 10,
    memory_opt_in_set: 20, memory_add: 30,
    memory_list: 60, memory_delete: 20,
    memory_search: 60, memory_search_save: 20,
    memory_search_list: 60, memory_search_delete: 20,
    glossary_set: 30, glossary_list: 60,
    glossary_delete: 20, translate_lookup: 60,
    draft_offer: 20, draft_list: 60, draft_claim: 20,
    draft_cancel: 20,
    switch_propose: 20, switch_state: 60,
    switch_vote: 30, switch_unvote: 20,
    switch_cancel: 20,
    said_open: 20, said_join: 30, said_submit: 30,
    said_start: 20, said_state: 60, said_guess: 30,
    said_reveal: 20, said_next: 20, said_leave: 20,
    said_end: 20,
    joke_propose: 30, joke_consent: 30, joke_list: 60,
    joke_withdraw: 20,
    mic_open: 20, mic_join: 30, mic_start: 20,
    mic_state: 60, mic_pass: 30, mic_leave: 20,
    mic_end: 20,
    minute_open: 20, minute_join: 30, minute_clip: 30,
    minute_start: 20, minute_state: 60,
    minute_withdraw: 20, minute_leave: 20,
    minute_end: 20,
    table_open: 20, table_list: 60, table_join: 30,
    table_state: 60, table_note: 30, table_leave: 20,
    table_close: 20,
    bluff_open: 20, bluff_join: 30, bluff_vote: 30,
    bluff_state: 60, bluff_reveal: 20, bluff_leave: 20,
    bluff_end: 20,
    shield_post: 20, shield_list: 60, shield_state: 60,
    shield_release: 20, shield_withdraw: 20,
    verse_open: 20, verse_join: 30, verse_scene: 30, verse_ack: 30, verse_state: 60, verse_leave: 20, verse_end: 20,
    fusion_open: 20, fusion_join: 30, fusion_sample: 30, fusion_state: 60, fusion_leave: 20, fusion_end: 20,
    shot_open: 20, shot_join: 30, shot_offer: 30, shot_consent: 30, shot_state: 60, shot_withdraw: 20, shot_leave: 20, shot_end: 20,
    mesh_optin: 20, mesh_optout: 20, mesh_post: 30, mesh_claim: 30, mesh_deliver: 30, mesh_inbox: 60, mesh_ack: 30, mesh_state: 60, mesh_withdraw: 20,
    mystery_open: 20, mystery_join: 30, mystery_post: 30, mystery_state: 60, mystery_leave: 20, mystery_end: 20,
    surprise_open: 20, surprise_invite: 30, surprise_respond: 30, surprise_state: 60, surprise_reveal: 20, surprise_leave: 20, surprise_end: 20,
    favour_offer: 20, favour_claim: 30, favour_done: 30, favour_cancel: 20, favour_state: 60,
    split_open: 20, split_share: 30, split_dispute: 30, split_edit: 30, split_state: 60, split_settle: 20, split_cancel: 20,
    pact_open: 20, pact_join: 30, pact_checkin: 30, pact_state: 60, pact_leave: 20, pact_end: 20,
    draw_open: 20, draw_join: 30, draw_reroll: 20, draw_reveal: 20, draw_state: 60, draw_leave: 20, draw_end: 20,
    borrow_post: 20, borrow_claim: 30, borrow_return: 30, borrow_confirm: 30, borrow_withdraw: 20, borrow_state: 60,
    pool_open: 20, pool_join: 30, pool_consent: 30, pool_submit: 30, pool_state: 60, pool_withdraw: 20, pool_leave: 20, pool_end: 20,
    x01_evaluate: 10, x01_state: 60, x02_evaluate: 10, x02_state: 60,
    x03_evaluate: 10, x03_state: 60, x04_evaluate: 10, x04_state: 60, x05_evaluate: 10, x05_state: 60, g01_evaluate: 10, g01_state: 60, g02_evaluate: 10, g02_state: 60, g03_evaluate: 10, g03_state: 60,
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
    // B48-B F11: history_jump shares the history rate bucket
    // (contract pin), so alternating ops cannot double the
    // history-page allowance.
    const bucketOp = PRIVACY_PREVIEW_OPS.has(op)
      ? "account_privacy_preview"
      : op === "history_jump" ? "history" : op;
    if (!limit || typeof access !== "string") return;
    let identity = null;
    let malformedIdentity = false;
    try {
      // B51-C: pinned identity; no usable identity fn is the
      // unauthenticated path below, never a raw crash.
      const principal = admissionIdentity
        ? await admissionIdentity(access) : null;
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
    call_state: ["id"], call_reconnect: ["id", "reconnecting"],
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
    pulse_opt_in_set: ["on"],
    pulse_send: ["clientId","kind","clientAt"],
    history_jump: ["room","at"],
    echo_today: ["room","rev"],
    echo_submit: ["room","rev","clientId","answer","clientAt"],
    echo_answers: ["room","rev"],
    echo_delete: ["room","clientId"],
    wrapped_consent_set: ["sources","clientAt"],
    thoughts_opt_in: ["room","rev"],
    thoughts_state: ["room"],
    thoughts_update: ["room","rev","seq","text"],
    thoughts_revoke: ["room"],
    blind_open: ["room","rev","clientId"],
    blind_state: ["room"],
    blind_commit: ["room","round","rev","clientId","envelope"],
    blind_revoke: ["room"],
    interactive_send: ["room","rev","clientId","envelope","reply"],
    interactive_respond: ["room","rev","clientId","target","envelope"],
    invisible_call_set: ["invisible","joinMuted","clientAt"],
    teleport_offer: ["call","targetDevice","clientId"],
    teleport_claim: ["handover","token"],
    teleport_cancel: ["handover"],
    touch_opt_in_set: ["on"],
    touch_send: ["to","kind","intensity","clientId"],
    touch_ack: ["id"],
    watch_start: ["room","rev","clientId","mediaRef"],
    watch_join: ["room"],
    watch_control: ["room","playing","positionMs",
      "ratePermille","expectedVersion"],
    watch_state: ["room"], watch_leave: ["room"],
    ghost_send: ["room","rev","clientId","envelope",
      "ttlSeconds"],
    ghost_list: ["room"], ghost_revoke: ["id"],
    double_lock_opt_in: ["room", "rev"],
    double_lock_state: ["room"], double_lock_unlock: ["room"],
    double_lock_relock: ["room"], double_lock_revoke: ["room"],
    layer_create: ["room", "rev", "audience"],
    layer_list: ["room"], layer_state: ["room", "layer"],
    layer_consent: ["room", "layer", "rev"],
    layer_revoke: ["room", "layer"],
    layer_close: ["room", "layer"],
    vault_propose: ["room", "rev", "threshold"],
    vault_state: ["room"], vault_consent: ["room", "rev"],
    vault_recovery_approve: ["room"],
    vault_recovery_cancel: ["room"], vault_revoke: ["room"],
    wish_set: ["to","wish","clientId"],
    wish_state: ["to"], wish_clear: ["to"],
    memory_opt_in_set: ["on"],
    memory_add: ["clientId","kind","title","note","sourceRef"],
    memory_delete: ["id"],
    memory_search: ["query","limit"],
    memory_search_save: ["clientId","query"],
    memory_search_delete: ["id"],
    glossary_set: ["clientId","sourceLang","targetLang","sourceText","targetText"],
    glossary_delete: ["id"],
    translate_lookup: ["sourceLang","targetLang","text"],
    draft_offer: ["clientId","label","envelope","ttlSeconds"],
    draft_claim: ["id"], draft_cancel: ["id"],
    switch_propose: ["room","clientId","topic","threshold","ttlSeconds"],
    switch_state: ["room"],
    switch_vote: ["room","proposal","clientId"],
    switch_unvote: ["room","proposal"],
    switch_cancel: ["room","proposal"],
    said_open: ["room","clientId","ttlSeconds"],
    said_join: ["room","session","clientId"],
    said_submit: ["room","session","clientId","quote"],
    said_start: ["room","session"],
    said_state: ["room","session"],
    said_guess: ["room","session","clientId","guess"],
    said_reveal: ["room","session"],
    said_next: ["room","session"],
    said_leave: ["room","session"],
    said_end: ["room","session"],
    joke_propose: ["room","clientId","term","meaning","subject"],
    joke_consent: ["room","entry","clientId"],
    joke_list: ["room"],
    joke_withdraw: ["room","entry"],
    mic_open: ["room","clientId","ttlSeconds"],
    mic_join: ["room","session","clientId"],
    mic_start: ["room","session"],
    mic_state: ["room","session"],
    mic_pass: ["room","session","clientId","note"],
    mic_leave: ["room","session"],
    mic_end: ["room","session"],
    minute_open: ["room","clientId","ttlSeconds"],
    minute_join: ["room","session","clientId"],
    minute_clip: ["room","session","clientId","token","consent"],
    minute_start: ["room","session"],
    minute_state: ["room","session"],
    minute_withdraw: ["room","session"],
    minute_leave: ["room","session"],
    minute_end: ["room","session"],
    table_open: ["room","clientId","name","ttlSeconds"],
    table_list: ["room"],
    table_join: ["room","table","clientId"],
    table_state: ["room","table"],
    table_note: ["room","table","clientId","note"],
    table_leave: ["room","table"],
    table_close: ["room","table"],
    bluff_open: ["room","clientId","statement","truth","ttlSeconds"],
    bluff_join: ["room","round","clientId"],
    bluff_vote: ["room","round","clientId","choice"],
    bluff_state: ["room","round"],
    bluff_reveal: ["room","round"],
    bluff_leave: ["room","round"],
    bluff_end: ["room","round"],
    shield_post: ["room","clientId","label","body","unlockAt"],
    shield_list: ["room"],
    shield_state: ["room","shield"],
    shield_release: ["room","shield"],
    shield_withdraw: ["room","shield"],
    verse_open: ["room","clientId","ttlSeconds"],
    verse_join: ["room","session","clientId"],
    verse_scene: ["room","session","clientId","scene"],
    verse_ack: ["room","session","seq"],
    verse_state: ["room","session"],
    verse_leave: ["room","session"],
    verse_end: ["room","session"],
    fusion_open: ["room","clientId","ttlSeconds"],
    fusion_join: ["room","session","clientId"],
    fusion_sample: ["room","session","clientId","offsetMs","driftMs"],
    fusion_state: ["room","session"],
    fusion_leave: ["room","session"],
    fusion_end: ["room","session"],
    shot_open: ["room","clientId","label","ttlSeconds"],
    shot_join: ["room","session","clientId"],
    shot_offer: ["room","session","clientId","photoRef"],
    shot_consent: ["room","session","consent"],
    shot_state: ["room","session"],
    shot_withdraw: ["room","session"],
    shot_leave: ["room","session"],
    shot_end: ["room","session"],
    mesh_optin: ["mode","batteryBudgetPct"],
    mesh_optout: [],
    mesh_post: ["recipient","clientId","payload","maxHops","ttlSeconds"],
    mesh_claim: ["envelope"],
    mesh_deliver: ["envelope"],
    mesh_inbox: [],
    mesh_ack: ["envelope"],
    mesh_state: ["envelope"],
    mesh_withdraw: ["envelope"],
    mystery_open: ["room","clientId","ttlSeconds"],
    mystery_join: ["room","session","clientId"],
    mystery_post: ["room","session","clientId","body"],
    mystery_state: ["room","session"],
    mystery_leave: ["room","session"],
    mystery_end: ["room","session"],
    surprise_open: ["room","clientId","label","ttlSeconds"],
    surprise_invite: ["room","session","clientId","invitee"],
    surprise_respond: ["room","session","accept"],
    surprise_state: ["room","session"],
    surprise_reveal: ["room","session"],
    surprise_leave: ["room","session"],
    surprise_end: ["room","session"],
    favour_offer: ["room","clientId","label","ttlSeconds"],
    favour_claim: ["room","favour","clientId"],
    favour_done: ["room","favour"],
    favour_cancel: ["room","favour"],
    favour_state: ["room"],
    split_open: ["room","clientId","label","currency","totalMinor","ttlSeconds"],
    split_share: ["room","split","clientId","shareMinor"],
    split_dispute: ["room","split","clientId","reason"],
    split_edit: ["room","split","clientId","totalMinor"],
    split_state: ["room","split"],
    split_settle: ["room","split"],
    split_cancel: ["room","split"],
    pact_open: ["room","clientId","label","budgetMinutes","ttlSeconds"],
    pact_join: ["room","session","clientId","pledgeMinutes"],
    pact_checkin: ["room","session","kept"],
    pact_state: ["room","session"],
    pact_leave: ["room","session"],
    pact_end: ["room","session"],
    draw_open: ["room","clientId","label","commitment","ttlSeconds"],
    draw_join: ["room","session","clientId"],
    draw_reroll: ["room","session","commitment"],
    draw_reveal: ["room","session","secret"],
    draw_state: ["room","session"],
    draw_leave: ["room","session"],
    draw_end: ["room","session"],
    borrow_post: ["room","clientId","item","remindersOptIn","ttlSeconds"],
    borrow_claim: ["room","listing","clientId"],
    borrow_return: ["room","listing"],
    borrow_confirm: ["room","listing"],
    borrow_withdraw: ["room","listing"],
    borrow_state: ["room"],
    pool_open: ["room","clientId","label","windowSeconds","ttlSeconds"],
    pool_join: ["room","session","clientId"],
    pool_consent: ["room","session","consent"],
    pool_submit: ["room","session","clientId","momentRef"],
    pool_state: ["room","session"],
    pool_withdraw: ["room","session"],
    pool_leave: ["room","session"],
    pool_end: ["room","session"],
    x01_evaluate: ["room","clientId"],
    x01_state: ["room"],
    x02_evaluate: ["room","clientId"],
    x02_state: ["room"],
    x03_evaluate: ["room","clientId"],
    x03_state: ["room"],
    x04_evaluate: ["room","clientId"],
    x04_state: ["room"],
    x05_evaluate: ["room","clientId"],
    x05_state: ["room"],
    g01_evaluate: ["room","clientId"],
    g01_state: ["room"],
    g02_evaluate: ["room","clientId"],
    g02_state: ["room"],
    g03_evaluate: ["room","clientId"],
    g03_state: ["room"],
    date_timezone_set: ["timezone"],
    mls_commit: ["room","commitId","epoch","commit","add","remove"],
    mls_welcome_queue: ["room","deviceId","epoch","welcome"],
    mls_group_create: ["room"], mls_state: ["room"],
    mls_key_package_claim: ["deviceId"],
    mls_commit_fetch: ["room","afterEpoch","limit"],
  }));
  const handler = async (access,request)=>{
    const startedAt = m ? performance.now() : 0;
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
      // B51-C: exact-true only, pinned fn; a throwing probe is
      // the uniform unavailable, not internal_error.
      let flagOn = false;
      try { flagOn = opEnabled !== null && opEnabled(op) === true; }
      catch { flagOn = false; }
      if(!flagOn) reject("unavailable");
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
      if (m) m.observe("rpc_operation_ms",
        {op: methods.has(op) ? op : "unknown", outcome: "ok"},
        performance.now() - startedAt);
      return {status:200,body:{version:1,result}};
    } catch(error) {
      const code=error instanceof NetworkFailure && statuses.has(error.code)
        ? error.code : "internal_error";
      count(op, code);
      if (m) m.observe("rpc_operation_ms",
        {op: methods.has(op) ? op : "unknown", outcome: code},
        performance.now() - startedAt);
      // Do not serialize stack traces, queries, credentials or packet content.
      return {status:statuses.get(code)??500,body:{version:1,error:{code}}};
    }
  };
  handler.metrics = () => Object.fromEntries(counters);
  return handler;
}
