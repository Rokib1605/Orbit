-- B58-B F37 Multiverse: synchronised scene-preset
-- state in a group room, behind flag f37_multiverse
-- (synthetic-only like f40_time_shield). Host sets a
-- scene token, members ack the seq, synced/degraded
-- reported honestly. NO camera/media transport until
-- P03+P05. Scene tokens plaintext. Terminal
-- tombstones reaped 30 d (cleanup verse). Counted in
-- privacy previews (verseSessions).
CREATE TABLE IF NOT EXISTS orbit_verse_sessions (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  host uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  scene text CHECK (scene IS NULL OR
    (char_length(scene) >= 1 AND
     char_length(scene) <= 40)),
  seq integer NOT NULL DEFAULT 0 CHECK (seq >= 0),
  state text NOT NULL CHECK (state IN
    ('open', 'ended', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state = 'open') = (terminal_at IS NULL)),
  CHECK (state = 'open' OR scene IS NULL),
  UNIQUE (host, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_verse_sessions_room
  ON orbit_verse_sessions(room_id) WHERE state = 'open';
CREATE TABLE IF NOT EXISTS orbit_verse_participants (
  session_id uuid NOT NULL
    REFERENCES orbit_verse_sessions(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'left')),
  acked_seq integer NOT NULL DEFAULT 0
    CHECK (acked_seq >= 0),
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, account_id),
  UNIQUE (account_id, client_id)
);
CREATE TABLE IF NOT EXISTS orbit_verse_scenes (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL
    REFERENCES orbit_verse_sessions(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  scene text NOT NULL CHECK (char_length(scene) >= 1 AND
    char_length(scene) <= 40),
  seq integer NOT NULL CHECK (seq >= 1),
  payload_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, client_id),
  UNIQUE (session_id, seq)
);
