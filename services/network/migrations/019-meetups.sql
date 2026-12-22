-- MB07 poll-to-meetup conversion. One meetup per poll.
CREATE TABLE orbit_meetups (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id),
  poll_id uuid NOT NULL UNIQUE REFERENCES orbit_polls(id),
  option_index integer NOT NULL CHECK (option_index >= 0),
  starts_at timestamptz NOT NULL,
  created_by uuid NOT NULL REFERENCES orbit_accounts(id),
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
