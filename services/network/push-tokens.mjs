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
    check(data && ["fcm", "apns", "webpush"].includes(data.provider) &&
      typeof data.token === "string" &&
      data.token.length >= 16 && data.token.length <= 512);
    const tokenHash = createHash("sha256").update(data.token).digest("base64url");
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      // C-F9: a token hash belongs to one device row (migration
      // 028 unique index). Re-registering the same token elsewhere
      // moves it, and the account binding always follows the
      // authenticated principal, never a stale row.
      await db.query(
        `DELETE FROM orbit_push_tokens
         WHERE token_hash=$1 AND NOT (device_id=$2 AND provider=$3)`,
        [tokenHash, principal.deviceId, data.provider]);
      await db.query(
        `INSERT INTO orbit_push_tokens(device_id,account_id,provider,token_hash)
         VALUES($1,$2,$3,$4)
         ON CONFLICT(device_id,provider) DO UPDATE
           SET token_hash=$4, account_id=$2, updated_at=clock_timestamp()`,
        [principal.deviceId, principal.accountId, data.provider, tokenHash],
      );
      return { provider: data.provider, registered: true };
    });
  }

  async function unregister(access, data) {
    check(data && ["fcm", "apns", "webpush"].includes(data.provider));
    return database.transaction(async (db) => {
      const principal = await resolve(db, access);
      await db.query(
        "DELETE FROM orbit_push_tokens WHERE device_id=$1 AND provider=$2",
        [principal.deviceId, data.provider],
      );
      return { provider: data.provider, registered: false };
    });
  }

  // Internal: devices to wake for an account (revoked devices excluded).
  async function targets(accountId) {
    return database.transaction(async (db) => {
      const { rows } = await db.query(
        `SELECT p.device_id AS "deviceId", p.provider
         FROM orbit_push_tokens p
         JOIN orbit_devices d ON d.id=p.device_id AND d.revoked_at IS NULL
           AND d.account_id=p.account_id
         WHERE p.account_id=$1`,
        [accountId],
      );
      return rows;
    });
  }

  return { register, unregister, targets };
}
