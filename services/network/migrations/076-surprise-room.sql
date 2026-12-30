-- B59-B F43 Surprise Room: hidden-membership session
-- in a group room, behind flag f43_surprise_room
-- (synthetic-only). Invitees consent before reveal,
-- pre-reveal state carries counts only (no accepter
-- identities), reveal exposes accepted members to
-- accepted members only. Server knows the mapping,
-- metadata/timing non-leakage not claimed, safety
-- review owed. End/expiry delete invites, label
-- nulled. Label plaintext until P01+P02+P06.
-- Tombstones reaped 30 d (cleanup surprise).
-- Privacy (surpriseSessions).
CREATE TABLE IF NOT EXISTS orbit_surprise_sessions (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  host uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  label text CHECK (label IS NULL OR
    (char_length(label) BETWEEN 1 AND 80)),
  state text NOT NULL CHECK (state IN
    ('open', 'revealed', 'ended', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state IN ('open', 'revealed')) =
    (terminal_at IS NULL)),
  UNIQUE (host, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_surprise_sessions_room
  ON orbit_surprise_sessions(room_id)
  WHERE state IN ('open', 'revealed');
CREATE TABLE IF NOT EXISTS orbit_surprise_invites (
  session_id uuid NOT NULL
    REFERENCES orbit_surprise_sessions(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  state text NOT NULL CHECK (state IN
    ('invited', 'accepted', 'declined', 'left')),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, account_id),
  UNIQUE (account_id, client_id)
);
