-- MB11/MB12 device + session activity metadata. Timestamps only;
-- no location, IP or content metadata is recorded.
ALTER TABLE orbit_devices ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp();
ALTER TABLE orbit_devices ADD COLUMN last_seen_at timestamptz;
ALTER TABLE orbit_sessions ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp();
CREATE INDEX orbit_sessions_account_active ON orbit_sessions(account_id) WHERE ended_at IS NULL;
CREATE INDEX orbit_devices_account ON orbit_devices(account_id);
