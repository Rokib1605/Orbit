-- B59-B F53 Fair Draw: commit-reveal draw in a group
-- room, behind flag f53_fair_draw (synthetic-only).
-- Host commits a SHA-256 hash before entries close,
-- reveal verifies the secret and derives the winner
-- deterministically from secret plus sorted entrant
-- ids, transcript hash is recomputable by anyone
-- holding the revealed secret. Reroll is pre-reveal
-- only and counted in the transcript, post-reveal
-- reroll is refused. Label plaintext until
-- P01+P02+P06. Tombstones reaped 30 d (cleanup draw).
-- Privacy (fairDraws).
CREATE TABLE IF NOT EXISTS orbit_draw_sessions (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  host uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  label text CHECK (label IS NULL OR
    (char_length(label) BETWEEN 1 AND 80)),
  commitment text NOT NULL
    CHECK (commitment ~ '^[a-f0-9]{64}$'),
  reroll_count integer NOT NULL DEFAULT 0
    CHECK (reroll_count BETWEEN 0 AND 10),
  winner uuid REFERENCES orbit_accounts(id)
    ON DELETE SET NULL,
  transcript_hash text
    CHECK (transcript_hash IS NULL OR
      transcript_hash ~ '^[a-f0-9]{64}$'),
  state text NOT NULL CHECK (state IN
    ('open', 'revealed', 'ended', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state IN ('open', 'revealed')) =
    (terminal_at IS NULL)),
  CHECK ((state = 'revealed') =
    (winner IS NOT NULL AND transcript_hash IS NOT NULL)),
  UNIQUE (host, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_draw_sessions_room
  ON orbit_draw_sessions(room_id)
  WHERE state IN ('open', 'revealed');
CREATE TABLE IF NOT EXISTS orbit_draw_entries (
  session_id uuid NOT NULL
    REFERENCES orbit_draw_sessions(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'left')),
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, account_id),
  UNIQUE (account_id, client_id)
);
