// These are public-to-the-room, synthetic activities inside opaque payloads.
// Identity, time and ordering come exclusively from the committed event.
import { decode } from "./client.mjs";
const prefix = "\0orbit/plan/1:";
export const planText = (object) => prefix + JSON.stringify(object);
export const dhaka = new Intl.DateTimeFormat("en-GB", {
  timeZone:"Asia/Dhaka", weekday:"short", day:"numeric", month:"short",
  year:"numeric", hour:"numeric", minute:"2-digit", hour12:true,
});
export function localTime(value) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return NaN;
  const ts = Date.parse(value + ":00+06:00");
  if (!Number.isFinite(ts) || new Date(ts + 21600000).toISOString().slice(0,16) !== value)
    return NaN;
  return ts;
}
const validTitle = (s) => typeof s === "string" && !!s.trim() && s.length <= 80 && !/[\x00-\x1F]/.test(s);
export function proposal(title, when, now) {
  if (!validTitle(title) || !Number.isSafeInteger(when) || when <= now || when > now + 366*86400000)
    throw Error("bad_plan");
  return { type:"propose", title:title.trim(), when };
}
export function summarize(payload) {
  const text = decode(payload);
  if (!text.startsWith(prefix)) return text;
  return "Group activity";
}
// One current proposal per group. All events are processed in ascending room
// sequence. A roster change retires the prior activity and its reminders.
export function project(events, room, now) {
  const captions = new Map();
  let plan = null;
  if (room.kind !== "group") return {plan,captions};
  for (const e of events) {
    const text = decode(e.payload);
    if (!text.startsWith(prefix)) continue;
    captions.set(e.id,"Activity unavailable");
    if (e.rev !== room.rev || !room.members.includes(e.sender)) continue;
    let item;
    try { item = JSON.parse(text.slice(prefix.length)); } catch { continue; }
    if (!item || typeof item !== "object") continue;
    if (item.type === "propose") {
      if (plan && plan.when > e.at) continue;
      try {
        const {title,when} = proposal(item.title,item.when,e.at);
        plan = { id:e.id, owner:e.sender, title, when, confirmed:false,
          votes:new Map([[e.sender,"yes"]]) };
        captions.set(e.id,"Proposed "+title+" · "+dhaka.format(when)+" Dhaka");
      } catch { /* Ignore malformed or expired proposals. */ }
      continue;
    }
    if (!plan || e.at >= plan.when || item.id !== plan.id) continue;
    if (item.type === "vote" && ["yes","no","maybe"].includes(item.choice)) {
      plan.votes.set(e.sender,item.choice);
      captions.set(e.id,"RSVP · "+({yes:"Going",no:"Can’t go",maybe:"Maybe"})[item.choice]);
    } else if (item.type === "cancel" && e.sender === plan.owner) {
      captions.set(e.id,"Cancelled "+plan.title);
      plan = null;
    } else if (item.type === "confirm" && e.sender === plan.owner && !plan.confirmed &&
               [...plan.votes.values()].filter((v) => v === "yes").length >= 2) {
      plan.confirmed = true;
      captions.set(e.id,"Confirmed "+plan.title);
    }
  }
  if (plan && plan.when <= now) plan = null;
  return {plan,captions};
}
export function reminder(plan, uid, now, muted) {
  if (!plan?.confirmed || muted || plan.votes.get(uid) !== "yes") return "";
  const left = plan.when - now;
  if (left <= 0 || left > 1800000) return "";
  return left <= 600000 ? "Starting within 10 minutes" : "Starting within 30 minutes";
}
