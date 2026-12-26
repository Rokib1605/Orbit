-- MB18 standalone meetups with RSVPs. Location is member-only data
-- and is never returned to non-members by the service layer.
ALTER TABLE orbit_meetups ALTER COLUMN poll_id DROP NOT NULL;
ALTER TABLE orbit_meetups ALTER COLUMN option_index DROP NOT NULL;
ALTER TABLE orbit_meetups ADD COLUMN title text
  CHECK (title IS NULL OR length(title) BETWEEN 1 AND 120);
ALTER TABLE orbit_meetups ADD COLUMN location text
  CHECK (location IS NULL OR length(location) BETWEEN 1 AND 200);
CREATE TABLE orbit_meetup_rsvps (
  meetup_id uuid NOT NULL REFERENCES orbit_meetups(id),
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  going boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (meetup_id, account_id)
);
CREATE INDEX orbit_meetups_room ON orbit_meetups(room_id, starts_at);
