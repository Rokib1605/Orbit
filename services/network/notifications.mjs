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

export function notificationDispatcher(options = {}) {
  // B50-C: snapshot wiring fields exactly once; a throwing
  // options getter is the pinned invalid_request, not raw.
  check(options && typeof options === "object" &&
    !Array.isArray(options));
  let database, pushTokens, provider, clock, maxAttempts, quietCheck;
  try {
    database = options.database; pushTokens = options.pushTokens;
    provider = options.provider;
    // B53-C: exactly one read per option (getter flip).
    const clockOpt = options.clock, maxOpt = options.maxAttempts,
      quietOpt = options.quietCheck;
    clock = clockOpt === undefined ? Date.now : clockOpt;
    maxAttempts = maxOpt === undefined ? 5 : maxOpt;
    quietCheck = quietOpt === undefined ? null : quietOpt;
  } catch { check(false); }
  check(typeof clock === "function");
  // B50-C: pin database.transaction bound at construction
  // (push-tokens parity); shapeless database fails the mute
  // check closed unavailable instead of crashing raw, and a
  // post-wiring swap cannot retarget the mute query.
  check(!Array.isArray(database) && !Array.isArray(provider) && !Array.isArray(pushTokens));
  let transactionFn = null;
  if (database !== null && database !== undefined) {
    try {
      // B60-C: an array database carrying transaction wired
      // the mute query (provider parity below); shapeless.
      transactionFn = typeof database === "object" &&
          !Array.isArray(database)
        ? database.transaction : null;
    } catch { transactionFn = null; }
    if (typeof transactionFn === "function")
      // B52-C: intrinsic bind -- own bind must not substitute
      // another fn or crash construction (B51-C parity).
      transactionFn = Function.prototype.bind.call(transactionFn, database);    else transactionFn = false; // wired but shapeless
  }
  const tick = () => {
    let at;
    try { at = clock(); } catch { check(false, "unavailable"); }
    check(Number.isFinite(at), "unavailable");
    return at;
  };
  // B45-A BA45-5: snapshot provider.send and the pushTokens
  // methods once, bound (media/TURN/pushDispatch parity).
  // Re-reading them per dispatch let swapping methods after
  // construction retarget sends/targets; a throwing getter
  // is the pinned invalid_request, not a raw crash.
  let providerSend = null, targetsFn = null, removeFn = null;
  try {
    // B60-C: array provider/pushTokens carrying the methods
    // wired the dispatcher (B59-C residual); arrays are
    // shapeless wiring, construction refuses pinned.
    providerSend = provider && typeof provider === "object" &&
        !Array.isArray(provider)
      ? provider.send : null;
    targetsFn = pushTokens && typeof pushTokens === "object" &&
        !Array.isArray(pushTokens)
      ? pushTokens.targets : null;
    removeFn = pushTokens && typeof pushTokens === "object" &&
        !Array.isArray(pushTokens)
      ? pushTokens.removeTarget : null;
  } catch { providerSend = targetsFn = removeFn = null; }
  check(typeof providerSend === "function" &&
    typeof targetsFn === "function");
  // B52-A BA52-4: intrinsic bind -- the provider function's
  // own .bind could substitute an unvalidated function for
  // the validated one (B51-C residual; same fix in
  // reminders/sessions/calls/mls/push-tokens).
  providerSend = Function.prototype.bind.call(providerSend, provider);
  targetsFn = Function.prototype.bind.call(targetsFn, pushTokens);
  removeFn = typeof removeFn === "function"
    ? Function.prototype.bind.call(removeFn, pushTokens) : null;
  // B1-A F09: optional quietCheck(accountId) -> bool (availability
  // quietInfo). Quiet suppresses dispatch like chat mute and does
  // not burn the dedup key; retries recheck and drop when quiet.
  check(quietCheck === null || typeof quietCheck === "function");
  check(Number.isInteger(maxAttempts) && maxAttempts >= 1 && maxAttempts <= 10);
  const seen = new Map(); // dedupKey -> expiresAt
  const inflightDispatch = new Map(); // dedupKey -> Promise<retained>
  // Retries are per-target: only the device whose send threw is
  // retried, never the whole account fan-out (a succeeded device
  // must not be re-notified because a sibling device failed).
  const retries = []; // {accountId, deviceId, provider, kind, dedupKey, roomId, attempt, nextAt}

  async function muted(accountId, roomId) {
    if (!roomId || transactionFn === null) return false;
    check(transactionFn !== false, "unavailable");
    // B61-A BA61-4: a transaction that never ran the
    // mute query and returned truthy suppressed dispatch
    // as muted. The callback must run and answer boolean.
    let answered = false;
    const answer = await transactionFn(async (db) => {
      const result = await db.query(
        "SELECT mute_until FROM orbit_chat_prefs WHERE account_id=$1 AND room_id=$2",
        [accountId, roomId]);
      // B50-C: snapshot the row once; shapeless/flipping
      // driver results fail closed unavailable, never raw.
      let muteRaw;
      try {
        // B61-A: a function-shaped result carrying rows
        // suppressed dispatch (array parity, B60-C).
        check(result && typeof result === "object" &&
          !Array.isArray(result), "unavailable");
        const rows = result.rows;
        check(Array.isArray(rows));
        // B60-C: an array mute row carrying mute_until
        // suppressed dispatch; a shapeless row fails the
        // mute check closed unavailable (audit parity).
        const row = rows[0];
        check(row === undefined || row === null ||
          (typeof row === "object" && !Array.isArray(row)),
          "unavailable");
        muteRaw = row?.mute_until;
      } catch (e) {
        if (e?.code) throw e;
        check(false, "unavailable");
      }
      // B9-B AE4: mute_until is capped at now+366 d when set,
      // but a mute set while the clock was stepped forward
      // kept suppressing dispatch for years after correction
      // (verified muted at +10 y). Remaining mute beyond the
      // whole 366 d cap (+60 s skew) is a broken clock, not a
      // mute; the stored value stays visible/unmutable in
      // chat prefs, it just no longer suppresses.
      // B61-A: BigInt/Symbol mute_until crashed raw on
      // +muteRaw. Only Date / finite number / null are a
      // mute reading; anything else fails closed.
      check(muteRaw === null || muteRaw === undefined ||
        muteRaw instanceof Date ||
        (typeof muteRaw === "number" &&
          Number.isFinite(muteRaw)), "unavailable");
      const muteUntil = muteRaw && +muteRaw;
      const at = tick();
      answered = true;
      return Boolean(muteUntil && muteUntil > at &&
        muteUntil - at <= 366 * 86400_000 + 60_000);
    });
    check(answered && typeof answer === "boolean",
      "unavailable");
    return answer;
  }

  async function dispatchAttempt(accountId, dedupKey, kind, roomId = null) {
    // B7-B AC3: accountId was unbounded (it is retained in the
    // dedup map key and retry jobs); bound it like dedupKey.
    check(typeof accountId === "string" && accountId.length >= 1 &&
      accountId.length <= 128 && typeof dedupKey === "string" &&
      dedupKey.length >= 1 && dedupKey.length <= 128 && KINDS.includes(kind) &&
      // B12-B AH4: roomId was unvalidated -- an object/huge
      // value was retained verbatim in retry jobs and handed
      // to the mute query (verified dispatch accepted {}).
      (roomId === null || (typeof roomId === "string" &&
        roomId.length >= 1 && roomId.length <= 128)));
    const now = tick();
    // B-F7: dedup is per account+kind (key=event id fanned out to
    // all members must notify each), and a muted dispatch must not
    // burn the dedup key for after unmute.
    // B2-B: JSON key -- colon-joining let crafted account/dedup
    // pairs collide across accounts/kinds.
    const seenKey = JSON.stringify([accountId, kind, dedupKey]);
    // AUTONOMOUS-NEXT2-A: the full-map expiry scan ran on every
    // dispatch (10k entries = 10k steps per notification).
    // Expire the specific key; scan only at capacity.
    // B8-B AD6: a dedup stamp minted while the clock was
    // stepped forward (expiry years out) deduped the same
    // event forever after correction (verified still
    // duplicate at +2 h; the window is 1 h), and retry jobs
    // queued then had nextAt years out, occupying retry slots
    // and never running (verified pending a day later). A
    // stamp further out than its whole window is a broken
    // clock, not dedup/backoff.
    const seenExpiry = seen.get(seenKey);
    if (seenExpiry !== undefined &&
        (seenExpiry <= now || seenExpiry - now > 3600_000))
      seen.delete(seenKey);
    // B19-B AO5: at capacity the oldest key was evicted even
    // when unexpired, so flooding 10k distinct dedup keys
    // evicted a victim's key (possibly the very key being
    // re-dispatched, as the oldest) and the same event
    // notified again inside its dedup hour. Never evict an
    // unexpired key (the bucket-limiter rule): expire dead
    // stamps, then a genuinely new key fails closed
    // rate_limited; an existing key still dedups below.
    if (seen.size >= 10000 && !seen.has(seenKey)) {
      for (const [k, exp] of seen)
        if (exp <= now || exp - now > 3600_000) seen.delete(k);
      check(seen.size < 10000, "rate_limited");
    }
    if (seen.has(seenKey)) return { sent: 0, duplicate: true };
    // B2-B W2: reserve the dedup key BEFORE the mute/quiet
    // awaits. Previously two concurrent dispatches of the same
    // event both passed the seen check, both awaited muted(),
    // and both sent. A muted/quiet/throwing check unburns only
    // our own reservation, so a later retry still dispatches;
    // a concurrent duplicate during the check dedups (same
    // semantics as the target-lookup window below).
    seen.set(seenKey, now + 3600_000);
    const unburn = () => {
      if (seen.get(seenKey) === now + 3600_000) seen.delete(seenKey);
    };
    try {
      if (await muted(accountId, roomId)) {
        unburn();
        return { sent: 0, muted: true };
      }
      // B50-C: only exact true suppresses (a truthy "false"
      // string previously suppressed the wake-up).
      if (quietCheck && await quietCheck(accountId) === true) {
        unburn();
        return { sent: 0, quiet: true };
      }
    } catch (error) {
      unburn();
      throw error;
    }
    let targets;
    try {
      targets = await targetsFn(accountId);
      if (!Array.isArray(targets)) throw new Error("invalid targets");
      // B7-B AC3 (B6 residual): the target list was trusted
      // verbatim. One malformed entry (null / missing fields)
      // threw a TypeError mid-fan-out -- after earlier devices
      // were already sent, with the dedup key burned, so the
      // remaining devices were never notified and a retry
      // deduped (verified). Duplicates double-notified, and
      // the list itself was unbounded. Real targets are
      // bounded by devices (<=10) x providers (3): keep only
      // well-formed entries, dedupe by device+provider, cap
      // at 30. Malformed entries are dropped, never fatal.
      const seenTargets = new Set();
      const cleanTargets = [];
      // B50-C: bounded scan (real fan-out <=30) with per-element
      // guard; a throwing element getter is a malformed entry
      // to drop, and an unbounded provider list cannot stall
      // dispatch iterating malformed entries forever.
      const scan = Math.min(targets.length, 300);
      for (let ti = 0; ti < scan; ti++) {
        let target;
        try { target = targets[ti]; } catch { continue; }
        // B45-A BA45-5: read each target field exactly once;
        // filter/key/map re-reads let a getter validate one
        // deviceId/provider and dispatch to another.
        let deviceId, targetProvider, tokenHash;
        try {
          // B60-C: an array target entry carrying the fields
          // was dispatched to; drop it like any malformed
          // entry (never fatal, never sent).
          if (!target || typeof target !== "object" ||
              Array.isArray(target)) continue;
          deviceId = target.deviceId;
          targetProvider = target.provider;
          tokenHash = target.tokenHash;
        } catch { continue; }
        if (typeof deviceId !== "string" ||
            deviceId.length < 1 || deviceId.length > 128 ||
            !["fcm", "apns", "webpush"].includes(targetProvider))
          continue;
        const key = JSON.stringify([deviceId, targetProvider]);
        if (seenTargets.has(key)) continue;
        seenTargets.add(key);
        cleanTargets.push({ deviceId, provider: targetProvider,
          // B25-B AU4: tokenHash shape-bound, copy only.
          tokenHash: typeof tokenHash === "string" &&
            /^[A-Za-z0-9_-]{43}$/.test(tokenHash)
            ? tokenHash : undefined });
        if (cleanTargets.length >= 30) break;
      }
      targets = cleanTargets;
    } catch (error) {
      // AUTONOMOUS-NEXT2-A: the dedup key was burned before the
      // target lookup, so a transient DB failure permanently
      // lost the notification -- the retry returned duplicate.
      // Unburn (only our own reservation) and rethrow; a
      // concurrent duplicate during the lookup still dedups.
      unburn();
      throw error;
    }
    // B14-B AJ6: no targets (no registered device, or every
    // entry malformed/dropped) sent nothing yet burned the
    // dedup key for the full hour, so registering a device
    // and redispatching the same event returned duplicate and
    // the wake-up was lost. Muted/quiet already unburn for
    // the same reason -- suppression is temporary; so is
    // having no device. Unburn only our own reservation.
    if (targets.length === 0) {
      unburn();
      return { sent: 0, expired: 0, targets: 0 };
    }
    let sent = 0, expired = 0, queued = 0;
    for (const target of targets) {
      try {
        const rawResult = await providerSend({ deviceId: target.deviceId,
          provider: target.provider, kind, dedupKey });
        // B50-C: snapshot ok/expired exactly once; both-true
        // is ambiguous and must not prune a live token.
        let result;
        try {
          // B60-C: an array result carrying ok/expired
          // counted as sent/pruned; shapeless is transient.
          result = rawResult && typeof rawResult === "object" &&
              !Array.isArray(rawResult)
            ? { ok: rawResult.ok, expired: rawResult.expired } : {};
        } catch { result = {}; }
        if (result.ok === true && result.expired === true)
          throw new Error("ambiguous provider result");
        // B12-B AH4: any non-expired result counted as sent,
        // so a provider returning {ok:false} (or null/{})
        // silently lost the wake-up with no retry queued
        // (verified sent:1, pendingRetries 0). Only ok:true
        // is a send; expired:true is expiry; anything else
        // takes the transient-failure retry path below.
        if (result?.expired === true) {
          expired++;
          // B20-B AP4: an expired token stayed registered, so
          // every later dispatch re-tried the dead target until
          // 90-day cleanup. Prune it hash-guarded (see
          // push-tokens.removeTarget); a prune failure never
          // loses the other targets' results.
          if (removeFn && typeof target.tokenHash === "string")
            await removeFn(target.deviceId,
              target.provider, target.tokenHash).catch(() => {});
        }
        else if (result?.ok === true) sent++;
        else throw new Error("invalid provider result");
      } catch {
        if (retries.length < 1000) {
          queued++;
          retries.push({ accountId, deviceId: target.deviceId,
            provider: target.provider, tokenHash: target.tokenHash,
            kind, dedupKey, roomId,
            attempt: 1, nextAt: now + 60_000 });
        }
      }
    }
    // B21-B AQ3: all targets expired (or every failure hit a
    // full retry queue) sent nothing and queued nothing, yet
    // the dedup key stayed burned for the hour, so
    // re-registering a device and redispatching the same
    // event returned duplicate and the wake-up was lost --
    // the AJ6 no-targets mirror. Unburn only our reservation;
    // any send or queued retry keeps the key burned.
    if (sent === 0 && queued === 0) unburn();
    return { sent, expired, targets: targets.length };
  }

  // B28-B AX1: the dedup key is burned before the muted/quiet/
  // target awaits and unburned when nothing sent, but a concurrent
  // dispatch of the same key during those awaits already returned
  // duplicate:true -- so when the first attempt unburned, the
  // wake-up was lost and the second caller believed it had been
  // sent. Serialize same-key attempts: a concurrent caller waits
  // for the in-flight attempt and only reports duplicate if that
  // attempt actually retained the key (sent or queued a retry);
  // otherwise it makes its own attempt.
  async function dispatch(accountId, dedupKey, kind, roomId = null) {
    if (typeof accountId !== "string" || typeof dedupKey !== "string" ||
        !KINDS.includes(kind))
      return dispatchAttempt(accountId, dedupKey, kind, roomId);
    const seenKey = JSON.stringify([accountId, kind, dedupKey]);
    for (;;) {
      const existing = inflightDispatch.get(seenKey);
      if (existing) {
        if (await existing) return { sent: 0, duplicate: true };
        continue;
      }
      let settle;
      const attempt = new Promise((resolve) => { settle = resolve; });
      inflightDispatch.set(seenKey, attempt);
      try {
        const result = await dispatchAttempt(accountId, dedupKey, kind, roomId);
        settle(seen.has(seenKey));
        return result;
      } catch (error) {
        settle(seen.has(seenKey));
        throw error;
      } finally {
        if (inflightDispatch.get(seenKey) === attempt)
          inflightDispatch.delete(seenKey);
      }
    }
  }

  // Retry transient failures with bounded exponential backoff.
  // Each job targets exactly one device; the dedup key stays
  // burned from the original dispatch (B-F7), so a retry can
  // never fan out again or double-notify a succeeded device.
  async function runRetries() {
    const now = tick();
    let attempted = 0, dropped = 0;
    for (let i = retries.length - 1; i >= 0; i--) {
      const job = retries[i];
      // AD6: max backoff is 1 h; a nextAt further out is a
      // stepped-clock stamp -- attempt it now (attempts still
      // bound termination) instead of parking it for years.
      if (job.nextAt > now && job.nextAt - now <= 3600_000) continue;
      retries.splice(i, 1);
      if (job.attempt >= maxAttempts) { dropped++; continue; }
      // Mute is rechecked at retry time: a room muted since the
      // original dispatch drops the retry unsent.
      // AUTONOMOUS-NEXT2-A: a throwing mute check (DB down)
      // lost the already-spliced job and aborted the remaining
      // retries. Requeue with backoff (attempt counted, so a
      // permanently broken check still terminates) and continue.
      let isMuted;
      try {
        isMuted = await muted(job.accountId, job.roomId ?? null);
      } catch {
        if (retries.length < 1000)
          retries.push({ ...job, attempt: job.attempt + 1,
            nextAt: now + Math.min(3600_000, 60_000 * 2 ** job.attempt) });
        continue;
      }
      if (isMuted) {
        dropped++; continue;
      }
      // B1-A: quiet at retry time drops the retry unsent (the
      // wake-up is stale by the time quiet ends; the in-app inbox
      // remains the source of truth). A throwing check requeues
      // with backoff like the mute check above.
      if (quietCheck) {
        let isQuiet;
        try { isQuiet = await quietCheck(job.accountId) === true; }
        catch {
          if (retries.length < 1000)
            retries.push({ ...job, attempt: job.attempt + 1,
              nextAt: now + Math.min(3600_000, 60_000 * 2 ** job.attempt) });
          continue;
        }
        if (isQuiet) { dropped++; continue; }
      }
      attempted++;
      try {
        const rawResult = await providerSend({ deviceId: job.deviceId,
          provider: job.provider, kind: job.kind,
          dedupKey: job.dedupKey });
        // B50-C: snapshot once; both-true requeues, never prunes.
        let result;
        try {
          // B60-C: an array result carrying ok/expired
          // counted as sent/pruned; shapeless is transient.
          result = rawResult && typeof rawResult === "object" &&
              !Array.isArray(rawResult)
            ? { ok: rawResult.ok, expired: rawResult.expired } : {};
        } catch { result = {}; }
        if (result.ok === true && result.expired === true)
          throw new Error("ambiguous provider result");
        // AH4: same result contract as dispatch -- a
        // malformed/{ok:false} result requeues with backoff
        // instead of counting as delivered.
        if (result?.ok !== true && result?.expired !== true)
          throw new Error("invalid provider result");
        if (result?.expired === true && removeFn &&
            typeof job.tokenHash === "string")
          await removeFn(job.deviceId,
            job.provider, job.tokenHash).catch(() => {});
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
export function syntheticPushProvider(options = {}) {
  check(options && typeof options === "object" && !Array.isArray(options));
  // B50-C: snapshot options + expiredDevices elements once;
  // the validated device is the expired device.
  let expiredDevices, maxLog;
  try {
    const expiredOpt = options.expiredDevices,
      maxLogOpt = options.maxLog;
    expiredDevices = expiredOpt === undefined ? [] : expiredOpt;
    maxLog = maxLogOpt === undefined ? 1000 : maxLogOpt;
    if (Array.isArray(expiredDevices))
      expiredDevices = expiredDevices.slice(0, 10001);
  } catch { check(false); }
  // REV-16 adversarial: maxLog:NaN/Infinity made the bounded
  // log unbounded (log.length > NaN is always false, verified).
  // B50-C: cap the log bound itself (1e12 retained unbounded).
  check(Number.isSafeInteger(maxLog) && maxLog >= 0 && maxLog <= 10000);
  // B24-B AT3: a bare-string expiredDevices iterated per
  // character into the Set, so device "d" read as expired and
  // the intended device did not; an unbounded/non-string list
  // retained verbatim. Validate like every other adapter shape.
  check(Array.isArray(expiredDevices) &&
    expiredDevices.length <= 10000 &&
    expiredDevices.every((d) => typeof d === "string" &&
      d.length >= 1 && d.length <= 128));
  const expired = new Set(expiredDevices);
  const log = [];
  return {
    synthetic: true,
    // B35-C BE4: the live log array was handed out by
    // reference, so a caller could push past maxLog (defeating
    // the bound) and mutate retained entries. Copies only
    // (AT4/AU4 rule); reads still see every send.
    get log() { return log.map((entry) => ({ ...entry })); },
    async send(message = {}) {
      // B50-C: snapshot fields once; the logged entry is the
      // validated snapshot, never a flipping-getter re-read.
      let snap;
      try {
        check(message && typeof message === "object" &&
          !Array.isArray(message));
        snap = { deviceId: message.deviceId,
          provider: message.provider, kind: message.kind,
          dedupKey: message.dedupKey,
          keys: Object.keys(message).sort() };
      } catch (e) {
        if (e?.code) throw e;
        check(false);
      }
      // B31-B BA3: a null/non-object message crashed on
      // Object.keys with a TypeError, and deviceId was any
      // non-empty string retained verbatim in the bounded-count
      // log (1000 x 100k chars). Bound it like expiredDevices
      // (AT3) and the dispatcher's target shape (<=128).
      check(JSON.stringify(snap.keys) ===
        JSON.stringify(["dedupKey", "deviceId", "kind", "provider"]) &&
        typeof snap.deviceId === "string" &&
        snap.deviceId.length >= 1 && snap.deviceId.length <= 128 &&
        ["fcm", "apns", "webpush"].includes(snap.provider) &&
        KINDS.includes(snap.kind) &&
        typeof snap.dedupKey === "string" &&
        snap.dedupKey.length >= 1 && snap.dedupKey.length <= 128);
      log.push({ deviceId: snap.deviceId, provider: snap.provider,
        kind: snap.kind, dedupKey: snap.dedupKey });
      if (log.length > maxLog) log.splice(0, log.length - maxLog);
      return expired.has(snap.deviceId) ? { expired: true } : { ok: true };
    },
  };
}
