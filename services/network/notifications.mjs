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
  const seen = new Map(); // dedupKey -> expiresAt
  const retries = []; // {accountId, dedupKey, kind, attempt, nextAt}

  async function muted(accountId, roomId) {
    if (!roomId || !database) return false;
    return database.transaction(async (db) => {
      const { rows } = await db.query(
        "SELECT mute_until FROM orbit_chat_prefs WHERE account_id=$1 AND room_id=$2",
        [accountId, roomId]);
      return rows[0]?.mute_until && +rows[0].mute_until > clock();
    });
  }

  async function dispatch(accountId, dedupKey, kind, roomId = null) {
    check(typeof accountId === "string" && typeof dedupKey === "string" &&
      dedupKey.length >= 1 && dedupKey.length <= 128 && KINDS.includes(kind));
    const now = clock();
    for (const [k, exp] of seen) if (exp <= now) seen.delete(k);
    if (seen.has(dedupKey)) return { sent: 0, duplicate: true };
    seen.set(dedupKey, now + 3600_000);
    if (await muted(accountId, roomId))
      return { sent: 0, muted: true };
    const targets = await pushTokens.targets(accountId);
    let sent = 0, expired = 0;
    for (const target of targets) {
      try {
        const result = await provider.send({ deviceId: target.deviceId,
          provider: target.provider, kind, dedupKey });
        if (result?.expired) expired++;
        else sent++;
      } catch {
        retries.push({ accountId, dedupKey, kind, attempt: 1,
          nextAt: now + 60_000 });
      }
    }
    return { sent, expired, targets: targets.length };
  }

  // Retry transient failures with bounded exponential backoff.
  async function runRetries() {
    const now = clock();
    let attempted = 0, dropped = 0;
    for (let i = retries.length - 1; i >= 0; i--) {
      const job = retries[i];
      if (job.nextAt > now) continue;
      retries.splice(i, 1);
      if (job.attempt >= maxAttempts) { dropped++; continue; }
      attempted++;
      seen.delete(job.dedupKey);
      const before = retries.length;
      await dispatch(job.accountId, job.dedupKey, job.kind);
      // dispatch re-queues at attempt 1 on failure; restore count.
      for (let j = before; j < retries.length; j++) {
        retries[j].attempt = job.attempt + 1;
        retries[j].nextAt = now + Math.min(3600_000, 60_000 * 2 ** job.attempt);
      }
    }
    return { attempted, dropped, pending: retries.length };
  }

  return { dispatch, runRetries,
    pendingRetries: () => retries.length };
}
