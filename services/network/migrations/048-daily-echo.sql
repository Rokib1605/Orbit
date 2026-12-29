-- B49-B F46 Daily Echo: one prompt per Asia/Dhaka day per
-- group room, others' answers unlock only after own submission,
-- behind flag f46_daily_echo (default OFF in every mode incl.
-- lab, staging synthetic-ack opt-in only, production/unknown
-- forced off in flags.mjs and explicit :on startup-refused in
-- config.mjs). Tables existing promote nothing (0/56).
-- Answers are CONTENT: server-readable plaintext in lab only
-- (P02 hard gate, promotion is MLS ciphertext answers with the
-- server seeing prompt-id/metadata only, never a plaintext
-- fallback). Text-only v1 (no media: P04 bytes absent). Rows
-- bind to room revision like polls, so a roster change retires
-- the day's echo for the new roster and later joiners never
-- read pre-join answers. Author delete nulls the answer text
-- and keeps a tombstone (deleted_at) so delete cannot become
-- an edit or a free unlock, rows deleted after 30 days by
-- cleanup.mjs echo section. No count/streak/score column
-- exists: participation counts are an oracle + pressure
-- surface and are never served (echo.mjs).
CREATE TABLE IF NOT EXISTS orbit_echo_answers (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  echo_date date NOT NULL,
  account_id uuid NOT NULL
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  prompt_id text NOT NULL,
  answer text CHECK (answer IS NULL OR char_length(answer) <= 500),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, client_id),
  UNIQUE (room_id, revision, echo_date, account_id),
  CHECK ((answer IS NULL) = (deleted_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS orbit_echo_answers_room_day
  ON orbit_echo_answers(room_id, revision, echo_date, account_id);
