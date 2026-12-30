-- B41-C durable sealed push-token vault (b37_push_vault, default
-- OFF in every mode, staging synthetic-ack only, production
-- forced off). orbit_push_tokens stores token HASHES, which no
-- provider can dispatch to, this table holds the provider token
-- sealed with AES-256-GCM (push-vault.mjs seal, AAD binds
-- account+device+provider) under an integrator-injected key
-- (KMS custody is an owner gate, no key is stored here or
-- generated in code). Written only when the flag is on AND a
-- valid key is injected, in the same transaction as the hash
-- row, the table existing promotes nothing (0/56) and flag-off
-- behaviour is hash-only exactly as before. The composite FK to
-- the hash row makes every existing deletion path (unregister,
-- logout, device revoke, provider-expired prune, 90-day
-- cleanup, account deletion) cascade the sealed row away, and
-- a flag-off re-register cascades the new hash onto the stale
-- seal, which resolveForDispatch then refuses by opened-token
-- hash mismatch instead of dispatching a stale token.
CREATE UNIQUE INDEX orbit_push_tokens_device_provider_hash
  ON orbit_push_tokens(device_id, provider, token_hash);
CREATE TABLE orbit_push_vault (
  device_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('fcm','apns','webpush')),
  account_id uuid NOT NULL,
  token_hash text NOT NULL CHECK (token_hash ~ '^[A-Za-z0-9_-]{43}$'),
  sealed_version integer NOT NULL DEFAULT 1 CHECK (sealed_version = 1),
  sealed_iv text NOT NULL CHECK (sealed_iv ~ '^[A-Za-z0-9_-]{16}$'),
  sealed_tag text NOT NULL CHECK (sealed_tag ~ '^[A-Za-z0-9_-]{22}$'),
  sealed_body text NOT NULL
    CHECK (sealed_body ~ '^[A-Za-z0-9_-]+$' AND length(sealed_body) BETWEEN 22 AND 683),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (device_id, provider),
  FOREIGN KEY (device_id, provider, token_hash)
    REFERENCES orbit_push_tokens(device_id, provider, token_hash)
    ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY (device_id, account_id)
    REFERENCES orbit_devices(id, account_id)
);
CREATE UNIQUE INDEX orbit_push_vault_token_hash
  ON orbit_push_vault(token_hash);
