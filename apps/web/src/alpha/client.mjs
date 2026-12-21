// Synthetic browser lab only. Base64url provides no confidentiality.
export function encode(text) {
  const bytes = new TextEncoder().encode(text);
  if (!text.trim() || bytes.length > 8192) throw Error("message_size");
  return btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/, "");
}
export function decode(payload) {
  try {
    const binary = atob(payload.replaceAll("-","+").replaceAll("_","/"));
    return new TextDecoder("utf-8", { fatal:true, ignoreBOM:true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
  } catch { return "[Unsupported sample]"; }
}

// A cursor only moves when its entire contiguous page has been checked.
// The in-memory cache disappears on reload, so a new tab starts from zero.
export function applyPage(history, room, page) {
  let next = history.at(-1)?.seq ?? 0;
  for (const event of page.events) {
    if (event.room !== room || event.seq !== ++next) throw Error("sync_gap");
  }
  if (next !== page.next || (!page.events.length && page.more)) throw Error("sync_gap");
  history.push(...page.events);
}

const uuid = (s) => typeof s === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
const root = "orbit.alpha1.queue.";
export function outbox(storage, session) {
  if (!uuid(session)) throw Error("sign_in");
  const prefix = root + session + ".";
  const key = (id) => prefix + id;
  function keys() {
    return Array.from({length: storage.length}, (_,i) => storage.key(i))
      .filter((k) => k?.startsWith(prefix));
  }
  function pending() {
    const rows = [];
    for (const k of keys()) {
      const raw = storage.getItem(k);
      if (!raw) continue;
      try {
        const {clientId,room,rev,payload,reply,order} = JSON.parse(raw);
        if (uuid(clientId) && key(clientId) === k && uuid(room) &&
            Number.isSafeInteger(rev) && rev > 0 && Number.isSafeInteger(order) &&
            (reply === null || uuid(reply)) && typeof payload === "string" &&
            payload.length <= 10923 && /^[a-zA-Z0-9_-]+$/.test(payload) &&
            encode(decode(payload)) === payload) {
          rows.push({ clientId, room, rev, payload, reply, order });
          continue;
        }
      } catch { /* Never replay invalid local records. */ }
      storage.removeItem(k);
    }
    return rows.sort((a,b) => a.order-b.order || a.clientId.localeCompare(b.clientId));
  }
  function enqueue(room, rev, text, reply = null) {
    const items = pending();
    if (items.length >= 100) throw Error("queue_full");
    const item = { clientId:crypto.randomUUID(), room, rev, reply, payload:encode(text),
      order:Math.max(Date.now(), (items.at(-1)?.order ?? 0) + 1) };
    storage.setItem(key(item.clientId), JSON.stringify(item));
    return item;
  }
  const discard = (id) => storage.removeItem(key(id));
  const clear = () => keys().forEach((k) => storage.removeItem(k));
  // Never adopt a replacement roster. Keep changed-room drafts for manual review.
  async function drain(rooms, call, batch = pending()) {
    const issues = new Map(), paused = new Set();
    let sent = 0;
    for (const { order, ...item } of batch) {
      if (!storage.getItem(key(item.clientId))) continue;
      const room = rooms.find((r) => r.room === item.room);
      if (!room) { discard(item.clientId); continue; }
      if (paused.has(room.room)) continue;
      try {
        if (room.rev !== item.rev) throw Error("roster_changed");
        const {event} = await call({ op:"send", ...item });
        if (event?.clientId !== item.clientId || event.room !== item.room ||
            event.rev !== item.rev || event.payload !== item.payload ||
            event.reply !== item.reply) throw Error("bad_ack");
        discard(item.clientId);
        sent++;
      } catch (e) {
        if (!["roster_changed","id_conflict","bad_reply","invalid_request","bad_ack"].includes(e.message))
          throw e;
        issues.set(item.clientId,e.message);
        paused.add(item.room);
      }
    }
    return { sent, issues };
  }
  return { pending, enqueue, discard, clear, drain, prefix };
}
