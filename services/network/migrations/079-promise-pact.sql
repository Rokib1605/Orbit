-- B59-B F50 Promise Pact: group commitment with a
-- shared minute budget, behind flag
-- f50_promise_pact (synthetic-only). Pledges that
-- exceed the remaining budget are refused (budget
-- conflict check). Check-ins are aggregate counts
-- only, no per-person score or shaming list exists.
-- End/expiry delete participants, label nulled.
-- Label plaintext until P01+P02+P06. Tombstones
-- reaped 30 d (cleanup pact). Privacy (promisePacts).
CREATE TABLE IF NOT EXISTS orbit_pact_sessions (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  host uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  label text CHECK (label IS NULL OR
    (char_length(label) BETWEEN 1 AND 80)),
  budget_minutes integer NOT NULL
    CHECK (budget_minutes BETWEEN 1 AND 100000),
  state text NOT NULL CHECK (state IN
    ('open', 'ended', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state = 'open') = (terminal_at IS NULL)),
  UNIQUE (host, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_pact_sessions_room
  ON orbit_pact_sessions(room_id) WHERE state = 'open';
CREATE TABLE IF NOT EXISTS orbit_pact_participants (
  session_id uuid NOT NULL
    REFERENCES orbit_pact_sessions(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  pledge_minutes integer NOT NULL
    CHECK (pledge_minutes BETWEEN 1 AND 100000),
  checkin text CHECK (checkin IS NULL OR
    checkin IN ('kept', 'missed')),
  state text NOT NULL CHECK (state IN ('active', 'left')),
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, account_id),
  UNIQUE (account_id, client_id)
);
