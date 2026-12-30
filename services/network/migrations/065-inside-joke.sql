-- B55-B F33 Inside Joke Dictionary: consent-to-add group
-- dictionary, behind flag f33_inside_joke (synthetic-
-- only like f28_adda_switch). An entry about a subject
-- activates only with that subject's consent, a general
-- entry needs a second member's consent (never the
-- proposer alone). Withdrawal by proposer, subject or
-- consenter removes it everywhere: term/meaning nulled,
-- consents deleted, never listed again. Text server-
-- readable plaintext until P01+P02. Withdrawn
-- tombstones reaped 30 d (cleanup joke). Counted in
-- privacy previews (jokeEntries).
CREATE TABLE IF NOT EXISTS orbit_joke_entries (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  proposer uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  subject uuid REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  term text CHECK (term IS NULL OR
    char_length(term) BETWEEN 1 AND 60),
  meaning text CHECK (meaning IS NULL OR
    char_length(meaning) BETWEEN 1 AND 280),
  payload_hash text NOT NULL,
  state text NOT NULL CHECK (state IN
    ('pending', 'active', 'withdrawn')),
  withdrawn_by uuid,
  created_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (subject IS NULL OR subject <> proposer),
  CHECK ((state = 'withdrawn' AND term IS NULL
      AND meaning IS NULL AND terminal_at IS NOT NULL)
    OR (state <> 'withdrawn' AND term IS NOT NULL
      AND meaning IS NOT NULL AND terminal_at IS NULL)),
  UNIQUE (proposer, client_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS orbit_joke_term_live
  ON orbit_joke_entries(room_id, lower(term))
  WHERE state IN ('pending', 'active');
CREATE INDEX IF NOT EXISTS orbit_joke_room_state
  ON orbit_joke_entries(room_id, state, created_at);
CREATE TABLE IF NOT EXISTS orbit_joke_consents (
  entry_id uuid NOT NULL REFERENCES orbit_joke_entries(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (entry_id, account_id),
  UNIQUE (account_id, client_id)
);
