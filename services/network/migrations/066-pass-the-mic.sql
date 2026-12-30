-- B55-B F34 Pass the Mic: turn-order text token in a
-- group room, behind flag f34_pass_the_mic (synthetic-
-- only like f28_adda_switch). Partial participation:
-- only joined participants see the session or hold the
-- mic. NO audio, NO call media, NO recording of any
-- kind -- a turn is an optional plaintext text note,
-- nulled at finish/expiry. Note text server-readable
-- plaintext until P01+P02+P05. Terminal tombstones
-- reaped 30 d (cleanup mic). Counted in privacy
-- previews (micSessions).
CREATE TABLE IF NOT EXISTS orbit_mic_sessions (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  host uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  state text NOT NULL CHECK (state IN
    ('lobby', 'live', 'finished', 'expired')),
  current_account uuid,
  turn_no integer NOT NULL DEFAULT 0 CHECK (turn_no >= 0),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state IN ('lobby', 'live')) =
    (terminal_at IS NULL)),
  UNIQUE (host, client_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS orbit_mic_one_live
  ON orbit_mic_sessions(room_id)
  WHERE state IN ('lobby', 'live');
CREATE TABLE IF NOT EXISTS orbit_mic_participants (
  session_id uuid NOT NULL REFERENCES orbit_mic_sessions(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  state text NOT NULL CHECK (state IN ('active', 'left')),
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, account_id),
  UNIQUE (account_id, client_id),
  UNIQUE (session_id, position)
);
CREATE TABLE IF NOT EXISTS orbit_mic_turns (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES orbit_mic_sessions(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  note text CHECK (note IS NULL OR char_length(note) <= 500),
  payload_hash text NOT NULL,
  turn_no integer NOT NULL CHECK (turn_no > 0),
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, client_id),
  UNIQUE (session_id, turn_no)
);
