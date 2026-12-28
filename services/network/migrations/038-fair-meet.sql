-- B42-B F31 Fair Meet: candidate places for a group meetup
-- with self-reported travel minutes per candidate, behind the
-- existing p3_fair_meet flag (default OFF in every mode incl.
-- lab, staging synthetic-ack opt-in only, production/unknown
-- forced off in flags.mjs and explicit :on startup-refused in
-- config.mjs). Tables existing promote nothing (0/56).
-- Labels and minutes are server-readable plaintext metadata
-- (meetup/poll parity) until P01 + P06 promotion, never
-- present as E2EE. No GPS, no coordinates, no address book:
-- a label is free text the group typed and minutes are typed
-- by each member for themselves only. Revision-bound like
-- polls/meetups, so a roster change retires the comparison
-- before later joiners can read it. Cancel deletes candidate
-- and report rows in-transaction (tombstone keeps only ids),
-- comparisons expire 180 days after creation at the service
-- layer (fairmeet.mjs), after which ops fail closed.
CREATE TABLE IF NOT EXISTS orbit_fairmeets (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id),
  created_by uuid NOT NULL,
  client_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  cancelled_at timestamptz,
  UNIQUE (id, room_id),
  UNIQUE (created_by, client_id),
  FOREIGN KEY (room_id, created_by)
    REFERENCES orbit_members(room_id, account_id)
);
CREATE INDEX IF NOT EXISTS orbit_fairmeets_room
  ON orbit_fairmeets(room_id, cancelled_at, created_at DESC, id);
CREATE INDEX IF NOT EXISTS orbit_fairmeets_creator
  ON orbit_fairmeets(created_by);
CREATE TABLE IF NOT EXISTS orbit_fairmeet_candidates (
  id uuid PRIMARY KEY,
  fairmeet_id uuid NOT NULL REFERENCES orbit_fairmeets(id)
    ON DELETE CASCADE,
  position integer NOT NULL CHECK (position BETWEEN 0 AND 7),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  UNIQUE (fairmeet_id, position),
  UNIQUE (fairmeet_id, id)
);
CREATE TABLE IF NOT EXISTS orbit_fairmeet_reports (
  fairmeet_id uuid NOT NULL,
  candidate_id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  minutes integer NOT NULL CHECK (minutes BETWEEN 0 AND 600),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (candidate_id, account_id),
  FOREIGN KEY (fairmeet_id, candidate_id)
    REFERENCES orbit_fairmeet_candidates(fairmeet_id, id)
    ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS orbit_fairmeet_reports_account
  ON orbit_fairmeet_reports(account_id);
