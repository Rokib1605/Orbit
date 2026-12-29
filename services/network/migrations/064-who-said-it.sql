-- B55-B F35 Who Said It?: consent-submitted own quotes,
-- session-only results, behind flag f35_who_said_it
-- (synthetic-only like f28_adda_switch). The server
-- NEVER reads message history/plaintext to source
-- quotes: a quote exists only because its author
-- submitted it for this session (no author field is
-- accepted). Quotes + guesses are DELETED at finish,
-- end or expiry, scores live only in-session. Quote
-- text server-readable plaintext until P01+P02.
-- Terminal tombstones reaped 30 d (cleanup said).
-- Counted in privacy previews (saidSessions).
CREATE TABLE IF NOT EXISTS orbit_said_sessions (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  host uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  state text NOT NULL CHECK (state IN
    ('collecting', 'playing', 'finished', 'ended',
     'expired')),
  phase text CHECK (phase IS NULL OR phase IN
    ('guessing', 'revealed')),
  current_quote_id uuid,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state IN ('collecting', 'playing')) =
    (terminal_at IS NULL)),
  CHECK ((state = 'playing') = (phase IS NOT NULL)),
  UNIQUE (host, client_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS orbit_said_one_live
  ON orbit_said_sessions(room_id)
  WHERE state IN ('collecting', 'playing');
CREATE TABLE IF NOT EXISTS orbit_said_participants (
  session_id uuid NOT NULL REFERENCES orbit_said_sessions(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'left')),
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, account_id),
  UNIQUE (account_id, client_id)
);
CREATE TABLE IF NOT EXISTS orbit_said_quotes (
  id uuid PRIMARY KEY,
  created_seq bigint GENERATED ALWAYS AS IDENTITY,
  session_id uuid NOT NULL REFERENCES orbit_said_sessions(id)
    ON DELETE CASCADE,
  author uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  quote text NOT NULL CHECK
    (char_length(quote) BETWEEN 1 AND 280),
  payload_hash text NOT NULL,
  played boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  UNIQUE (session_id, author),
  UNIQUE (author, client_id)
);
CREATE TABLE IF NOT EXISTS orbit_said_guesses (
  session_id uuid NOT NULL REFERENCES orbit_said_sessions(id)
    ON DELETE CASCADE,
  quote_id uuid NOT NULL REFERENCES orbit_said_quotes(id)
    ON DELETE CASCADE,
  guesser uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  guess_account uuid NOT NULL
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (quote_id, guesser),
  UNIQUE (guesser, client_id)
);
