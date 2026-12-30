// Push token registry prototype (isolated). Tokens stored hashed;
// dispatch/provider integration waits for staging + provider review.
// Notifications must be wake-up only, never message content.
//
// B41-C durable sealed vault wiring (b37_push_vault, default OFF):
// with vaultEnabled exact-true AND an injected 32-byte vaultKey,
// register() also seals the provider token (push-vault.mjs
// AES-256-GCM, AAD account+device+provider) into orbit_push_vault
// (migration 037) in the SAME transaction as the hash row, and
// resolveForDispatch() (internal, dispatch-adapter only; no RPC
// op, no list/export) opens it after re-checking the live hash
// row + non-revoked device and verifying the opened token's hash
// -- a stale seal left by a flag-off re-register refuses instead
// of dispatching the old token. The composite FK cascades every
// hash-row deletion (unregister/logout/revoke/prune/cleanup) to
// the sealed row. Flag off / truthy-non-true is today's hash-only
// registry byte-identical, zero vault rows. Flag on without a
// valid key fails register closed `unavailable` before any write
// (never silently hash-only); unregister is never blocked by a
// missing key. The key is integrator-injected only (KMS custody
// + FCM/APNs credentials are owner gates; server.mjs has no key
// source and threads none, so enabling the flag there alone
// still wires no dispatch and claims no delivery, 0/56).
//
// B87-B key rotation / lifecycle: options.vaultPreviousKey opens
// a rolling-rotation window -- register() always seals under
// the current key, resolveForDispatch() tries current then
// previous, so instances can deploy the new key before every
// seal is rewritten. rewrapVault(newKey) (internal, no RPC op)
// re-seals every durable row to the new key in ONE transaction
// (any row that opens under neither current nor previous aborts
// the whole rotation, leaving seals and this instance's key
// untouched), then swaps this instance to the new key with the
// old current as previous. A malformed previous key is
// unreadable wiring and fails register/resolve closed, exactly
// like a missing current key. targets() also excludes tokens
// past the 90-day cleanup horizon, so a stalled cleanup cannot
// keep waking dead registrations.
import { createHash } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";
import { sealPushToken, openPushToken, copyPushVaultKey }
  from "./push-vault.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};

export function pushTokens(database, resolve, options = {}) {
  // B46-C: unreadable wiring fails closed as enabled-without-key
  // (sessions B45-A parity), never a construction crash and
  // never silently hash-only.
  let vaultEnabled = false, vaultKey = null, vaultPreviousKey = null,
    unreadable = false;
  try {
    // B49-C: non-object options ("vault", null, array)
    // silently meant hash-only -- fail-open if the integrator
    // believed the vault was requested. Unreadable wiring is
    // enabled-without-key, as a throwing getter already was.
    if (!options || typeof options !== "object" ||
        Array.isArray(options)) throw new Error("options");
    ({ vaultEnabled = false, vaultKey = null,
      vaultPreviousKey = null } = options);
  } catch { unreadable = true; }
  // B49-C: shapeless database/resolve crashed the first op
  // raw and the transaction method was re-read per op (swap
  // after wiring retargeted the registry). Pin both once;
  // shapeless wiring fails ops closed unavailable, never a
  // construction crash (sessions parity) and never hash-only.
  let transaction = null;
  try {
    // B60-C: an array database carrying transaction pinned
    // it (notifications parity); shapeless fails ops closed.
    // B61-A BA61-5: a function database pinned it too.
    const t = database && typeof database === "object" &&
        !Array.isArray(database) ? database.transaction : null;
    // B52-C: intrinsic bind -- own bind must not substitute
    // another transaction fn (B51-C provider parity).
    if (typeof t === "function")
      transaction = Function.prototype.bind.call(t, database);  } catch { transaction = null; }
  const resolveFn = typeof resolve === "function" ? resolve : null;
  const idOk = (v) => typeof v === "string" && v.length >= 1 &&
    v.length <= 128;
  const transact = (fn) => {
    check(transaction !== null, "unavailable");
    return transaction(async (db) => {
      let query;
      try { query = db?.query; } catch { query = null; }
      check(typeof query === "function", "unavailable");
      return fn({ query: Function.prototype.bind.call(query, db) });
    });
  };
  // B49-C: principal fields were re-read across awaits, so a
  // flipping getter bound the move-delete, hash row and seal
  // to different devices/accounts; shapeless principals
  // reached the driver as undefined params (mls.mjs parity).
  const principalOf = async (db, access) => {
    check(resolveFn !== null, "unavailable");
    const p = await resolveFn(db, access);
    let accountId, deviceId;
    // B60-C: an array principal carrying the ids bound the
    // row/seal; shapeless principal is unavailable.
    try {
      if (p && typeof p === "object" && !Array.isArray(p)) {
        accountId = p.accountId; deviceId = p.deviceId;
      }
    }
    catch { accountId = deviceId = null; }
    check(idOk(accountId) && idOk(deviceId), "unavailable");
    return { accountId, deviceId };
  };
  const snapData = (data, fields) => {
    // B60-C: array data carrying provider/token/deviceId
    // registered/resolved like a plain object; shapeless
    // args are the pinned invalid_request, before any write.
    check(data && typeof data === "object" &&
      !Array.isArray(data));
    const out = {};
    try { for (const f of fields) out[f] = data?.[f]; }
    catch { check(false); }
    return out;
  };
  const vaultOn = unreadable || vaultEnabled === true;
  // Copy the key once (caller mutation/zeroing must not change
  // vault behaviour); anything but exactly 32 copied bytes is no
  // key at all. A key passed without exact-true enablement is
  // not retained.
  // B46-C: intrinsic copy (copyPushVaultKey) -- Buffer.from on a
  // lying-length Uint8Array subclass copied padding/garbage as
  // key material and passed the copied-length check.
  let key = vaultOn ? copyPushVaultKey(vaultKey) : null;
  // B87-B: previous key retained only under exact-true
  // enablement; provided-but-malformed is unreadable wiring
  // (fail closed below), never silently dropped.
  let previousKey = vaultOn && vaultPreviousKey !== null &&
      vaultPreviousKey !== undefined
    ? copyPushVaultKey(vaultPreviousKey) : null;
  const previousBroken = vaultOn && vaultPreviousKey !== null &&
    vaultPreviousKey !== undefined && previousKey === null;
  if (previousBroken) key = null;
  // Open under current, else previous (rotation window). The
  // caller still hash-checks the opened token, so a seal that
  // opens under either key but is stale still refuses.
  const openAny = (accountId, deviceId, provider, sealed) => {
    try {
      return openPushToken(key, accountId, deviceId, provider, sealed);
    } catch (error) {
      if (!previousKey) throw error;
      return openPushToken(previousKey, accountId, deviceId,
        provider, sealed);
    }
  };
  async function register(access, data) {
    // B34-B BD2: snapshot provider/token once. data.provider was
    // re-read after await resolve() and data.token re-read for
    // hashing, so a getter/mutation between reads stored an
    // unvalidated provider and a different token's hash.
    const { provider, token } = snapData(data, ["provider", "token"]);
    // B4-B Z4: provider tokens are printable ASCII with no
    // whitespace; a space/control-bearing value can never be a
    // real token and only pollutes the registry/targets.
    check(["fcm", "apns", "webpush"].includes(provider) &&
      typeof token === "string" &&
      /^[!-~]{16,512}$/.test(token));
    const tokenHash = createHash("sha256").update(token).digest("base64url");
    // B41-C: vault requested but no valid key injected -- fail
    // closed before any write rather than store hash-only while
    // the operator believes tokens are sealed for dispatch.
    if (vaultOn) check(key !== null, "unavailable");
    return transact(async (db) => {
      const principal = await principalOf(db, access);
      // B4-B Z4: serialize registrations of the SAME token.
      // Without this, two concurrent moves of one token (real
      // pg pool; embedded PGlite serializes and masks it) both
      // ran the DELETE below before either INSERT, and the
      // loser hit the token_hash unique index as an opaque
      // 23505 internal error instead of a clean move. Advisory
      // namespace 246187113 keyed by the token hash; no other
      // path takes it, and it is taken after resolve on every
      // register, so no lock-order cycle.
      await db.query(
        "SELECT pg_advisory_xact_lock(246187113, hashtext($1))",
        [tokenHash]);
      // C-F9: a token hash belongs to one device row (migration
      // 028 unique index). Re-registering the same token elsewhere
      // moves it, and the account binding always follows the
      // authenticated principal, never a stale row.
      await db.query(
        `DELETE FROM orbit_push_tokens
         WHERE token_hash=$1 AND NOT (device_id=$2 AND provider=$3)`,
        [tokenHash, principal.deviceId, provider]);
      await db.query(
        `INSERT INTO orbit_push_tokens(device_id,account_id,provider,token_hash)
         VALUES($1,$2,$3,$4)
         ON CONFLICT(device_id,provider) DO UPDATE
           SET token_hash=$4, account_id=$2, updated_at=clock_timestamp()`,
        [principal.deviceId, principal.accountId, provider, tokenHash],
      );
      if (vaultOn) {
        // B41-C: seal + upsert in the same transaction. The move
        // DELETE above already cascaded any other device's sealed
        // row for this token; the FK ties this row to the hash
        // row just written, so hash and seal can never commit
        // apart. Response shape is unchanged.
        const sealed = sealPushToken(key, principal.accountId,
          principal.deviceId, provider, token);
        await db.query(
          `INSERT INTO orbit_push_vault(device_id,provider,account_id,
             token_hash,sealed_version,sealed_iv,sealed_tag,sealed_body)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT(device_id,provider) DO UPDATE
             SET account_id=$3, token_hash=$4, sealed_version=$5,
               sealed_iv=$6, sealed_tag=$7, sealed_body=$8,
               updated_at=clock_timestamp()`,
          [principal.deviceId, provider, principal.accountId, tokenHash,
           sealed.v, sealed.iv, sealed.tag, sealed.body]);
      }
      return { provider, registered: true };
    });
  }

  async function unregister(access, data) {
    const { provider } = snapData(data, ["provider"]); // BD2 + B49-C
    check(["fcm", "apns", "webpush"].includes(provider));
    return transact(async (db) => {
      const principal = await principalOf(db, access);
      await db.query(
        "DELETE FROM orbit_push_tokens WHERE device_id=$1 AND provider=$2",
        [principal.deviceId, provider],
      );
      return { provider, registered: false };
    });
  }

  // Internal: devices to wake for an account (revoked devices excluded).
  async function targets(accountId) {
    // B32-B BB6: no LIMIT and rows returned verbatim, so the
    // full row set (plus any extra adapter column) materialised
    // before either dispatcher's cap-30 filter ran, and a
    // shapeless accountId went straight to the query. Bound
    // the account id, cap in SQL (devices <=10 x providers 3,
    // the dispatchers' own cap), copy only known fields.
    check(typeof accountId === "string" && accountId.length >= 1 &&
      accountId.length <= 128);
    return transact(async (db) => {
      const result = await db.query(
        `SELECT p.device_id AS "deviceId", p.provider,
           p.token_hash AS "tokenHash"
         FROM orbit_push_tokens p
         JOIN orbit_devices d ON d.id=p.device_id AND d.revoked_at IS NULL
           AND d.account_id=p.account_id
         WHERE p.account_id=$1
           AND p.updated_at > clock_timestamp() - interval '90 days'
         ORDER BY p.device_id, p.provider LIMIT 30`,
        [accountId],
      );
      let rows;
      // B60-C: an array result carrying rows was served.
      // B61-A: a function result carrying rows was served.
      try { rows = result && typeof result === "object" &&
          !Array.isArray(result)
        ? result.rows : null; } catch { rows = null; }
      if (!Array.isArray(rows)) return [];
      // B49-C: rows were filtered then re-read for the map, so
      // a flipping provider/device escaped the validated
      // shape. Snapshot each row's fields exactly once.
      let list;
      try { list = [...rows]; } catch { return []; }
      return list.map((row) => {
          try {
            // B60-C: array target rows dropped (dispatcher
            // parity), never served as a wake-up target.
            return row && typeof row === "object" &&
              !Array.isArray(row) && { deviceId: row.deviceId,
              provider: row.provider, tokenHash: row.tokenHash };
          } catch { return null; }
        })
        .filter((row) => row && idOk(row.deviceId) &&
          ["fcm", "apns", "webpush"].includes(row.provider))
        .slice(0, 30)
        .map((row) => ({
          deviceId: row.deviceId, provider: row.provider,
          tokenHash: typeof row.tokenHash === "string" &&
            /^[A-Za-z0-9_-]{43}$/.test(row.tokenHash)
            ? row.tokenHash : undefined,
        }));
    });
  }

  // Internal: prune one provider-expired token (B20-B AP4).
  // Hash-guarded: the row is deleted only if it still holds
  // the exact token the provider called expired, so a fresh
  // registration on the same device+provider that landed after
  // the targets() snapshot is never pruned by a stale result.
  // tokenHash in targets() is internal-only (dispatchers never
  // put it in a provider payload); it is a hash, not a token.
  async function removeTarget(deviceId, provider, tokenHash) {
    check(typeof deviceId === "string" && deviceId.length >= 1 &&
      deviceId.length <= 128 &&
      ["fcm", "apns", "webpush"].includes(provider) &&
      typeof tokenHash === "string" &&
      /^[A-Za-z0-9_-]{43}$/.test(tokenHash));
    return transact(async (db) => {
      const result = await db.query(
        `DELETE FROM orbit_push_tokens
         WHERE device_id=$1 AND provider=$2 AND token_hash=$3`,
        [deviceId, provider, tokenHash]);
      let rowCount;
      // B60-C: an array result carrying rowCount reported a
      // prune that never happened. B61-A: function too.
      try { rowCount = result && typeof result === "object" &&
          !Array.isArray(result)
        ? result.rowCount : null; } catch { rowCount = null; }
      return { removed: rowCount === 1 };
    });
  }

  // B41-C internal dispatch-only read (push-vault.mjs contract):
  // returns the plaintext token to the provider adapter and
  // nothing else. Refuses unless the vault is on with a valid
  // key, the sealed row still matches the live hash row and a
  // non-revoked device, the seal authenticates under the AAD
  // binding, and the opened token hashes to the stored hash
  // (stale-seal guard). No RPC op exposes this.
  async function resolveForDispatch(args = {}) {
    const { deviceId, provider } =
      snapData(args, ["deviceId", "provider"]);
    check(typeof deviceId === "string" && deviceId.length >= 1 &&
      deviceId.length <= 128 &&
      ["fcm", "apns", "webpush"].includes(provider));
    check(vaultOn && key !== null, "unavailable");
    return transact(async (db) => {
      const result = await db.query(
        `SELECT v.account_id AS "accountId", v.token_hash AS "tokenHash",
           v.sealed_version AS v, v.sealed_iv AS iv,
           v.sealed_tag AS tag, v.sealed_body AS body
         FROM orbit_push_vault v
         JOIN orbit_push_tokens p
           ON p.device_id=v.device_id AND p.provider=v.provider
          AND p.token_hash=v.token_hash AND p.account_id=v.account_id
         JOIN orbit_devices d
           ON d.id=v.device_id AND d.account_id=v.account_id
          AND d.revoked_at IS NULL
         WHERE v.device_id=$1 AND v.provider=$2`,
        [deviceId, provider]);
      // B49-C: snapshot the sealed row once; fields were
      // re-read for the version check, AAD binding and hash
      // comparison, so a flipping row could authenticate one
      // seal and compare against another row's hash.
      let row = null;
      try {
        const rows = result && typeof result === "object" &&
            !Array.isArray(result)
          ? result.rows : null;
        const raw = Array.isArray(rows) ? [...rows][0] : null;
        // B60-C: an array sealed row carrying the fields was
        // opened for dispatch; shapeless is unavailable.
        if (raw && typeof raw === "object" &&
            !Array.isArray(raw))
          row = { accountId: raw.accountId,
            tokenHash: raw.tokenHash, v: raw.v, iv: raw.iv,
            tag: raw.tag, body: raw.body };
      } catch { row = null; }
      check(row && row.v === 1 && idOk(row.accountId) &&
        typeof row.tokenHash === "string" &&
        /^[A-Za-z0-9_-]{43}$/.test(row.tokenHash), "unavailable");
      const token = openAny(row.accountId, deviceId, provider, row);
      check(/^[!-~]{16,512}$/.test(token) &&
        createHash("sha256").update(token).digest("base64url") ===
          row.tokenHash, "unavailable");
      return token;
    });
  }

  // B87-B internal key rotation (no RPC op): re-seal every
  // durable vault row to newKey in one transaction. Rows are
  // locked FOR UPDATE and each update is hash-guarded; a row
  // that opens under neither current nor previous, a shapeless
  // row, or a row count past the bound aborts the transaction
  // (seals unchanged, instance key unchanged). Only after the
  // commit does this instance swap: newKey becomes current,
  // the old current becomes previous, so in-flight resolves
  // under either key keep working through the window.
  async function rewrapVault(newKey) {
    check(vaultOn && key !== null, "unavailable");
    const next = copyPushVaultKey(newKey);
    check(next !== null, "unavailable");
    const rewrapped = await transact(async (db) => {
      const result = await db.query(
        `SELECT device_id AS "deviceId", provider,
           account_id AS "accountId", token_hash AS "tokenHash",
           sealed_version AS v, sealed_iv AS iv,
           sealed_tag AS tag, sealed_body AS body
         FROM orbit_push_vault
         ORDER BY device_id, provider LIMIT 10001 FOR UPDATE`);
      let rows = null;
      try {
        const raw = result && typeof result === "object" &&
            !Array.isArray(result) ? result.rows : null;
        if (Array.isArray(raw)) rows = [...raw];
      } catch { rows = null; }
      check(rows !== null && rows.length <= 10000, "unavailable");
      // Open + re-seal everything before writing anything, so
      // a single bad row aborts with zero updates issued.
      const plan = rows.map((raw) => {
        let row = null;
        try {
          if (raw && typeof raw === "object" && !Array.isArray(raw))
            row = { deviceId: raw.deviceId, provider: raw.provider,
              accountId: raw.accountId, tokenHash: raw.tokenHash,
              v: raw.v, iv: raw.iv, tag: raw.tag, body: raw.body };
        } catch { row = null; }
        check(row && row.v === 1 && idOk(row.accountId) &&
          idOk(row.deviceId) &&
          ["fcm", "apns", "webpush"].includes(row.provider) &&
          typeof row.tokenHash === "string" &&
          /^[A-Za-z0-9_-]{43}$/.test(row.tokenHash), "unavailable");
        const token = openAny(row.accountId, row.deviceId,
          row.provider, row);
        check(/^[!-~]{16,512}$/.test(token) &&
          createHash("sha256").update(token).digest("base64url") ===
            row.tokenHash, "unavailable");
        return { row, sealed: sealPushToken(next, row.accountId,
          row.deviceId, row.provider, token) };
      });
      for (const { row, sealed } of plan) {
        const updated = await db.query(
          `UPDATE orbit_push_vault
           SET sealed_iv=$4, sealed_tag=$5, sealed_body=$6,
               updated_at=clock_timestamp()
           WHERE device_id=$1 AND provider=$2 AND token_hash=$3`,
          [row.deviceId, row.provider, row.tokenHash,
           sealed.iv, sealed.tag, sealed.body]);
        let rowCount;
        try { rowCount = updated && typeof updated === "object" &&
            !Array.isArray(updated)
          ? updated.rowCount : null; } catch { rowCount = null; }
        check(rowCount === 1, "unavailable");
      }
      return plan.length;
    });
    previousKey = key;
    key = next;
    return { rewrapped };
  }

  return { register, unregister, targets, removeTarget,
    resolveForDispatch, rewrapVault };
}
