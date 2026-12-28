-- B43-B F44 Date Keeper: owner-owned birthdays/anniversaries/
-- custom dates with per-date opt-in visibility, behind flag
-- f44_date_keeper (default OFF in every mode incl. lab,
-- staging synthetic-ack opt-in only, production/unknown
-- forced off in flags.mjs and explicit :on startup-refused in
-- config.mjs). Tables existing promote nothing (0/56).
-- Dates are server-readable plaintext metadata until P01 + P06
-- promotion, never present as E2EE. Nobody can set a date for
-- another account (no target column/op field exists). Year is
-- optional, returned only to the owner, age never computed.
-- Reminder jobs are content-free (ids + instant only, no name/
-- date payload) and deduped per (date, viewer, occurrence
-- year, lead days), visibility never implies reminder consent
-- (separate opt-in table). Delete hard-deletes the date and
-- leaves an idempotency tombstone (ids only).
CREATE TABLE IF NOT EXISTS orbit_dates (
  id uuid PRIMARY KEY,
  owner uuid NOT NULL REFERENCES orbit_accounts(id),
  client_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('birthday','anniversary','custom')),
  label text CHECK (label IS NULL OR length(label) BETWEEN 1 AND 80),
  month integer NOT NULL CHECK (month BETWEEN 1 AND 12),
  day integer NOT NULL CHECK (day BETWEEN 1 AND 31),
  year integer CHECK (year IS NULL OR year BETWEEN 1900 AND 2100),
  visibility text NOT NULL DEFAULT 'private'
    CHECK (visibility IN ('private','friends','rooms')),
  remind_days_before integer NOT NULL DEFAULT 1
    CHECK (remind_days_before IN (0,1,3,7)),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (owner, client_id),
  CHECK ((kind = 'custom') = (label IS NOT NULL)),
  CHECK (day <= CASE month
    WHEN 2 THEN 29
    WHEN 4 THEN 30 WHEN 6 THEN 30 WHEN 9 THEN 30 WHEN 11 THEN 30
    ELSE 31 END),
  CHECK (NOT (month = 2 AND day = 29 AND year IS NOT NULL
    AND NOT ((year % 4 = 0 AND year % 100 <> 0) OR year % 400 = 0)))
);
CREATE INDEX IF NOT EXISTS orbit_dates_owner
  ON orbit_dates(owner, month, day);
CREATE TABLE IF NOT EXISTS orbit_date_rooms (
  date_id uuid NOT NULL REFERENCES orbit_dates(id) ON DELETE CASCADE,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id),
  PRIMARY KEY (date_id, room_id)
);
CREATE TABLE IF NOT EXISTS orbit_date_remind_optins (
  date_id uuid NOT NULL REFERENCES orbit_dates(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (date_id, account_id)
);
CREATE INDEX IF NOT EXISTS orbit_date_optins_account
  ON orbit_date_remind_optins(account_id);
CREATE TABLE IF NOT EXISTS orbit_date_reminder_jobs (
  id uuid PRIMARY KEY,
  date_id uuid NOT NULL REFERENCES orbit_dates(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  occurrence_year integer NOT NULL CHECK (occurrence_year BETWEEN 1900 AND 2200),
  remind_days_before integer NOT NULL CHECK (remind_days_before IN (0,1,3,7)),
  at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','sent','skipped')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (date_id, account_id, occurrence_year, remind_days_before)
);
CREATE INDEX IF NOT EXISTS orbit_date_jobs_due
  ON orbit_date_reminder_jobs(at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS orbit_date_jobs_account
  ON orbit_date_reminder_jobs(account_id);
CREATE TABLE IF NOT EXISTS orbit_date_timezones (
  account_id uuid PRIMARY KEY REFERENCES orbit_accounts(id),
  timezone text NOT NULL CHECK (length(timezone) BETWEEN 1 AND 64),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS orbit_date_tombstones (
  id uuid PRIMARY KEY,
  owner uuid NOT NULL REFERENCES orbit_accounts(id),
  client_id uuid NOT NULL,
  deleted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (owner, client_id)
);
