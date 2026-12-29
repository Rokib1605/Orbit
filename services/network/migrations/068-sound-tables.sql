-- B56-B F29 Sound Tables: isolated tables inside a
-- group room, behind flag f29_sound_tables
-- (synthetic-only like f34_pass_the_mic). A table note
-- is a plaintext text token visible only to that
-- table's active members -- NO audio, NO call media,
-- NO recording of any kind. One table at a time per
-- account per room -- joining another table moves
-- cleanly and removes own notes from the old table --
-- leaving removes own notes -- close/expiry deletes
-- all notes. Name/note text server-readable plaintext
-- until P01+P02+P05. Terminal tombstones reaped 30 d
-- (cleanup table). Counted in privacy previews
-- (soundTables).
CREATE TABLE IF NOT EXISTS orbit_sound_tables (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  host uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  name text NOT NULL CHECK (char_length(name) >= 1 AND
    char_length(name) <= 60),
  state text NOT NULL CHECK (state IN
    ('open', 'closed', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state = 'open') = (terminal_at IS NULL)),
  UNIQUE (host, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_sound_tables_room
  ON orbit_sound_tables(room_id) WHERE state = 'open';
CREATE TABLE IF NOT EXISTS orbit_table_participants (
  table_id uuid NOT NULL REFERENCES orbit_sound_tables(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'left')),
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (table_id, account_id),
  UNIQUE (account_id, client_id)
);
CREATE TABLE IF NOT EXISTS orbit_table_notes (
  id uuid PRIMARY KEY,
  table_id uuid NOT NULL REFERENCES orbit_sound_tables(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  note text NOT NULL CHECK (char_length(note) >= 1 AND
    char_length(note) <= 500),
  payload_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, client_id)
);
