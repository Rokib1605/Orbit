-- B56-B F27 Same Minute: up to four concurrent clips
-- in one shared 60 s sync window in a group room,
-- behind flag f27_same_minute (synthetic-only like
-- f34_pass_the_mic). A clip is a consented plaintext
-- text token submitted by its own author only -- NO
-- media bytes, NO recording, NO call transport.
-- Consent withdrawal nulls the token everywhere --
-- tokens also nulled at finish/end/expiry. Token text
-- server-readable plaintext until P01+P02+P05.
-- Terminal tombstones reaped 30 d (cleanup minute).
-- Counted in privacy previews (minuteSessions).
CREATE TABLE IF NOT EXISTS orbit_minute_sessions (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  host uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  state text NOT NULL CHECK (state IN
    ('lobby', 'live', 'finished', 'ended', 'expired')),
  sync_starts_at timestamptz,
  sync_ends_at timestamptz,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state IN ('lobby', 'live')) =
    (terminal_at IS NULL)),
  CHECK ((sync_starts_at IS NULL) =
    (sync_ends_at IS NULL)),
  CHECK (sync_ends_at IS NULL OR
    sync_ends_at > sync_starts_at),
  UNIQUE (host, client_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS orbit_minute_one_live
  ON orbit_minute_sessions(room_id)
  WHERE state IN ('lobby', 'live');
CREATE TABLE IF NOT EXISTS orbit_minute_participants (
  session_id uuid NOT NULL
    REFERENCES orbit_minute_sessions(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'left')),
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, account_id),
  UNIQUE (account_id, client_id)
);
CREATE TABLE IF NOT EXISTS orbit_minute_clips (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL
    REFERENCES orbit_minute_sessions(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  token text CHECK (token IS NULL OR
    (char_length(token) >= 1 AND char_length(token) <= 200)),
  payload_hash text NOT NULL,
  slot integer NOT NULL CHECK (slot >= 0 AND slot < 4),
  state text NOT NULL CHECK (state IN
    ('active', 'withdrawn')),
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, client_id),
  UNIQUE (session_id, account_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS orbit_minute_clip_slot
  ON orbit_minute_clips(session_id, slot)
  WHERE state = 'active';
