-- B47-B F47 Focus Orbit: own-account server-timed focus
-- sessions, behind flag f47_focus_orbit (default OFF in every
-- mode incl. lab, staging synthetic-ack opt-in only,
-- production/unknown forced off in flags.mjs and explicit :on
-- startup-refused in config.mjs). Table existing promotes
-- nothing (0/56). No label/title/note column, no
-- friend-visible state, no app-usage sensing: the server
-- knows only the sessions the user explicitly started.
-- Retained <=90 days for daily-limit audit, then cleanup.mjs
-- focus section deletes them. Session metadata is
-- server-readable plaintext until P01 + P06 promotion, never
-- present as E2EE.
CREATE TABLE IF NOT EXISTS orbit_focus_sessions (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  minutes integer NOT NULL CHECK (minutes BETWEEN 5 AND 240),
  started_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  ended_at timestamptz,
  UNIQUE (account_id, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_focus_sessions_account_started
  ON orbit_focus_sessions(account_id, started_at DESC);
