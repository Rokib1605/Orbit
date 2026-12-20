import { dhaka, localTime, planText, project, proposal, reminder, summarize } from "./plan.mjs";
import { outbox, applyPage } from "./client.mjs";
const $ = (id) => document.getElementById(id);
const input = document.querySelector("textarea");
const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
function button(text, action) {
  const node = el("button", text);
  node.type = "button";
  node.onclick = action;
  return node;
}
const labels = {
  roster_changed:"People changed. Check the members before composing again.",
  id_conflict:"Message ID conflict. Your new text was not sent.",
  bad_reply:"The original message is unavailable.",
  bad_ack:"The server could not confirm this send.",
  message_size:"Enter between 1 and 8,192 bytes of text.",
  queue_full:"100 pending sends. Reconnect or discard a queued message.",
  unavailable:"Chat unavailable. Check your friends and membership.",
  slow_down:"Taking a short break. Retrying in one minute.",
};
function notice(message = "") {
  $("notice").hidden = !message;
  $("notice").textContent = message;
}
let account, queue, rooms = [], active, stopped = false, issues = new Map();
let revision = 0, watch, resume, retryDelay = 1000, dialogVersion = 0;
const history = new Map(), drafts = new Map(), replies = new Map();
const current = () => rooms.find((r) => r.room === active);
const title = (r) => r.people.filter((p) => p.uid !== account.uid).map((p) => p.alias).join(", ");
const events = () => history.get(active) || [];
const last = () => events().at(-1)?.seq || 0;
const mine = (uid) => uid === account.uid;
const clock = new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"});

async function post(path, data = {}, signal) {
  const res = await fetch(path,{method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify(data), signal:signal || AbortSignal.timeout(15000)});
  const value = await res.json();
  if (!res.ok) throw Error(value.code || "request_failed");
  return value;
}
async function refresh() {
  const renew = async () => {
    try { await post("/state"); }
    catch (error) {
      if (error.message !== "sign_in") throw error;
      await post("/refresh");
    }
  };
  if (navigator.locks) await navigator.locks.request("orbit-session",renew);
  else await renew();
}
function end() {
  stopped = true;
  watch?.abort();
  try { queue?.clear(); } catch { /* storage disabled */ }
  document.body.replaceChildren();
  location.replace("/");
}
async function call(data, signal) {
  if (stopped) throw Error("sign_in");
  const send = () => post("/v1/alpha/delivery",{...data,session:account.session},signal);
  try {
    try { return await send(); }
    catch (error) {
      if (error.message !== "sign_in" || signal?.aborted) throw error;
      await refresh();
      return await send();
    }
  } catch (error) {
    if (["sign_in","session_changed","awaiting_approval"].includes(error.message)) end();
    throw error;
  }
}
function wake() {
  revision++;
  watch?.abort();
  resume?.();
}
// Keep saved IDs in this tab only. Never store or index message copies on disk.
const bookmarks = new Map();
let kind = "all", selected = null, hits = [];
const fold = s => s.normalize("NFC").toLowerCase();
for (const chip of document.querySelectorAll(".filters button")) {
  chip.onclick = () => {
    kind = chip.dataset.kind;
    for (const other of chip.parentNode.children)
      other.setAttribute("aria-pressed",String(other === chip));
    showList();
  };
}
function closeSearch() {
  $("lookup").hidden = true;
  $("query").value = "";
  $("saved").setAttribute("aria-pressed","false");
  $("find").setAttribute("aria-expanded","false");
  $("matches").textContent = "";
  $("timeline").querySelector(".found")?.classList.remove("found");
  selected = null;
  hits = [];
}
function locate(reset=false,delta=0) {
  if ($("lookup").hidden) return;
  const needle = fold($("query").value.trim());
  const saved = $("saved").getAttribute("aria-pressed") === "true";
  const nodes = $("timeline").querySelectorAll("article[data-id]");
  hits = [];
  for (const node of nodes) {
    node.classList.remove("found");
    if (!needle && !saved) continue;
    if (saved && !bookmarks.get(active)?.has(node.dataset.id)) continue;
    if (fold(node.querySelector("p").textContent).includes(needle)) hits.push(node);
  }
  let i = reset ? -1 : hits.findIndex(node => node.dataset.id === selected);
  if (i < 0) i = hits.length-1;
  if (hits.length) i = (i+delta+hits.length)%hits.length;
  const target = hits[i];
  const moved = selected !== target?.dataset.id;
  selected = target?.dataset.id;
  $("matches").textContent = target ? (i+1)+" of "+hits.length :
    needle ? "No matches" : saved ? "No saved messages" : "Type to search";
  $("earlier").disabled = $("later").disabled = hits.length < 2;
  if (target) {
    target.classList.add("found");
    if (moved || reset || delta) target.scrollIntoView({block:"center",inline:"nearest"});
  }
}
$("find").onclick = () => {
  if (!$("lookup").hidden) return closeSearch();
  $("lookup").hidden = false;
  $("find").setAttribute("aria-expanded","true");
  $("query").focus();
  locate(true);
};
$("closeFind").onclick = () => { closeSearch(); $("find").focus(); };
$("lookup").onkeydown = e => {
  if (e.isComposing) return;
  if (e.key === "Escape") { e.preventDefault(); $("closeFind").click(); }
  if (e.key === "Enter" && e.target === $("query")) locate(false,e.shiftKey ? 1 : -1);
};
$("query").oninput = () => locate(true);
$("earlier").onclick = () => locate(false,-1);
$("later").onclick = () => locate(false,1);
$("saved").onclick = () => {
  $("saved").setAttribute("aria-pressed",String($("saved").getAttribute("aria-pressed") !== "true"));
  locate(true);
};
function choose(room) {
  closeSearch();
  $("timeline").replaceChildren();
  $("reply").replaceChildren();
  $("name").textContent = "";
  $("subtitle").textContent = "";
  active = room;
  activity = null;
  if (!room) planStrip();
  document.body.classList.toggle("open",!!room);
  $("thread").hidden = !room;
  $("welcome").hidden = !!room;
  input.value = drafts.get(room) || "";
  notice();
  render(true);
  wake();
}
function showList() {
  const nav = $("rooms");
  nav.replaceChildren();
  const filter = fold($("filter").value.trim());
  for (const r of rooms) {
    if (!fold(title(r)).includes(filter)) continue;
    if (kind === "unread" ? !r.unread : kind !== "all" && kind !== r.kind) continue;
    const item = button("",() => choose(r.room));
    item.setAttribute("aria-current",String(active === r.room));
    item.append(el("b",title(r)));
    if (r.unread) item.append(el("span",String(r.unread),"count"));
    item.append(el("small",(r.kind === "direct" ? "Direct" : r.members.length+" people") +
      " · " + r.seq + (r.seq === 1 ? " message" : " messages")));
    nav.append(item);
  }
  if (!nav.childNodes.length) nav.append(el("p",filter || kind !== "all" ? "No matching chats" : "No chats yet"));
}
function showReply() {
  const row = $("reply"), target = replies.get(active);
  row.replaceChildren();
  row.hidden = !target;
  if (target) row.append("Replying to “" + summarize(target.payload).slice(0,72) + "”",
    button("Cancel reply",() => { replies.delete(active); showReply(); input.focus(); }));
}
function render(scroll = false) {
  showList();
  const r = current();
  if (!r) return;
  $("name").textContent = title(r);
  $("subtitle").textContent = r.kind === "direct" ? "Direct" : r.members.length + " people";
  const list = $("timeline"), nearEnd = list.scrollHeight-list.scrollTop-list.clientHeight < 72;
  const before = list.scrollTop, content = document.createDocumentFragment();
  const messages = events(), byId = new Map(messages.map((m) => [m.id,m]));
  const {plan,captions} = project(messages,r,Date.now());
  activity = plan;
  planStrip();
  const names = new Map(r.people.map((p) => [p.uid,p.alias]));
  const pending = queue.pending().filter((p) => p.room === active);
  const reactions = new Map();
  for (const {message,uid} of r.hearts || []) {
    if (!reactions.has(message)) reactions.set(message,new Set());
    reactions.get(message).add(uid);
  }
  const confirmed = new Set(messages.filter((m) => mine(m.sender)).map((m) => m.clientId));
  for (const m of messages) {
    const own = mine(m.sender);
    const entry = el("article","",own ? "mine" : "");
    entry.dataset.id = m.id;
    entry.append(el("b",own ? "You" : names.get(m.sender) || "Former member"));
    const parent = byId.get(m.reply);
    if (parent) entry.append(el("blockquote",summarize(parent.payload).slice(0,120)));
    entry.append(el("p",captions.get(m.id) ?? summarize(m.payload)));
    const readers = r.people.filter((p) => !mine(p.uid) && p.through >= m.seq).length;
    entry.append(el("small",clock.format(m.at) + (own ? readers ? " · Read by "+readers : " · Sent" : "")),
      button("Reply",() => { replies.set(active,m); showReply(); input.focus(); }));
    const voters = reactions.get(m.id);
    const pressed = !!voters?.has(account.uid);
    const heart = button(voters ? "♥ "+voters.size : "♡ Heart",async () => {
      heart.disabled = true;
      try {
        await call({op:"heart",room:r.room,rev:r.rev,message:m.id,active:!pressed});
      } catch (error) {
        if (active === r.room) notice(labels[error.message] || "Could not confirm reaction. Syncing…");
      } finally { wake(); }
    });
    heart.setAttribute("aria-pressed",String(pressed));
    heart.setAttribute("aria-label",(pressed ? "Remove heart" : "Heart") + (voters ? ", "+voters.size : ""));
    const save = button("",() => {
      if (r.room !== active) return;
      const ids = bookmarks.get(active) || new Set();
      if (ids.has(m.id)) ids.delete(m.id); else ids.add(m.id);
      bookmarks.set(active,ids);
      updateSave();
      locate();
    });
    function updateSave() {
      const saved = !!bookmarks.get(r.room)?.has(m.id);
      save.textContent = saved ? "Unsave" : "Save";
      save.setAttribute("aria-pressed",String(saved));
    }
    save.className = "bookmark";
    save.title = "Only in this tab until reload";
    updateSave();
    entry.append(heart,save);
    content.append(entry);
  }
  for (const m of pending) {
    if (confirmed.has(m.clientId) && !issues.has(m.clientId)) continue;
    const entry = el("article","","mine");
    entry.append(el("p",summarize(m.payload)),el("small",labels[issues.get(m.clientId)] ||
      (issues.has(m.clientId) ? "Could not send" : "Queued")),
      button("Discard",() => { queue.discard(m.clientId); render(); wake(); }));
    content.append(entry);
  }
  if (!content.childNodes.length) content.append(el("small",r.seq ? "Catching up…" : "Say hello · কেমন আছো?"));
  list.replaceChildren(content);
  list.scrollTop = scroll || (nearEnd && !selected) ? list.scrollHeight : before;
  locate();
  $("read").hidden = !(r.unread && last() > r.seen);
  showReply();
}
function accept(snapshot) {
  rooms = snapshot.rooms;
  for (const old of new Set([...bookmarks.keys(),...history.keys(),...drafts.keys(),...replies.keys(),active])) {
    if (!rooms.some((r) => r.room === old)) {
      bookmarks.delete(old); history.delete(old); drafts.delete(old); replies.delete(old); draftsRevision.delete(old);
    }
  }
  if (active && !current()) {
    $("picker").close();
    $("choices").replaceChildren();
    $("pickerTitle").textContent = "";
    $("name").textContent = "";
    $("timeline").replaceChildren();
    $("reply").replaceChildren();
    choose(undefined);
    notice("This conversation is no longer available.");
  } else if (active && current().rev !== draftsRevision.get(active) && draftsRevision.has(active)) {
    // Never silently re-address an unsent draft.
    notice(labels.roster_changed);
  }
}
const draftsRevision = new Map();
async function loop() {
  while (!stopped) {
    const version = revision;
    try {
      const batch = queue.pending();
      let snapshot = await call({op:"list"});
      if (version !== revision) continue;
      accept(snapshot);
      const result = await queue.drain(rooms,call,batch);
      issues = result.issues;
      if (result.sent) {
        snapshot = await call({op:"list"});
        if (version !== revision) continue;
        accept(snapshot);
      }
      if (version !== revision) continue;
      const room = current();
      if (room) {
        const log = history.get(active) || [];
        history.set(active,log);
        while (last() < room.seq) {
          const page = await call({op:"sync",room:room.room,after:last(),limit:100});
          if (version !== revision || page.rev !== room.rev) break;
          applyPage(log,room.room,page);
          if (!page.more) break;
        }
      }
      if (version !== revision) continue;
      $("connection").textContent = "Live";
      retryDelay = 1000;
      render();
      // Do not rebuild the live region on idle timeouts. This keeps the
      // current focus, reading position and selection intact.
      while (!stopped && version === revision) {
        watch = new AbortController();
        const signal = AbortSignal.any([watch.signal,AbortSignal.timeout(30000)]);
        const next = await call({op:"watch",stamp:snapshot.stamp},signal);
        if (next.changed) {
          if (version === revision) accept(next);
          break;
        }
      }
    } catch (error) {
      if (stopped) return;
      if (version !== revision || error.name === "AbortError") continue;
      if (error.message === "unavailable") {
        if (active) {
          bookmarks.delete(active);
          drafts.delete(active); draftsRevision.delete(active); replies.delete(active);
          $("picker").close();
          $("choices").replaceChildren();
          history.delete(active);
          $("timeline").replaceChildren();
          choose(undefined);
        }
        continue;
      }
      $("connection").textContent = error.message === "slow_down" ? "Waiting" : "Offline · retrying";
      const wait = error.message === "slow_down" ? 60000 : retryDelay;
      retryDelay = Math.min(30000,retryDelay*2);
      await new Promise((resolve) => {
        const timer = setTimeout(resolve,wait);
        resume = () => { clearTimeout(timer); resolve(); };
      });
      resume = undefined;
    }
  }
}
$("compose").onsubmit = (e) => {
  e.preventDefault();
  const room = current();
  if (!room) return;
  try {
    if (draftsRevision.has(active) && draftsRevision.get(active) !== room.rev) {
      draftsRevision.set(active,room.rev);
      notice("Members changed. Check People and press Send again to confirm.");
      return;
    }
    if (input.value.includes("\0")) { notice("Unsupported text character."); return; }
    queue.enqueue(active,room.rev,input.value,replies.get(active)?.id);
    drafts.delete(active); draftsRevision.delete(active); replies.delete(active);
    input.value = "";
    notice(); render(true); wake(); input.focus();
  } catch (error) { notice(labels[error.message] || "Could not save. Keep your text and check browser storage."); }
};
input.oninput = () => {
  drafts.set(active,input.value);
  if (!input.value) draftsRevision.delete(active);
  else if (!draftsRevision.has(active)) draftsRevision.set(active,current().rev);
};
input.onkeydown = (e) => {
  if (e.key === "Enter" && !e.isComposing && !e.shiftKey && !matchMedia("(pointer: coarse)").matches) {
    e.preventDefault(); $("compose").requestSubmit();
  }
};
$("read").onclick = async () => {
  const r = current();
  try { await call({op:"read",room:r.room,rev:r.rev,through:last()}); wake(); }
  catch { notice("Could not update the read receipt. Try again."); wake(); }
};
$("filter").oninput = showList;
$("back").onclick = () => choose(undefined);
$("cancel").onclick = () => $("picker").close();
function picker(heading,description) {
  dialogVersion++;
  $("choices").replaceChildren();
  $("pickerTitle").textContent = heading;
  $("instructions").textContent = description;
  $("problem").textContent = "";
  $("start").hidden = true;
  $("picker").showModal();
}
$("new").onclick = async () => {
  picker("New chat","Choose one friend for a direct chat or more for a group.");
  const generation = dialogVersion;
  try {
    const state = await post("/state");
    if (state.session !== account.session) return end();
    if (!$("picker").open || generation !== dialogVersion) return;
    const ids = new Set();
    let room = crypto.randomUUID();
    if (!state.friends.length) {
      const link = el("a","Invite a friend in Devices");
      link.href = "/";
      $("choices").append(link);
    }
    for (const person of state.friends) {
      const label = el("label",person.alias,"contact"), box = el("input","");
      box.type = "checkbox";
      box.onchange = () => {
        if (box.checked) ids.add(person.id); else ids.delete(person.id);
        room = crypto.randomUUID();
        $("start").hidden = !ids.size;
      };
      label.append(box); $("choices").append(label);
    }
    $("start").onclick = async () => {
      $("start").disabled = true;
      try {
        const r = await call({op:"create",room,members:[...ids]});
        if (generation !== dialogVersion || !$("picker").open) { wake(); return; }
        $("picker").close();
        if (!rooms.some((x) => x.room === r.room)) {
          const latest = await call({op:"list"});
          accept(latest);
        }
        if (rooms.some((x) => x.room === r.room)) choose(r.room);
      } catch (error) {
        $("problem").textContent = labels[error.message] || "Could not start the chat. Try again.";
        if (!$("picker").open) notice($("problem").textContent);
      } finally { $("start").disabled = false; }
    };
  } catch { $("problem").textContent = "Cannot load friends. Reconnect and reopen this window."; }
};
$("members").onclick = () => {
  const r = current();
  picker("People",r.kind === "direct" ? "Manage blocks in Friends." : "Groups close when fewer than three people remain.");
  for (const p of r.people) {
    const row = el("div",p.alias+(p.uid === r.owner && r.kind === "group" ? " · Owner" : ""),"contact");
    if (r.kind === "group" && p.uid !== r.owner && (mine(r.owner) || mine(p.uid))) {
      const label = mine(p.uid) ? "Leave" : "Remove";
      row.append(button(label,async () => {
        if (!confirm(label === "Leave" ? "Leave this group?" : "Remove "+p.alias+" from this group?")) return;
        try {
          await call({op:"remove",rev:r.rev,room:r.room,member:p.uid});
          $("picker").close(); wake();
        } catch { $("problem").textContent = "Membership unavailable. Close and try again."; wake(); }
      }));
    }
    $("choices").append(row);
  }
};
let activity = null;
const muteKey = (room) => "orbit.alpha1.muted." + account.uid + "." + room;
function planStrip() {
  const r = current(), strip = $("plan");
  strip.hidden = r?.kind !== "group";
  if (strip.hidden) { strip.textContent = ""; return; }
  const plan = activity;
  if (plan && plan.when <= Date.now()) { render(); return; }
  const muted = localStorage.getItem(muteKey(active)) === "1";
  const due = reminder(plan,account.uid,Date.now(),muted);
  strip.classList.toggle("due",!!due);
  strip.textContent = plan ? (due || (plan.confirmed ? "Confirmed" : "RSVP")) + " · " +
    plan.title + " · " + dhaka.format(plan.when) + " Dhaka" : "+ Plan a meetup";
}
setInterval(planStrip,15000);
$("plan").onclick = () => {
  const room = current(), plan = activity;
  if (!room || room.kind !== "group") return;
  const choices = $("choices");
  picker(plan ? plan.title : "Plan a meetup", plan ?
    dhaka.format(plan.when) + " · Dhaka time" : "Suggest a time in Dhaka for this group.");
  function submit(data) {
    if (current()?.room !== room.room || current().rev !== room.rev ||
        activity?.id !== plan?.id || (plan && plan.when <= Date.now())) {
      $("problem").textContent = "The plan or group changed. Close and reopen.";
      return;
    }
    try {
      queue.enqueue(room.room,room.rev,planText(data));
      $("picker").close(); render(true); wake();
    } catch (e) { $("problem").textContent = labels[e.message] || "Cannot queue the update."; }
  }
  if (!plan) {
    const title = el("input",""), time = el("input","");
    title.maxLength = 80; time.type = "datetime-local";
    const a = el("label","Meetup name"), b = el("label","Date and time");
    a.append(title); b.append(time); choices.append(a,b);
    const invite = button("Suggest plan",() => {
      try { submit(proposal(title.value,localTime(time.value),Date.now())); }
      catch { $("problem").textContent = "Enter a name and a future date within one year."; }
    });
    invite.className = "accent";
    choices.append(invite);
    title.focus();
    return;
  }
  const action = (type, choice) => submit({type,id:plan.id,choice});
  const options = {yes:"Going", maybe:"Maybe", no:"Can’t go"};
  for (const [choice,label] of Object.entries(options)) {
    const vote = button(label,() => action("vote",choice));
    vote.setAttribute("aria-pressed",String(plan.votes.get(account.uid) === choice));
    choices.append(vote);
  }
  const attending = [...plan.votes.values()].filter((x) => x === "yes").length;
  choices.append(el("p",room.people.map((p) => p.alias+" · "+(options[plan.votes.get(p.uid)] || "No reply")).join("\n")));
  choices.append(el("p","RSVPs are visible to this group. Reopen to refresh. Reminders appear in this chat when you’re going."));
  const key = muteKey(room.room), muted = localStorage.getItem(key) === "1";
  choices.append(button(muted ? "Unmute reminders" : "Mute reminders",() => {
    if (muted) localStorage.removeItem(key); else localStorage.setItem(key,"1");
    $("picker").close(); planStrip();
  }));
  if (mine(plan.owner)) {
    if (!plan.confirmed) {
      const confirmPlan = button("Confirm plan",() => action("confirm"));
      confirmPlan.disabled = attending < 2;
      if (confirmPlan.disabled) choices.append(el("p","At least two people must be going to confirm."));
      choices.append(confirmPlan);
    }
    choices.append(button("Cancel plan",() => {
      if (confirm("Cancel this meetup for everyone?")) action("cancel");
    }));
  }
};

window.addEventListener("online",wake);
window.addEventListener("offline",() => { $("connection").textContent = "Offline"; wake(); });
window.addEventListener("storage",(e) => { if (queue && e.key?.startsWith(queue.prefix)) wake(); });
window.addEventListener("pageshow",(e) => { if (e.persisted) location.reload(); });
async function boot() {
  try {
    try { account = await post("/state"); }
    catch (e) {
      if (e.message !== "sign_in") throw e;
      await refresh();
      account = await post("/state");
    }
    if (account.status !== "trusted") return end();
    queue = outbox(localStorage,account.session);
    $("account").textContent = account.alias+" ↗";
    $("new").disabled = false;
    await loop();
  } catch (e) {
    if (e.message === "sign_in") return end();
    notice("Could not open chats. Check your connection and browser storage, then reload.");
  }
}
boot();
