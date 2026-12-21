CREATE TABLE IF NOT EXISTS orbit_sessions (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  device_id uuid NOT NULL,
  access_hash text UNIQUE,
  access_until timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  FOREIGN KEY (device_id, account_id) REFERENCES orbit_devices(id, account_id),
  CHECK (access_until <= expires_at),
  CHECK ((ended_at IS NULL) = (access_hash IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS orbit_refresh (
  hash text PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES orbit_sessions(id) ON DELETE CASCADE,
  used_at timestamptz
);
CREATE INDEX IF NOT EXISTS orbit_refresh_family ON orbit_refresh(session_id);
