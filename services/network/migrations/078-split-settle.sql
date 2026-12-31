-- B59-B F45 Split and Settle: integer minor-unit
-- expense balancing in a group room, behind flag
-- f45_split_settle (synthetic-only). No money moves
-- and no payment field exists, shares must sum
-- exactly to the total before settle. Append-only
-- edit/dispute trail. Label/reason plaintext until
-- P01+P02+P06. Terminal rows null label/reasons,
-- tombstones reaped 30 d (cleanup split).
-- Privacy (splitLedgers).
CREATE TABLE IF NOT EXISTS orbit_split_ledgers (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  payer uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  label text CHECK (label IS NULL OR
    (char_length(label) BETWEEN 1 AND 80)),
  currency text NOT NULL
    CHECK (currency ~ '^[A-Z]{3}$'),
  total_minor bigint NOT NULL
    CHECK (total_minor BETWEEN 1 AND 1000000000),
  state text NOT NULL CHECK (state IN
    ('open', 'disputed', 'settled', 'cancelled',
     'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state IN ('open', 'disputed')) =
    (terminal_at IS NULL)),
  UNIQUE (payer, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_split_ledgers_room
  ON orbit_split_ledgers(room_id)
  WHERE state IN ('open', 'disputed');
CREATE TABLE IF NOT EXISTS orbit_split_shares (
  split_id uuid NOT NULL
    REFERENCES orbit_split_ledgers(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  share_minor bigint NOT NULL
    CHECK (share_minor BETWEEN 0 AND 1000000000),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (split_id, account_id),
  UNIQUE (account_id, client_id)
);
CREATE TABLE IF NOT EXISTS orbit_split_trail (
  seq bigint GENERATED ALWAYS AS IDENTITY,
  id uuid PRIMARY KEY,
  split_id uuid NOT NULL
    REFERENCES orbit_split_ledgers(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  kind text NOT NULL CHECK (kind IN
    ('dispute', 'edit_total')),
  reason text CHECK (reason IS NULL OR
    (char_length(reason) BETWEEN 1 AND 200)),
  old_total_minor bigint,
  new_total_minor bigint,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, client_id)
);
