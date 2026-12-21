-- Push token registry prototype. Stores opaque provider tokens per
-- device for future notification dispatch, no provider integration
-- no message content in notifications (wake-up only by design).
CREATE TABLE orbit_push_tokens (
  device_id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  provider text NOT NULL CHECK (provider IN ('fcm','apns','webpush')),
  token_hash text NOT NULL CHECK (length(token_hash) BETWEEN 16 AND 128),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (device_id, provider),
  FOREIGN KEY (device_id, account_id) REFERENCES orbit_devices(id, account_id)
);
