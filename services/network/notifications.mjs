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
  const dispatching = new Set(); // reserve in-flight keys before provider I/O
  let retryRun = null;
  // Retries are per-target: only the device whose send threw is
  // retried, never the whole account fan-out (a succeeded device
  // must not be re-notified because a sibling device failed).
  const retries = []; // {accountId, deviceId, provider, kind, dedupKey, roomId, attempt, nextAt}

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
    // Per account+kind: the same event may wake different accounts.
    const seenKey = JSON.stringify([accountId, kind, dedupKey]);
    for (const [k, exp] of seen) if (exp <= now) seen.delete(k);
    if (seen.has(seenKey) || dispatching.has(seenKey))
      return { sent: 0, duplicate: true };
    // Reserve synchronously before the async mute/target lookup. Never
    // evict live keys to make room; that would reopen deduplication.
    check(seen.size + dispatching.size < 10000, "rate_limited");
    dispatching.add(seenKey);
    try {
      if (await muted(accountId, roomId))
        return { sent: 0, muted: true };
      const targets = await pushTokens.targets(accountId);
      seen.set(seenKey, clock() + 3600_000);
      let sent = 0, expired = 0;
      for (const target of targets) {
        try {
          const result = await provider.send({ deviceId: target.deviceId,
            provider: target.provider, kind, dedupKey });
          if (result?.expired) expired++;
          else if (result?.ok === true) sent++;
          else throw new Error("provider did not confirm acceptance");
        } catch {
          if (retries.length < 1000)
            retries.push({ accountId, deviceId: target.deviceId,
              provider: target.provider, kind, dedupKey, roomId,
              attempt: 1, nextAt: clock() + 60_000 });
        }
      }
      return { sent, expired, targets: targets.length };
    } finally {
      dispatching.delete(seenKey);
    }
  }

  // Retry transient failures with bounded exponential backoff.
  // Each job targets exactly one device; the dedup key stays
  // burned from the original dispatch (B-F7), so a retry can
  // never fan out again or double-notify a succeeded device.
  async function drainRetries() {
    const now = clock();
    let attempted = 0, dropped = 0;
    // Atomically detach this due batch before async I/O; jobs added
    // while processing remain queued for the next tick.
    const due = [];
    for (let i = retries.length - 1; i >= 0; i--) {
      if (retries[i].nextAt <= now) due.push(...retries.splice(i, 1));
    }
    for (const job of due) {
      if (job.attempt >= maxAttempts) { dropped++; continue; }
      try {
        if (await muted(job.accountId, job.roomId ?? null)) {
          dropped++; continue;
        }
        // Re-resolve the current registry, not the stale queued target.
        // A revoked, unregistered or moved token must not be retried.
        const current = await pushTokens.targets(job.accountId);
        if (!current.some(t => t.deviceId === job.deviceId && t.provider === job.provider)) {
          dropped++; continue;
        }
        attempted++;
        const result = await provider.send({ deviceId: job.deviceId,
          provider: job.provider, kind: job.kind, dedupKey: job.dedupKey });
        if (!result?.ok && !result?.expired) throw new Error("provider did not confirm acceptance");
      } catch {
        if (retries.length < 1000)
          retries.push({ ...job, attempt: job.attempt + 1,
            nextAt: clock() + Math.min(3600_000, 60_000 * 2 ** job.attempt) });
        else dropped++;
      }
    }
    return { attempted, dropped, pending: retries.length };
  }
  function runRetries() {
    if (!retryRun) retryRun = drainRetries().finally(() => { retryRun = null; });
    return retryRun;
  }

  return { dispatch, runRetries,
    pendingRetries: () => retries.length };
}

// REV-03 synthetic push transport for lab/synthetic staging tests.
// Implements the provider boundary above with no FCM/APNs/WebPush
// credentials and no network. It accepts wake-up fields ONLY: any
// content-bearing field (title/body/sender/data/...) is refused, so
// tests prove the no-private-preview rule by construction. The log
// is bounded; expiredDevices simulates provider token expiry.
export function syntheticPushProvider({ expiredDevices = [],
  maxLog = 1000 } = {}) {
  const expired = new Set(expiredDevices);
  const log = [];
  return {
    synthetic: true,
    log,
    async send(message = {}) {
      const keys = Object.keys(message).sort();
      check(JSON.stringify(keys) ===
        JSON.stringify(["dedupKey", "deviceId", "kind", "provider"]) &&
        typeof message.deviceId === "string" && message.deviceId.length > 0 &&
        ["fcm", "apns", "webpush"].includes(message.provider) &&
        KINDS.includes(message.kind) &&
        typeof message.dedupKey === "string" &&
        message.dedupKey.length >= 1 && message.dedupKey.length <= 128);
      log.push({ ...message });
      if (log.length > maxLog) log.splice(0, log.length - maxLog);
      return expired.has(message.deviceId) ? { expired: true } : { ok: true };
    },
  };
}
