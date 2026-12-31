-- B54-B F23 Memory Search: saved keyword searches over
-- own F05 entries, behind flag f23_memory_search
-- (synthetic-only like f05_memory_engine). NOT AI:
-- substring matching only, F05 opt-in required.
-- Queries server-readable plaintext until P01+P02+
-- owner AI choice. Delete nulls query at rest,
-- tombstones reaped 30 d (cleanup memorySearch).
-- Counted in privacy previews (memorySearches).
CREATE TABLE IF NOT EXISTS orbit_memory_searches (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  query text CHECK (query IS NULL OR
    char_length(query) BETWEEN 1 AND 100),
  query_hash text NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'deleted')),
  created_at timestamptz NOT NULL,
  deleted_at timestamptz,
  CHECK ((state = 'active' AND query IS NOT NULL
      AND deleted_at IS NULL)
    OR (state = 'deleted' AND query IS NULL
      AND deleted_at IS NOT NULL)),
  UNIQUE (account_id, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_memory_searches_owner
  ON orbit_memory_searches(account_id, state, created_at);
