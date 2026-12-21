import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowLeft,
  ArrowUp,
  Bell,
  BellOff,
  Bookmark,
  CalendarDays,
  Check,
  ChevronRight,
  Compass,
  Feather,
  Image,
  MessageCircle,
  MoreHorizontal,
  Plus,
  Radio,
  Reply,
  Search,
  Smile,
  Sunset,
  UserPlus,
  Users,
  Video,
  WandSparkles,
  X,
} from "lucide-react";
import {
  person,
  people,
  type Command,
  type Profile,
  type Msg,
  type Room,
} from "../../../packages/contracts/model.ts";
import { Face, Logo, Lake } from "./art";
import { local, snapshot, login } from "./adapter";
import "./style.css";
const tabs = ["Chats", "Live", "Moments", "Spaces", "Profile"];
const icons = [MessageCircle, Radio, Image, Compass, Users];
const filters = ["All", "Groups", "Direct", "Unread"];
const time = (d: number) =>
  new Date(d).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
const wide = () => matchMedia("(min-width: 800px)").matches;
function Badge({ room, size = 48 }: { room: Room; size?: number }) {
  const Icon =
    room.id === "friday" ? Sunset : room.id === "film" ? Video : Feather;
  return (
    <span className={"badge " + room.id} style={{ width: size, height: size }}>
      <Icon size={size * 0.54} />
    </span>
  );
}
function usePilot() {
  const [p, set] = useState<Profile | null>(null),
    [error, fail] = useState(""),
    [ended, close] = useState(false);
  const last = useRef(-1),
    seq = useRef(0),
    active = useRef(false);
  async function refresh(command?: Command) {
    const stamp = seq.current;
    if (!active.current) return false;
    try {
      const next = await snapshot(last.current, command);
      if (stamp !== seq.current || !active.current) return false;
      if (next && next.version >= last.current) {
        last.current = next.version;
        set(next);
      }
      fail("");
      return true;
    } catch (err) {
      if (stamp !== seq.current) return false;
      if ((err as Error).message === "Session ended") {
        active.current = false;
        set(null);
        close(true);
      } else
        fail(
          command
            ? "Could not apply that change. Try again."
            : "Disconnected. Reconnecting…",
        );
      return false;
    }
  }
  async function enter(id?: string) {
    seq.current++;
    active.current = false;
    last.current = -1;
    set(null);
    close(false);
    try {
      await login(id);
      active.current = true;
      await refresh();
    } catch {
      close(true);
      fail("Could not connect. Start the local server.");
    }
  }
  useEffect(() => {
    enter();
    if (!local) {
      const i = setInterval(() => refresh(), 850);
      return () => clearInterval(i);
    }
  }, []);
  return { p, error, ended, enter, refresh };
}
function Root() {
  const { p, error, ended, enter, refresh } = usePilot();
  if (!p)
    return (
      <section className="empty">
        <Logo size={70} />
        <h1>{error || (ended ? "Session ended" : "Opening ORBIT…")}</h1>
        {(ended || error) && (
          <button className="primary" onClick={() => enter("rokib")}>
            Restart demo
          </button>
        )}
      </section>
    );
  return (
    <Pilot key={p.me} p={p} error={error} enter={enter} action={refresh} />
  );
}
function Pilot({
  p,
  error,
  enter,
  action,
}: {
  p: Profile;
  error: string;
  enter: (id: string) => void;
  action: (x: Command) => Promise<boolean>;
}) {
  const [tab, setTab] = useState(0),
    [filter, setFilter] = useState(0),
    [query, search] = useState(""),
    [id, choose] = useState("friday");
  const [term, find] = useState("");
  const [thread, show] = useState(false),
    [modal, open] = useState(""),
    [selected, pick] = useState(""),
    [draft, edit] = useState<Record<string, string>>({}),
    [replies, quote] = useState<Record<string, string>>({});
  const [busy, lock] = useState(false),
    [hint, tell] = useState(""),
    [retry, setRetry] = useState<Command>();
  const bottom = useRef(true),
    [jump, setJump] = useState(false);
  const box = useRef<HTMLDivElement>(null),
    field = useRef<HTMLTextAreaElement>(null),
    dialog = useRef<HTMLDialogElement>(null);
  const me = p.me,
    room = p.rooms.find((x) => x.id === id),
    msgs = p.messages.filter((x) => x.room === id),
    direct = (r: Room) => r.members.find((x) => x !== me)!;
  const name = (r: Room) => r.name || person(direct(r)).name;
  const peer = (r: Room, size: number) =>
    r.name ? (
      <Badge room={r} size={size} />
    ) : (
      <Face id={direct(r)} size={size} />
    );
  const last = (r: Room) => p.messages.filter((x) => x.room === r.id).at(-1);
  const unread = (r: Room) =>
    p.messages
      .filter((x) => x.room === r.id)
      .slice(p.prefs.read[r.id] || 0)
      .filter((x) => x.from !== me).length;
  const get = (key: string) => p.messages.find((m) => m.id === key);
  const target = get(selected),
    reply = get(replies[id]),
    muted = p.prefs.muted.includes(id),
    yes = p.going.includes(me);
  const visible = p.rooms
    .filter(
      (r) =>
        [true, !!r.name, !r.name, !!unread(r)][filter] &&
        [
          name(r),
          ...p.messages.filter((m) => m.room === r.id).map((m) => m.text),
        ]
          .join(" ")
          .toLowerCase()
          .includes(query.toLowerCase().trim()),
    )
    .sort((a, b) => (last(b)?.at || 0) - (last(a)?.at || 0));
  function navigate(t: number) {
    setTab(t);
    show(false);
    open("");
  }
  function go(v: string) {
    if (!wide() && !thread) history.pushState({ orbit: me }, "");
    choose(v);
    setTab(0);
    show(true);
    open("");
  }
  useEffect(() => {
    const back = () => {
      show(false);
      open("");
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  function backToChats() {
    if (history.state?.orbit === me) history.back();
    else show(false);
  }
  function change(text: string) {
    edit((d) => ({ ...d, [id]: text }));
  }
  function setReply(v: string) {
    quote((d) => ({ ...d, [id]: v }));
    open("");
    requestAnimationFrame(() => field.current?.focus());
  }
  async function send() {
    const text = draft[id]?.trim();
    if (!text || busy) return;
    lock(true);
    const cmd =
      retry &&
      retry.text === text &&
      retry.room === id &&
      reply?.id === retry.reply
        ? retry
        : {
            kind: "send",
            room: id,
            text,
            id: crypto.randomUUID(),
            reply: reply?.id,
          };
    if (await action(cmd)) {
      change("");
      setReply("");
      setRetry(undefined);
    } else {
      setRetry(cmd);
      tell("Send failed. Draft kept.");
    }
    lock(false);
  }
  async function act(kind: string, key: string, feedback = "") {
    if (await action({ kind, id: key })) {
      if (feedback) tell(feedback);
      open("");
    }
  }
  useEffect(() => {
    if (!room) {
      choose("friday");
      open("");
      show(false);
      edit((d) => ({ ...d, [id]: "" }));
    }
  }, [room?.id]);
  useEffect(() => {
    if (hint) {
      const i = setTimeout(() => tell(""), 2300);
      return () => clearTimeout(i);
    }
  }, [hint]);
  useEffect(() => {
    if (modal) {
      dialog.current?.showModal();
      dialog.current?.querySelector("button")?.focus();
    } else dialog.current?.close();
  }, [modal]);
  useEffect(() => {
    bottom.current = true;
    setJump(false);
  }, [id, thread, tab]);
  useEffect(() => {
    const sync = () => {
      if (!room || (!wide() && !thread) || document.hidden) return;
      const list = box.current;
      if (!bottom.current && msgs.at(-1)?.from !== me) {
        setJump(true);
        return;
      }
      if (list) list.scrollTop = list.scrollHeight;
      const m = msgs.at(-1);
      if (m && unread(room)) action({ kind: "read", id: m.id });
    };
    sync();
    window.addEventListener("resize", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("resize", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [id, thread, tab, msgs.length]);
  const row = (m: Msg) => (
    <button
      className="row"
      key={m.id}
      onClick={() => {
        go(m.room);
        requestAnimationFrame(() => {
          const el = document.getElementById(m.id);
          el?.scrollIntoView({ block: "center" });
          el?.focus();
        });
      }}
    >
      <Face id={m.from} />
      <span>
        <b>{person(m.from).name}</b>
        <small>{m.text}</small>
      </span>
      <ChevronRight />
    </button>
  );
  const plan = (
    <button className="plan" onClick={() => open("Meetup")}>
      <CalendarDays />
      <span>
        <b>Chikli Lake</b>
        <small>Friday · 5:00 PM</small>
      </span>
      <div className="stack">
        {p.going.map((v) => (
          <Face key={v} id={v} size={29} />
        ))}
      </div>
      <ChevronRight size={18} />
    </button>
  );
  const profile = (
    <>
      <p className="notice">
        Local demo · Fictional accounts only.{" "}
        {local
          ? "Changes reset on reload."
          : "Changes reset when the server restarts."}{" "}
        No encryption. Use sample text.
      </p>
      <h3>Switch account</h3>
      {people.map((x) => (
        <button
          key={x.id}
          className="row"
          onClick={() => {
            if (x.id !== me) enter(x.id);
          }}
        >
          <Face id={x.id} />
          {x.name}
          {x.id === me && <Check />}
        </button>
      ))}
      <h3>Sessions</h3>
      {p.devices.map((d) => (
        <div className="row" key={d.id}>
          {d.label}
          {d.current ? (
            <small>This session</small>
          ) : (
            <button onClick={() => act("revoke", d.id, "Session revoked")}>
              Revoke
            </button>
          )}
        </div>
      ))}
      <button className="row" onClick={() => open("Friends")}>
        <UserPlus />
        Manage friends
        <ChevronRight />
      </button>
    </>
  );
  function trackScroll() {
    const list = box.current;
    if (!list) return;
    bottom.current =
      list.scrollHeight - list.scrollTop - list.clientHeight < 30;
    if (bottom.current && jump) {
      setJump(false);
      if (msgs.length) action({ kind: "read", id: msgs.at(-1)!.id });
    }
  }
  const inbox = (
    <>
      <div className="line">
        <h1>{tabs[tab]}</h1>
        {!tab && (
          <button aria-label="New conversation" onClick={() => open("Friends")}>
            <Plus />
          </button>
        )}
      </div>
      {!tab ? (
        <>
          <label className="search">
            <Search size={20} />
            <input
              placeholder="Search chats"
              aria-label="Search chats"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {query && (
              <button aria-label="Clear search" onClick={() => search("")}>
                <X size={18} />
              </button>
            )}
          </label>
          <div className="filters">
            {filters.map((v, i) => (
              <button
                key={v}
                aria-pressed={i === filter}
                onClick={() => setFilter(i)}
              >
                {v}
              </button>
            ))}
          </div>
          {visible.map((r) => {
            const l = last(r),
              num = unread(r),
              text = draft[r.id]
                ? "Draft · " + draft[r.id]
                : l
                  ? (l.from === me
                      ? "You: "
                      : r.name
                        ? person(l.from).name + ": "
                        : "") + l.text
                  : "Say hello";
            return (
              <button
                key={r.id}
                className={"row chat " + (id === r.id ? "chosen" : "")}
                onClick={() => go(r.id)}
              >
                {peer(r, 49)}
                <span>
                  <b>{name(r)}</b>
                  <small>{text}</small>
                </span>
                <aside>
                  {l && time(l.at)}
                  {p.prefs.muted.includes(r.id) ? (
                    <BellOff size={16} />
                  ) : num > 0 ? (
                    <i>{num}</i>
                  ) : null}
                </aside>
              </button>
            );
          })}
          {!visible.length && (
            <p className="notice">
              {query ? "No matching chats." : "No chats here yet."}
            </p>
          )}
        </>
      ) : tab === 1 ? (
        <div className="notice">
          <Radio />
          <h3>No active calls</h3>Calls will be available in a later build.
        </div>
      ) : tab === 2 ? (
        <>
          <p>Saved messages</p>
          {p.messages.filter((x) => p.prefs.saved.includes(x.id)).map(row)}
          {!p.messages.some((x) => p.prefs.saved.includes(x.id)) && (
            <p className="notice">
              Tap a message and choose Save to keep it here.
            </p>
          )}
        </>
      ) : tab === 3 ? (
        <>
          <p>Friday Adda</p>
          {plan}
          <h3>Groups</h3>
          {p.rooms
            .filter((r) => r.name)
            .map((r) => (
              <button className="row" key={r.id} onClick={() => go(r.id)}>
                {peer(r, 44)}
                {r.name}
                <ChevronRight />
              </button>
            ))}
        </>
      ) : (
        profile
      )}
    </>
  );
  const contacts = p.contacts.map((x) => (
    <div className="friend" key={x.id}>
      <Face id={x.id} size={37} />
      <b>{x.name}</b>
      {x.state === "friends" ? (
        <button onClick={() => go([x.id, me].sort().join("-"))}>Chat</button>
      ) : x.state === "new" ? (
        <button onClick={() => action({ kind: "request", id: x.id })}>
          Add
        </button>
      ) : x.state === "sent" ? (
        <button onClick={() => action({ kind: "dismiss", id: x.id })}>
          Cancel
        </button>
      ) : x.state === "incoming" ? (
        <button onClick={() => action({ kind: "accept", id: x.id })}>
          Accept
        </button>
      ) : null}
      {x.state === "unavailable" ? (
        <small>Unavailable</small>
      ) : (
        <button
          onClick={() =>
            action({
              kind: x.state === "blocked" ? "unblock" : "block",
              id: x.id,
            })
          }
        >
          {x.state === "blocked" ? "Unblock" : "Block"}
        </button>
      )}
    </div>
  ));
  const members = room?.members.map((v) => (
    <div className="row" key={v}>
      <Face id={v} size={36} />
      {person(v).name}
      {v === me ? " (you)" : ""}
    </div>
  ));
  const management = (
    <button
      className="row"
      onClick={() => act("mute", id, muted ? "Unmuted" : "Muted")}
    >
      {muted ? <Bell /> : <BellOff />}
      {muted ? "Unmute" : "Mute"} conversation
    </button>
  );
  return (
    <div className={thread ? "app opened" : "app"}>
      <nav>
        <Logo size={44} />
        {tabs.map((v, i) => {
          const Icon = icons[i];
          return (
            <button
              key={v}
              aria-current={tab === i ? "page" : undefined}
              onClick={() => navigate(i)}
            >
              {i === 4 ? <Face id={me} size={27} /> : <Icon />}
              {v}
            </button>
          );
        })}
      </nav>
      <section className="inbox">
        <header>
          <Logo size={30} />
          ORBIT
          <button onClick={() => navigate(4)}>{person(me).name} · Demo</button>
        </header>
        <div className="list">{inbox}</div>
      </section>
      {room && (
        <main>
          <header>
            <button
              className="back"
              aria-label="Back to chats"
              onClick={backToChats}
            >
              <ArrowLeft />
            </button>
            {peer(room, 44)}
            <button className="who" onClick={() => open("Details")}>
              <b>{name(room)}</b>
              <small>
                {room.name ? room.members.length + " members" : "Direct chat"}
              </small>
            </button>
            <button
              aria-label="Search conversation"
              onClick={() => {
                find("");
                open("Find message");
              }}
            >
              <Search size={21} />
            </button>
            <button aria-label="Chat details" onClick={() => open("Details")}>
              <MoreHorizontal />
            </button>
          </header>
          {id === "friday" && plan}
          <div
            className="log"
            ref={box}
            onScroll={trackScroll}
            role="log"
            aria-label="Messages"
          >
            <div className="day">Today</div>
            {!msgs.length && (
              <p className="notice">Start a conversation with {name(room)}.</p>
            )}
            {msgs.map((m) => {
              const mine = m.from === me,
                by = person(m.from),
                ref = m.reply && get(m.reply);
              return (
                <article key={m.id} className={mine ? "mine" : ""}>
                  {!mine && <Face id={m.from} size={36} />}
                  <button
                    className="bubble"
                    id={m.id}
                    onClick={() => {
                      pick(m.id);
                      open("Message");
                    }}
                  >
                    {!mine && room.name && (
                      <strong style={{ color: by.color }}>{by.name}</strong>
                    )}
                    {ref && <blockquote>{ref.text}</blockquote>}
                    {m.art && <Lake />}
                    <span>{m.text}</span>
                    <small>
                      {p.prefs.saved.includes(m.id) && <Bookmark size={13} />}{" "}
                      {time(m.at)}
                      {mine && <Check size={15} />}
                    </small>
                  </button>
                </article>
              );
            })}
          </div>
          <footer>
            {jump && (
              <button
                className="jump"
                onClick={() => {
                  if (box.current)
                    box.current.scrollTop = box.current.scrollHeight;
                }}
              >
                Latest messages ↓
              </button>
            )}
            {reply && (
              <div className="quote">
                <Reply size={18} />
                <span>{reply.text}</span>
                <button onClick={() => setReply("")} aria-label="Cancel reply">
                  <X />
                </button>
              </div>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
            >
              <button
                type="button"
                aria-label="Magic"
                onClick={() => open("Magic")}
              >
                <WandSparkles />
              </button>
              <textarea
                ref={field}
                rows={1}
                maxLength={2000}
                value={draft[id] || ""}
                aria-label="Message"
                readOnly={busy}
                placeholder={"Message " + name(room)}
                onChange={(e) => change(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              <button
                type="button"
                aria-label="Emoji"
                onClick={() => open("Emoji")}
              >
                <Smile />
              </button>
              <button
                className="send"
                disabled={busy || !draft[id]?.trim()}
                aria-label="Send"
              >
                <ArrowUp size={25} />
              </button>
            </form>
            <small>Local demo · Sample messages only</small>
          </footer>
        </main>
      )}
      {room && (
        <section className="info">
          <h2>Chat details</h2>
          <div className="cover">
            {peer(room, 72)}
            <h2>{name(room)}</h2>
            <small>{room.name ? "Group chat" : "Direct chat"}</small>
          </div>
          {management}
          <h3>{room.name ? "Members" : "People"}</h3>
          {members}
          <button className="row" onClick={() => open("Friends")}>
            <UserPlus size={21} />
            Manage friends
          </button>
        </section>
      )}
      <dialog
        ref={dialog}
        aria-label={modal || "Actions"}
        onCancel={() => open("")}
        onClick={(e) => {
          if (e.target === dialog.current) open("");
        }}
      >
        <div className="sheet">
          <div className="line">
            <h2>{modal}</h2>
            <button aria-label="Close" onClick={() => open("")}>
              <X />
            </button>
          </div>
          {modal === "Friends" && (
            <>
              <p>
                As {person(me).name} · Blocking stops direct contact. Shared
                groups stay visible.
              </p>
              {contacts}
            </>
          )}
          {modal === "Find message" && (
            <>
              <input
                className="search"
                aria-label="Filter messages"
                placeholder="Find in this chat"
                value={term}
                onChange={(e) => find(e.target.value)}
              />
              {msgs
                .filter((x) =>
                  x.text.toLowerCase().includes(term.toLowerCase()),
                )
                .map(row)}
              <button
                className="row"
                onClick={() => {
                  find("");
                  open("");
                }}
              >
                Clear search
              </button>
            </>
          )}
          {modal === "Details" && (
            <>
              {management}
              {members}
              <button className="row" onClick={() => open("Friends")}>
                <Users />
                Manage friends
              </button>
            </>
          )}
          {modal === "Emoji" && (
            <div className="emoji">
              {[
                "👋",
                "😄",
                "😂",
                "🔥",
                "👏",
                "🙌",
                "✨",
                "☕",
                "🤝",
                "📷",
                "🎉",
                "🍿",
              ].map((v) => (
                <button
                  key={v}
                  onClick={() => {
                    change(((draft[id] || "") + v).slice(0, 2000));
                    open("");
                    field.current?.focus();
                  }}
                >
                  {v}
                </button>
              ))}
            </div>
          )}
          {modal === "Magic" && (
            <>
              {id === "friday" && (
                <button className="row" onClick={() => open("Meetup")}>
                  <CalendarDays />
                  Meetup details
                </button>
              )}
              <button
                className="row"
                onClick={() => setReply(msgs.at(-1)?.id || "")}
                disabled={!msgs.length}
              >
                <Reply />
                Reply to latest
              </button>
              <button className="row" onClick={() => open("Emoji")}>
                <Smile />
                Add emoji
              </button>
              {management}
            </>
          )}
          {modal === "Message" && target && (
            <>
              <p>{target.text}</p>
              <button className="row" onClick={() => setReply(target.id)}>
                <Reply />
                Reply
              </button>
              <button
                className="row"
                onClick={() =>
                  act(
                    "save",
                    target.id,
                    p.prefs.saved.includes(target.id)
                      ? "Removed"
                      : "Saved to Moments",
                  )
                }
              >
                <Bookmark />
                {p.prefs.saved.includes(target.id)
                  ? "Remove from Moments"
                  : "Save to Moments"}
              </button>
            </>
          )}
          {modal === "Meetup" && (
            <>
              <Lake />
              <h2>Chikli Lake</h2>
              <p>Friday · 5:00 PM · Asia/Dhaka</p>
              <p>Meet at the campus gate.</p>
              <h3>Going · {p.going.length}</h3>
              {p.going.map((v) => (
                <div key={v} className="row">
                  <Face id={v} size={35} />
                  {person(v).name}
                </div>
              ))}
              <button
                className="primary"
                onClick={() =>
                  act("rsvp", "friday", yes ? "RSVP removed" : "You’re going")
                }
              >
                {yes ? "Cancel RSVP" : "I’m going"}
              </button>
            </>
          )}
        </div>
      </dialog>
      {(hint || error) && (
        <div className="toast" role="status">
          {hint || error}
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Root />);
