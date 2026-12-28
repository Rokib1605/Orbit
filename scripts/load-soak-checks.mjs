import { createHash } from "node:crypto";
// These assertions apply only to the synthetic driver. Its rooms start
// empty, with fixed membership and no hidden, edited or deleted events.
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const text = value => typeof value === "string" && value.length > 0;
const message = (event, room) => record(event) && event.kind === "message" &&
  event.room === room && Number.isSafeInteger(event.seq) && event.seq > 0 &&
  text(event.id) && text(event.clientId) && text(event.envelope);

export function validReply(op, data, body) {
  if (body?.version !== 1 || Object.hasOwn(body, "error") || !record(body.result)) return false;
  const result = body.result;
  switch (op) {
    case "typing_set":
      return Object.keys(result).length === 0;
    case "send":
      return result.duplicate === false && message(result.event, data.room) &&
        result.event.clientId === data.clientId && result.event.envelope === data.envelope;
    case "sync":
      return Array.isArray(result.events) && result.events.length <= data.limit &&
        typeof result.more === "boolean" && (!result.more || result.events.length > 0) &&
        result.next === data.after + result.events.length &&
        result.events.every((event, i) => message(event, data.room) &&
          event.seq === data.after + i + 1);
    case "room_state":
      return [result.typing, result.online].every(list => Array.isArray(list) && list.every(text));
    case "refresh":
      return text(result.access) && text(result.refresh) &&
        result.access !== data.access && result.refresh !== data.refresh;
    default:
      return false;
  }
}

// A busy room can paginate before reaching this sender's own event.
// Do not count that as verification until the event has actually appeared.
export function checkEcho(sent, page) {
  if (page.next < sent.seq) return page.more ? "pending" : "missing";
  const event = page.events.find(value => value.seq === sent.seq);
  return event && event.id === sent.id && event.clientId === sent.clientId &&
    event.envelope === sent.envelope ? "matched" : "missing";
}

// Compare ordered streams across fixed members and check the expected count.
// Keep one rolling digest per reader without retaining full event histories.
export function stream() {
  const hash=createHash("sha256");
  let count=0;
  return {
    append(event) {
      hash.update(JSON.stringify([event.room,event.seq,event.id,event.sender,
        event.clientId,event.envelope])+"\n");
      count++;
    },
    finish() {return {count,digest:hash.digest("hex")};}
  };
}

export function converged(readers, expected) {
  return readers.length>=2 && readers.every(reader=>
    reader.count===expected && reader.digest===readers[0].digest);
}
