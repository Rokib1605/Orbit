-- B59-B F39 Favour Loop: room favour requests with
-- circular-approval (cycle) detection, behind flag
-- f39_favour_loop (synthetic-only). No money, no
-- points, no obligation score or ranking exists.
-- Done/cancel/expire null the label. Label plaintext
-- until P01+P02+P06. Tombstones reaped 30 d
-- (cleanup favour). Privacy (favourLoops).
CREATE TABLE IF NOT EXISTS orbit_favour_requests (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  requester uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  helper uuid REFERENCES orbit_accounts(id)
    ON DELETE SET NULL,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  label text CHECK (label IS NULL OR
    (char_length(label) BETWEEN 1 AND 120)),
  state text NOT NULL CHECK (state IN
    ('open', 'claimed', 'done', 'cancelled',
     'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (helper IS NULL OR helper <> requester),
  CHECK (expires_at > created_at),
  CHECK ((state IN ('open', 'claimed')) =
    (terminal_at IS NULL)),
  UNIQUE (requester, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_favour_requests_room
  ON orbit_favour_requests(room_id)
  WHERE state IN ('open', 'claimed');
CREATE TABLE IF NOT EXISTS orbit_favour_claims (
  favour_id uuid NOT NULL
    REFERENCES orbit_favour_requests(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (favour_id, account_id),
  UNIQUE (account_id, client_id)
);
