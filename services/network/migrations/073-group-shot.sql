-- B58-B F48 Perfect Group Shot: opt-in consent ledger
-- in a group room, behind flag f48_group_shot
-- (synthetic-only). Photo REFERENCES only, never
-- bytes, merge is on-device only, originals untouched
-- server-side. Withdraw deletes the ref + revokes
-- consent. Label plaintext until P01+P02+P04.
-- Tombstones reaped 30 d (cleanup shot). Privacy
-- (shotSessions).
CREATE TABLE IF NOT EXISTS orbit_shot_sessions (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  host uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  label text CHECK (label IS NULL OR
    (char_length(label) >= 1 AND
     char_length(label) <= 80)),
  state text NOT NULL CHECK (state IN
    ('open', 'ended', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state = 'open') = (terminal_at IS NULL)),
  CHECK ((state = 'open') = (label IS NOT NULL)),
  UNIQUE (host, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_shot_sessions_room
  ON orbit_shot_sessions(room_id) WHERE state = 'open';
CREATE TABLE IF NOT EXISTS orbit_shot_participants (
  session_id uuid NOT NULL
    REFERENCES orbit_shot_sessions(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'left')),
  consent boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, account_id),
  UNIQUE (account_id, client_id)
);
CREATE TABLE IF NOT EXISTS orbit_shot_photos (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL
    REFERENCES orbit_shot_sessions(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  photo_ref text CHECK (photo_ref IS NULL OR
    (char_length(photo_ref) >= 8 AND
     char_length(photo_ref) <= 128)),
  state text NOT NULL CHECK (state IN
    ('offered', 'withdrawn')),
  payload_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  CHECK ((state = 'offered') = (photo_ref IS NOT NULL)),
  UNIQUE (account_id, client_id),
  UNIQUE (session_id, account_id)
);
