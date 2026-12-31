-- B48-B F55 Pulse: opt-in once-per-Asia/Dhaka-day self-declared
-- tap, behind flag f55_pulse (default OFF in every mode incl.
-- lab, staging synthetic-ack opt-in only, production/unknown
-- forced off in flags.mjs and explicit :on startup-refused in
-- config.mjs). Tables existing promote nothing (0/56). Closed
-- kind enum only: no free text, emoji payload, numeric score,
-- streak or sensed/derived state column exists. Audience is
-- current friends with no block either way and a currently
-- opted-in sender (pulse.mjs), rows retained 30 days, then
-- cleanup.mjs pulse section deletes them. Who/when/kind is
-- server-readable plaintext metadata until P01 + P03 + P06
-- promotion, never present as E2EE or hidden from the server.
CREATE TABLE IF NOT EXISTS orbit_pulse_optins (
  account_id uuid PRIMARY KEY
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  opted_in boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS orbit_pulses (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  kind text NOT NULL
    CHECK (kind IN ('here', 'thinking_of_you', 'busy_today')),
  pulse_date date NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, client_id),
  UNIQUE (account_id, pulse_date)
);
CREATE INDEX IF NOT EXISTS orbit_pulses_date
  ON orbit_pulses(pulse_date, account_id);
