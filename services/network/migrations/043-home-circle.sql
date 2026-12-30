-- B46-B F36 Home Circle: voluntary invite+accept circle with
-- explicit-tap check-ins, behind flag f36_home_circle (default
-- OFF in every mode incl. lab, staging synthetic-ack opt-in
-- only, production/unknown forced off in flags.mjs and explicit
-- :on startup-refused in config.mjs). Tables existing promote
-- nothing (0/56). This is never F52 Need Help Now: a missed
-- check-in implies no emergency, dispatch or escalation, and
-- no location column exists. No streaks/scores/leaderboard.
-- Check-ins are timestamp + closed-enum status only, retained
-- <=30 days (cleanup.mjs circles section). Labels/status are
-- server-readable plaintext metadata until P01 + P06 + #12
-- safety-wording promotion, never present as E2EE.
CREATE TABLE IF NOT EXISTS orbit_circles (
  id uuid PRIMARY KEY,
  owner uuid NOT NULL REFERENCES orbit_accounts(id),
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
  client_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (owner, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_circles_owner
  ON orbit_circles(owner);
CREATE TABLE IF NOT EXISTS orbit_circle_members (
  circle_id uuid NOT NULL REFERENCES orbit_circles(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  state text NOT NULL CHECK (state IN
    ('invited','active','paused','declined')),
  remind boolean NOT NULL DEFAULT false,
  joined_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (circle_id, account_id)
);
CREATE INDEX IF NOT EXISTS orbit_circle_members_account
  ON orbit_circle_members(account_id, state);
CREATE TABLE IF NOT EXISTS orbit_circle_checkins (
  id uuid PRIMARY KEY,
  circle_id uuid NOT NULL REFERENCES orbit_circles(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  client_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'ok' CHECK (status IN
    ('ok','busy','quiet')),
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (circle_id, account_id, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_circle_checkins_at
  ON orbit_circle_checkins(circle_id, account_id, at DESC);
-- Delete leaves an idempotency tombstone (ids only) so a
-- create replay cannot resurrect a deleted circle.
CREATE TABLE IF NOT EXISTS orbit_circle_tombstones (
  id uuid PRIMARY KEY,
  owner uuid NOT NULL REFERENCES orbit_accounts(id),
  client_id uuid NOT NULL,
  deleted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (owner, client_id)
);
