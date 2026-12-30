-- B59-B F54 Borrow Board: lend/claim/return/confirm
-- board in a group room, behind flag
-- f54_borrow_board (synthetic-only). No money,
-- deposit or payment field exists. Reminders are
-- opt-in only and nothing is dispatched by this
-- core. Terminal rows null the item text.
-- Item plaintext until P01+P02+P06. Tombstones
-- reaped 30 d (cleanup borrow).
-- Privacy (borrowBoard).
CREATE TABLE IF NOT EXISTS orbit_borrow_listings (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  lender uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  borrower uuid REFERENCES orbit_accounts(id)
    ON DELETE SET NULL,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  item text CHECK (item IS NULL OR
    (char_length(item) BETWEEN 1 AND 120)),
  reminders_opt_in boolean NOT NULL DEFAULT false,
  state text NOT NULL CHECK (state IN
    ('listed', 'claimed', 'returned', 'closed',
     'withdrawn', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (borrower IS NULL OR borrower <> lender),
  CHECK (expires_at > created_at),
  CHECK ((state IN ('listed', 'claimed', 'returned')) =
    (terminal_at IS NULL)),
  UNIQUE (lender, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_borrow_listings_room
  ON orbit_borrow_listings(room_id)
  WHERE state IN ('listed', 'claimed', 'returned');
CREATE TABLE IF NOT EXISTS orbit_borrow_claims (
  listing_id uuid NOT NULL
    REFERENCES orbit_borrow_listings(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (listing_id, account_id),
  UNIQUE (account_id, client_id)
);
