-- REV-03 review C-F9, one push token hash belongs to exactly one
-- device row, so a token cannot be planted under another account
-- and wakeups cannot route to a stale account binding. Existing
-- duplicates keep the most recently updated row.
DELETE FROM orbit_push_tokens p
USING orbit_push_tokens q
WHERE p.token_hash = q.token_hash
  AND (p.updated_at < q.updated_at
    OR (p.updated_at = q.updated_at
        AND (p.device_id, p.provider) < (q.device_id, q.provider)));
CREATE UNIQUE INDEX orbit_push_tokens_token_hash
  ON orbit_push_tokens(token_hash);
CREATE INDEX orbit_push_tokens_account
  ON orbit_push_tokens(account_id);
