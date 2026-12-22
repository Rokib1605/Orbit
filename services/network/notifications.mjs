// MB17 provider-independent push notification dispatch.
//
// Payloads are wake-up only: kind + dedup key, never message
// content, titles or sender names. A push is not proof of message
// delivery and is kept separate from messaging correctness.
//
// Provider boundary: a real adapter (FCM/APNs/WebPush) implements
// send({deviceId, provider, kind, dedupKey}) and returns
// {ok:true} or {expired:true} or throws for transient failure.
// NOTE: orbit_push_tokens currently stores token HASHES, which no
// provider can dispatch to. Before real delivery, tokens must move
// to a sealed vault (encrypted at rest with a KMS/secret-managed
// key, decrypted only inside the provider adapter). Until then
// this dispatcher is exercised only with synthetic providers and
// real push delivery is BLOCKED on owner provider credentials.
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const KINDS = ["message", "call", "reminder", "meetup"];

export function notificationDispatcher({ database, pushTokens, provider,
  clock = Date.now, maxAttempts = 5 } = {}) {
  check(provider && typeof provider.send === "function");
  check(Number.isInteger(maxAttempts) && maxAttempts >= 1 && maxAttempts <= 10);
  const seen = new Map(); // account + kind + dedup key -> expiresAt
  const retries = []; // per-target retry jobs

  async function muted(accountId, roomId) {
    if (!roomId || !database) return false;
    return database.transaction(async (db) => {
      const { rows } = await db.query(
        "SELECT mute_until FROM orbit_chat_prefs WHERE account_id=$1 AND room_id=$2",
        [accountId, roomId]);
      return rows[0]?.mute_until && +rows[0].mute_until > clock();
    });
  }

  // Keep the retry bound to the individual failed device/provider.
  // A retry must neither redeliver to successful targets nor bypass a
  // conversation mute, and the dedup key is scoped to the recipient.
  const maxPending = 10000;
  async function attempt(target, job) {
    try {
      const result = await provider.send({ deviceId: target.deviceId,
        provider: target.provider, kind: job.kind, dedupKey: job.dedupKey });
      if (result?.expired) return "expired";
      if (result?.ok === true) return "sent";
      throw new Error("unconfirmed provider response");
    } catch {
      return "retry";
    }
  }

  async function dispatch(accountId, dedupKey, kind, roomId = null) {
    check(typeof accountId === "string" && typeof dedupKey === "string" &&
      dedupKey.length >= 1 && dedupKey.length <= 128 && KINDS.includes(kind));
    const now = clock();
    for (const [k, exp] of seen) if (exp <= now) seen.delete(k);
    const key = JSON.stringify([accountId, dedupKey, kind]);
    if (seen.has(key)) return { sent: 0, duplicate: true };
    check(seen.size < maxPending, "rate_limited");
    seen.set(key, now + 3600_000);
    if (await muted(accountId, roomId))
      return { sent: 0, muted: true };
    const targets = await pushTokens.targets(accountId);
    let sent = 0, expired = 0;
    for (const target of targets) {
      const job = { accountId, dedupKey, kind, roomId, target,
        attempt: 1, nextAt: now + 60_000 };
      const result = await attempt(target, job);
      if (result === "expired") expired++;
      else if (result === "sent") sent++;
      else if (retries.length < maxPending) retries.push(job);
    }
    return { sent, expired, targets: targets.length };
  }

  async function runRetries() {
    const now = clock();
    let attempted = 0, dropped = 0;
    // Remove due jobs synchronously before awaiting provider calls, so
    // concurrent ticks cannot claim the same jobs.
    const due = [];
    for (let i = retries.length - 1; i >= 0; i--)
      if (retries[i].nextAt <= now) due.push(...retries.splice(i, 1));
    for (const job of due) {
      if (job.attempt >= maxAttempts || await muted(job.accountId, job.roomId)) {
        dropped++; continue;
      }
      const targets = await pushTokens.targets(job.accountId);
      const target = targets.find(t => t.deviceId === job.target.deviceId &&
        t.provider === job.target.provider);
      if (!target) { dropped++; continue; }
      attempted++;
      const result = await attempt(target, job);
      if (result === "retry" && retries.length < maxPending) {
        retries.push({...job, attempt: job.attempt + 1,
          nextAt: now + Math.min(3600_000, 60_000 * 2 ** job.attempt)});
      }
    }
    return { attempted, dropped, pending: retries.length };
  }

  return { dispatch, runRetries,
    pendingRetries: () => retries.length };
}
