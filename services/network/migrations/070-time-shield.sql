-- B57-B F40 Time Shield: spoiler held until a
-- timestamp inside a group room, behind flag
-- f40_time_shield (synthetic-only like
-- f56_bluff_meter). Label is the room-visible spoiler
-- warning, body is returned to nobody but the author
-- before unlock_at / author early release (no preview
-- leak). Withdraw deletes the body, retention expiry
-- (unlock + 7 d) nulls it. Label/body text
-- server-readable plaintext until P01+P02+P04, not
-- encryption. Terminal tombstones reaped 30 d
-- (cleanup shield). Counted in privacy previews
-- (shieldPosts).
CREATE TABLE IF NOT EXISTS orbit_shield_posts (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  author uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  label text NOT NULL CHECK (char_length(label) >= 1 AND
    char_length(label) <= 80),
  body text CHECK (body IS NULL OR
    (char_length(body) >= 1 AND
     char_length(body) <= 1000)),
  state text NOT NULL CHECK (state IN
    ('sealed', 'released', 'withdrawn', 'expired')),
  unlock_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > unlock_at),
  CHECK ((state IN ('sealed', 'released')) =
    (terminal_at IS NULL)),
  CHECK ((state IN ('sealed', 'released')) =
    (body IS NOT NULL)),
  UNIQUE (author, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_shield_posts_room
  ON orbit_shield_posts(room_id)
  WHERE state IN ('sealed', 'released');
