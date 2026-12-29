-- B58-B F41 Fusion: SIMULATED calibration session in
-- a group room, behind flag f41_fusion
-- (synthetic-only). Offset/drift samples in, labelled
-- simulated score out, no biometrics, no real fusion
-- claim. Samples deleted at end/expiry. Tombstones
-- reaped 30 d (cleanup fusion). Privacy
-- (fusionSessions).
CREATE TABLE IF NOT EXISTS orbit_fusion_sessions (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  host uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  state text NOT NULL CHECK (state IN
    ('open', 'ended', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state = 'open') = (terminal_at IS NULL)),
  UNIQUE (host, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_fusion_sessions_room
  ON orbit_fusion_sessions(room_id) WHERE state = 'open';
CREATE TABLE IF NOT EXISTS orbit_fusion_participants (
  session_id uuid NOT NULL
    REFERENCES orbit_fusion_sessions(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'left')),
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, account_id),
  UNIQUE (account_id, client_id)
);
CREATE TABLE IF NOT EXISTS orbit_fusion_samples (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL
    REFERENCES orbit_fusion_sessions(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  offset_ms integer NOT NULL
    CHECK (offset_ms BETWEEN -5000 AND 5000),
  drift_ms integer NOT NULL
    CHECK (drift_ms BETWEEN -1000 AND 1000),
  payload_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, client_id),
  UNIQUE (session_id, account_id)
);
