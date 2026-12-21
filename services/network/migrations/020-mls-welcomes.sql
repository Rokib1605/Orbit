-- MB01 continuation: durable MLS welcome delivery queue.
-- Opaque welcome blobs for newly added devices, claimed once.
CREATE TABLE orbit_mls_welcomes (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_mls_groups(room_id),
  device_id uuid NOT NULL,
  epoch integer NOT NULL CHECK (epoch >= 0),
  welcome text NOT NULL CHECK (length(welcome) BETWEEN 1 AND 65536),
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (room_id, device_id, epoch)
);
CREATE INDEX orbit_mls_welcomes_pending
  ON orbit_mls_welcomes(device_id) WHERE claimed_at IS NULL;
