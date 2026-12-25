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
    // B-F7: dedup is per account+kind (key=event id fanned out to
    // all members must notify each), and a muted dispatch must not
    // burn the dedup key for after unmute.
    const seenKey = accountId + ":" + kind + ":" + dedupKey;
    for (const [k, exp] of seen) if (exp <= now) seen.delete(k);
    if (seen.size > 10000) seen.delete(seen.keys().next().value);
    if (seen.has(seenKey)) return { sent: 0, duplicate: true };
    if (await muted(accountId, roomId))
      return { sent: 0, muted: true };
    seen.set(seenKey, now + 3600_000);
    const targets = await pushTokens.targets(accountId);
    let sent = 0, expired = 0;
    for (const target of targets) {
      try {
        const result = await provider.send({ deviceId: target.deviceId,
          provider: target.provider, kind, dedupKey });
        if (result?.expired) expired++;
        else sent++;
      } catch {
        if (retries.length < 1000)
          retries.push({ accountId, deviceId: target.deviceId,
            provider: target.provider, kind, dedupKey, roomId,
            attempt: 1, nextAt: now + 60_000 });
      }
    }
    return { sent, expired, targets: targets.length };
  }

  // Retry transient failures with bounded exponential backoff.
  // Each job targets exactly one device; the dedup key stays
  // burned from the original dispatch (B-F7), so a retry can
  // never fan out again or double-notify a succeeded device.
  async function runRetries() {
    const now = clock();
    let attempted = 0, dropped = 0;
    for (let i = retries.length - 1; i >= 0; i--) {
      const job = retries[i];
      if (job.nextAt > now) continue;
      retries.splice(i, 1);
      if (job.attempt >= maxAttempts) { dropped++; continue; }
      // Mute is rechecked at retry time: a room muted since the
      // original dispatch drops the retry unsent.
      if (await muted(job.accountId, job.roomId ?? null)) {
        dropped++; continue;
      }
      attempted++;
      try {
        await provider.send({ deviceId: job.deviceId,
          provider: job.provider, kind: job.kind,
          dedupKey: job.dedupKey });
      } catch {
        if (retries.length < 1000)
          retries.push({ ...job, attempt: job.attempt + 1,
            nextAt: now + Math.min(3600_000, 60_000 * 2 ** job.attempt) });
      }
    }
    return { attempted, dropped, pending: retries.length };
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
