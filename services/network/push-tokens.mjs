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
  let vaultEnabled = false, vaultKey = null, unreadable = false;
  try {
    ({ vaultEnabled = false, vaultKey = null } = options ?? {});
  } catch { unreadable = true; }
  const vaultOn = unreadable || vaultEnabled === true;
  // Copy the key once (caller mutation/zeroing must not change
  // vault behaviour); anything but exactly 32 copied bytes is no
  // key at all. A key passed without exact-true enablement is
  // not retained.
  // B46-C: intrinsic copy (copyPushVaultKey) -- Buffer.from on a
  // lying-length Uint8Array subclass copied padding/garbage as
  // key material and passed the copied-length check.
  const key = vaultOn ? copyPushVaultKey(vaultKey) : null;
  async function register(access, data) {
    // B34-B BD2: snapshot provider/token once. data.provider was
    // re-read after await resolve() and data.token re-read for
    // hashing, so a getter/mutation between reads stored an
    // unvalidated provider and a different token's hash.
    const provider = data?.provider, token = data?.token;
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
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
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
    const provider = data?.provider; // BD2 snapshot, as register
    check(["fcm", "apns", "webpush"].includes(provider));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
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
    return database.transaction(async (db) => {
      const { rows } = await db.query(
        `SELECT p.device_id AS "deviceId", p.provider,
           p.token_hash AS "tokenHash"
         FROM orbit_push_tokens p
         JOIN orbit_devices d ON d.id=p.device_id AND d.revoked_at IS NULL
           AND d.account_id=p.account_id
         WHERE p.account_id=$1
         ORDER BY p.device_id, p.provider LIMIT 30`,
        [accountId],
      );
      if (!Array.isArray(rows)) return [];
      return rows.filter((row) => row &&
        typeof row.deviceId === "string" &&
        row.deviceId.length >= 1 && row.deviceId.length <= 128 &&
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
    return database.transaction(async (db) => {
      const { rowCount } = await db.query(
        `DELETE FROM orbit_push_tokens
         WHERE device_id=$1 AND provider=$2 AND token_hash=$3`,
        [deviceId, provider, tokenHash]);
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
    const deviceId = args?.deviceId, provider = args?.provider;
    check(typeof deviceId === "string" && deviceId.length >= 1 &&
      deviceId.length <= 128 &&
      ["fcm", "apns", "webpush"].includes(provider));
    check(vaultOn && key !== null, "unavailable");
    return database.transaction(async (db) => {
      const { rows } = await db.query(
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
      const row = Array.isArray(rows) ? rows[0] : null;
      check(row && row.v === 1, "unavailable");
      const token = openPushToken(key, row.accountId, deviceId,
        provider, row);
      check(/^[!-~]{16,512}$/.test(token) &&
        createHash("sha256").update(token).digest("base64url") ===
          row.tokenHash, "unavailable");
      return token;
    });
  }

  return { register, unregister, targets, removeTarget,
    resolveForDispatch };
}
