import data from "./pilot.json" with { type: "json" };
export const people = data.people;
export const person = (id: string) => people.find((x) => x.id === id)!;
export type Room = (typeof data.rooms)[number];
export type Msg = {
  id: string;
  from: string;
  room: string;
  text: string;
  at: number;
  art?: string;
  reply?: string;
};
export type Command = {
  kind: string;
  id: string;
  text?: string;
  room?: string;
  reply?: string;
};
type Pref = { saved: string[]; muted: string[]; read: Record<string, number> };
type Request = { from: string; to: string };
export function fresh(now = Date.now()) {
  return {
    version: 1,
    rooms: structuredClone(data.rooms),
    messages: data.messages.map(({ minutes, ...x }) => ({
      ...x,
      at: now - minutes * 60000,
    })) as Msg[],
    requests: [] as Request[],
    blocks: [] as Request[],
    going: ["maya", "nila"],
    prefs: Object.fromEntries(
      people.map((p) => [p.id, { saved: [], muted: [], read: {} }]),
    ) as Record<string, Pref>,
  };
}
type State = ReturnType<typeof fresh>;
const pair = (a: string, b: string) => [a, b].sort().join("-");
const other = (r: Room, id: string) => r.members.find((v) => v !== id)!;
const direct = (a: string, b: string) => pair(a, b);
const includesPair = (r: Request, a: string, b: string) =>
  pair(r.from, r.to) === pair(a, b);
function blocked(s: State, a: string, b: string) {
  return s.blocks.some((x) => includesPair(x, a, b));
}
function canSee(s: State, a: string, r: Room) {
  return r.members.includes(a) && (!!r.name || !blocked(s, a, other(r, a)));
}
export function view(s: State, a: string) {
  const rooms = s.rooms.filter((r) => canSee(s, a, r));
  return {
    version: s.version,
    me: a,
    rooms,
    messages: s.messages.filter((m) => rooms.some((r) => r.id === m.room)),
    prefs: s.prefs[a],
    going: rooms.some((x) => x.id === "friday") ? s.going : [],
    contacts: people
      .filter((p) => p.id !== a)
      .map((p) => {
        const b = p.id;
        const state = s.blocks.some((x) => x.from === a && x.to === b)
          ? "blocked"
          : blocked(s, a, b)
            ? "unavailable"
            : rooms.some((r) => r.id === direct(a, b))
              ? "friends"
              : s.requests.some((x) => x.from === a && x.to === b)
                ? "sent"
                : s.requests.some((x) => x.to === a && x.from === b)
                  ? "incoming"
                  : "new";
        return { ...p, state };
      }),
  };
}
export type Profile = ReturnType<typeof view> & {
  devices: { id: string; label: string; current: boolean }[];
};
function toggle(a: string[], id: string) {
  if (a.includes(id)) a.splice(a.indexOf(id), 1);
  else a.push(id);
}
export function apply(s: State, a: string, c: Command, now = Date.now()) {
  const { id, kind } = c,
    p = s.prefs[a];
  if (!person(a) || typeof id !== "string" || !id || id.length > 100)
    throw Error("Invalid selection");
  const allowed = (id: string) =>
    s.rooms.some((r) => r.id === id && canSee(s, a, r));
  const msg = (id: string) =>
    s.messages.find((m) => m.id === id && allowed(m.room));
  if (kind === "send") {
    const text = typeof c.text === "string" ? c.text.trim() : "";
    if (
      !c.room ||
      !allowed(c.room) ||
      !text ||
      text.length > 2000 ||
      !/^[-a-z0-9]{8,80}$/i.test(id)
    )
      throw Error("Cannot send this message");
    if (
      c.reply !== undefined &&
      (typeof c.reply !== "string" || msg(c.reply)?.room !== c.room)
    )
      throw Error("Reply unavailable");
    const old = s.messages.find((m) => m.id === id);
    if (old) {
      if (
        old.from === a &&
        old.room === c.room &&
        old.text === text &&
        old.reply === c.reply
      )
        return;
      throw Error("Message ID conflict");
    }
    s.messages.push({
      id,
      room: c.room,
      text,
      at: now,
      from: a,
      reply: c.reply,
    });
  } else if (kind === "read" && msg(id)) {
    const room = msg(id)!.room;
    const n =
      s.messages.filter((m) => m.room === room).findIndex((m) => m.id === id) +
      1;
    if ((p.read[room] || 0) >= n) return;
    p.read[room] = n;
  } else if (kind === "mute" && allowed(id)) toggle(p.muted, id);
  else if (kind === "save" && msg(id)) toggle(p.saved, id);
  else if (kind === "rsvp" && id === "friday" && allowed(id))
    toggle(s.going, a);
  else {
    if (a === id || !person(id)) throw Error("Unavailable contact");
    const clear = () => {
      s.requests = s.requests.filter((x) => !includesPair(x, a, id));
    };
    if (kind === "block") {
      clear();
      if (!s.blocks.some((x) => x.from === a && x.to === id))
        s.blocks.push({ from: a, to: id });
    } else if (kind === "unblock")
      s.blocks = s.blocks.filter((x) => x.from !== a || x.to !== id);
    else if (blocked(s, a, id) || allowed(direct(a, id)))
      throw Error("Contact unavailable");
    else if (
      kind === "request" &&
      !s.requests.some((x) => includesPair(x, a, id))
    )
      s.requests.push({ from: a, to: id });
    else if (
      kind === "accept" &&
      s.requests.some((x) => x.from === id && x.to === a)
    ) {
      clear();
      s.rooms.push({ id: direct(a, id), name: "", members: [a, id] });
    } else if (kind === "dismiss") clear();
    else throw Error("Action unavailable");
  }
  s.version++;
}
