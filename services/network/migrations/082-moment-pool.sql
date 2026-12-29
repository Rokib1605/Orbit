-- B59-B F49 Moment Pool: consent plus upload-window
-- pool in a group room, behind flag
-- f49_moment_pool (synthetic-only). References only,
-- the server never holds media bytes or originals
-- (P04 owed), submissions only inside the window
-- and only with consent, withdrawal deletes the
-- reference and revokes consent. End/expiry delete
-- submissions, label nulled. Label/ref plaintext
-- until P01+P02+P04. Tombstones reaped 30 d
-- (cleanup pool). Privacy (momentPools).
CREATE TABLE IF NOT EXISTS orbit_pool_sessions (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  host uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  label text CHECK (label IS NULL OR
    (char_length(label) BETWEEN 1 AND 80)),
  window_ends_at timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN
    ('open', 'ended', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK (window_ends_at > created_at AND
    window_ends_at <= expires_at),
  CHECK ((state = 'open') = (terminal_at IS NULL)),
  UNIQUE (host, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_pool_sessions_room
  ON orbit_pool_sessions(room_id) WHERE state = 'open';
CREATE TABLE IF NOT EXISTS orbit_pool_participants (
  session_id uuid NOT NULL
    REFERENCES orbit_pool_sessions(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  consent boolean NOT NULL DEFAULT false,
  state text NOT NULL CHECK (state IN ('active', 'left')),
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, account_id),
  UNIQUE (account_id, client_id)
);
CREATE TABLE IF NOT EXISTS orbit_pool_submissions (
  session_id uuid NOT NULL
    REFERENCES orbit_pool_sessions(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  moment_ref text CHECK (moment_ref IS NULL OR
    (char_length(moment_ref) BETWEEN 1 AND 200)),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, account_id),
  UNIQUE (account_id, client_id)
);
