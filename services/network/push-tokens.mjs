// Push token registry prototype (isolated). Tokens stored hashed;
// dispatch/provider integration waits for staging + provider review.
// Notifications must be wake-up only, never message content.
import { createHash } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};

export function pushTokens(database, resolve) {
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

  return { register, unregister, targets, removeTarget };
}
