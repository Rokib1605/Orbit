-- B57-B F56 Bluff Meter: group-vote game inside a
-- group room, behind flag f56_bluff_meter
-- (synthetic-only like f29_sound_tables). GAME only:
-- host statement + hidden truth, private member votes
-- (bluff/true), host reveal shows truth + counts and
-- deletes individual votes. NO lie inference, NO
-- biometrics, NO face scanning, NO honesty score.
-- End/expiry deletes votes and nulls statement/truth.
-- Statement text server-readable plaintext until
-- P01+P02. Terminal tombstones reaped 30 d (cleanup
-- bluff). Counted in privacy previews (bluffRounds).
CREATE TABLE IF NOT EXISTS orbit_bluff_rounds (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  host uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  statement text CHECK (statement IS NULL OR
    (char_length(statement) >= 1 AND
     char_length(statement) <= 280)),
  truth boolean,
  vote_bluff integer NOT NULL DEFAULT 0
    CHECK (vote_bluff >= 0),
  vote_true integer NOT NULL DEFAULT 0
    CHECK (vote_true >= 0),
  vote_correct integer NOT NULL DEFAULT 0
    CHECK (vote_correct >= 0),
  state text NOT NULL CHECK (state IN
    ('open', 'revealed', 'ended', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state IN ('open', 'revealed')) =
    (terminal_at IS NULL)),
  CHECK ((state IN ('open', 'revealed')) =
    (statement IS NOT NULL AND truth IS NOT NULL)),
  UNIQUE (host, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_bluff_rounds_room
  ON orbit_bluff_rounds(room_id)
  WHERE state IN ('open', 'revealed');
CREATE TABLE IF NOT EXISTS orbit_bluff_participants (
  round_id uuid NOT NULL REFERENCES orbit_bluff_rounds(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'left')),
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (round_id, account_id),
  UNIQUE (account_id, client_id)
);
CREATE TABLE IF NOT EXISTS orbit_bluff_votes (
  id uuid PRIMARY KEY,
  round_id uuid NOT NULL REFERENCES orbit_bluff_rounds(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  choice text NOT NULL CHECK (choice IN ('bluff', 'true')),
  payload_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, client_id),
  UNIQUE (round_id, account_id)
);
