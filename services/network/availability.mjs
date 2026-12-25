// B05 Social Battery / quiet hours prototype (isolated).
// Temporary availability with automatic expiry; no public scores,
// no pressure to respond. Quiet hours evaluated in Asia/Dhaka.
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const STATUSES = ["available", "busy", "quiet", "away"];

export function dhakaMinutes(nowMs) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka", hour: "2-digit", minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(nowMs));
  const hour = Number(parts.find((p) => p.type === "hour").value);
  const minute = Number(parts.find((p) => p.type === "minute").value);
  return hour * 60 + minute;
}

export function inQuietHours(nowMs, startMin, endMin) {
  const now = dhakaMinutes(nowMs);
  if (startMin === endMin) return false;
  return startMin < endMin
    ? now >= startMin && now < endMin
    : now >= startMin || now < endMin; // wraps midnight
}

export function availabilityService(database, resolve, clock = Date.now) {
  const entries = new Map(); // account -> {status, expiresAt, quietStart, quietEnd}

  async function set(access, data) {
    check(data && STATUSES.includes(data.status));
    check(Number.isInteger(data.ttlMinutes) &&
      data.ttlMinutes >= 5 && data.ttlMinutes <= 24 * 60);
    for (const key of ["quietStart", "quietEnd"]) {
      check(data[key] === undefined ||
        (Number.isInteger(data[key]) && data[key] >= 0 && data[key] < 1440));
    }
    check((data.quietStart === undefined) === (data.quietEnd === undefined));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const entry = {
        status: data.status,
        expiresAt: clock() + data.ttlMinutes * 60000,
        quietStart: data.quietStart ?? null,
        quietEnd: data.quietEnd ?? null,
      };
      entries.set(principal.accountId, entry);
      return { status: entry.status, expiresAt: new Date(entry.expiresAt) };
    });
  }

  async function clear(access) {
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      entries.delete(principal.accountId);
      return {};
    });
  }

  // Friends-only view; expired entries vanish; quiet hours mask status.
  async function friends(access) {
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      const { rows } = await db.query(
        `SELECT CASE WHEN a=$1 THEN b ELSE a END AS id FROM orbit_friends
         WHERE a=$1 OR b=$1`,
        [principal.accountId],
      );
      const now = clock();
      const { rows: blocks } = await db.query(
        `SELECT actor,target FROM orbit_blocks WHERE actor=$1 OR target=$1`,
        [principal.accountId]);
      const blockedIds = new Set(blocks.map((b) =>
        b.actor === principal.accountId ? b.target : b.actor));
      const result = [];
      for (const { id } of rows) {
        if (blockedIds.has(id)) continue;
        const entry = entries.get(id);
        if (!entry) continue;
        if (entry.expiresAt <= now) { entries.delete(id); continue; }
        const quiet = entry.quietStart !== null && entry.quietEnd !== null &&
          inQuietHours(now, entry.quietStart, entry.quietEnd);
        result.push({
          id,
          status: quiet ? "quiet" : entry.status,
          expiresAt: new Date(entry.expiresAt),
        });
      }
      return result.sort((x, y) => x.id.localeCompare(y.id));
    });
  }

  function sweep(now = clock()) {
    let removed = 0;
    for (const [accountId, entry] of entries)
      if (entry.expiresAt <= now) { entries.delete(accountId); removed++; }
    return removed;
  }
  return { set, clear, friends, sweep,
    disconnect: (accountId) => entries.delete(accountId) };
}
