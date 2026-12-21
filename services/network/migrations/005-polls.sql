-- B05: group polls. One active vote per member, changeable until close.
CREATE TABLE orbit_polls (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id),
  creator uuid NOT NULL REFERENCES orbit_accounts(id),
  question text NOT NULL CHECK (length(question) BETWEEN 1 AND 300),
  options jsonb NOT NULL,
  closes_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE orbit_poll_votes (
  poll_id uuid NOT NULL REFERENCES orbit_polls(id),
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  option_index integer NOT NULL CHECK (option_index >= 0),
  PRIMARY KEY (poll_id, account_id)
);
