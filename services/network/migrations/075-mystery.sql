-- B58-B F38 Mystery Mode: pseudonymous session in a
-- group room, behind flag f38_mystery_mode
-- (synthetic-only). State carries no account ids /
-- membership list, only count + pseudonym posts.
-- Server knows the mapping (pseudonymous vs peers,
-- not anonymous), metadata/timing non-leakage not
-- claimed. Leave/end/expiry delete posts. Body
-- plaintext until P01+P02+P06. Tombstones reaped
-- 30 d (cleanup mystery). Privacy (mysterySessions).
CREATE TABLE IF NOT EXISTS orbit_mystery_sessions (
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
CREATE INDEX IF NOT EXISTS orbit_mystery_sessions_room
  ON orbit_mystery_sessions(room_id) WHERE state = 'open';
CREATE TABLE IF NOT EXISTS orbit_mystery_participants (
  session_id uuid NOT NULL
    REFERENCES orbit_mystery_sessions(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'left')),
  pseudonym text NOT NULL
    CHECK (char_length(pseudonym) BETWEEN 1 AND 20),
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, account_id),
  UNIQUE (account_id, client_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS
  orbit_mystery_participants_pseudonym
  ON orbit_mystery_participants(session_id, pseudonym)
  WHERE state = 'active';
CREATE TABLE IF NOT EXISTS orbit_mystery_posts (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL
    REFERENCES orbit_mystery_sessions(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(body) >= 1 AND
    char_length(body) <= 500),
  payload_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, client_id)
);
