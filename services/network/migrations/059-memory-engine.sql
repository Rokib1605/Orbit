-- B54-B F05 Friendship Memory Engine: opt-in user-
-- curated entries, behind flag f05_memory_engine
-- (default OFF every mode incl. lab, staging synthetic-
-- ack opt-in only, production/unknown forced off in
-- flags.mjs, explicit :on startup-refused in
-- config.mjs). Tables existing promote nothing (0/56).
-- No AI/ML indexing or inference, title/note/source
-- server-readable plaintext until P01+P02+owner
-- processing decision. Delete nulls text at rest,
-- tombstones reaped 30 d (cleanup memory section).
-- Counted in privacy previews (memoryEntries).
CREATE TABLE IF NOT EXISTS orbit_memory_optins (
  account_id uuid PRIMARY KEY
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  on_flag boolean NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS orbit_memory_entries (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN
    ('moment', 'plan', 'quote', 'note')),
  title text CHECK (title IS NULL OR
    char_length(title) BETWEEN 1 AND 120),
  note text CHECK (note IS NULL OR
    char_length(note) <= 1000),
  source_ref text CHECK (source_ref IS NULL OR
    char_length(source_ref) <= 200),
  payload_hash text NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'deleted')),
  created_at timestamptz NOT NULL,
  deleted_at timestamptz,
  CHECK ((state = 'active' AND title IS NOT NULL
      AND deleted_at IS NULL)
    OR (state = 'deleted' AND title IS NULL
      AND note IS NULL AND source_ref IS NULL
      AND deleted_at IS NOT NULL)),
  UNIQUE (account_id, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_memory_entries_owner
  ON orbit_memory_entries(account_id, state, created_at);
