-- B50-B F01 Live Thoughts: mutual-opt-in live drafts in direct
-- rooms, behind flag f01_live_thoughts (default OFF in every
-- mode incl. lab, staging synthetic-ack opt-in only, production/
-- unknown forced off in flags.mjs and explicit :on startup-
-- refused in config.mjs). Table existing promotes nothing
-- (0/56). Consent metadata ONLY: there is deliberately no draft
-- text column -- draft text lives in process memory only
-- (live-thoughts.mjs no-persist rule), expires 30 s after the
-- last update, and never reaches the database, logs or backups.
-- Lab drafts are server-readable plaintext in memory until the
-- P02 hard gate (MLS-encrypted ephemeral frames, no plaintext
-- fallback, no-persist audit + timing/size threat model).
-- One row per (room, account), bound to the consenting device
-- and the room revision, expiring 10 minutes after opt-in;
-- expired rows are reaped by cleanup.mjs thoughts section and
-- counted in privacy previews (thoughtConsents, wouldDelete).
CREATE TABLE IF NOT EXISTS orbit_thought_consents (
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES orbit_devices(id)
    ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (room_id, account_id),
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS orbit_thought_consents_expiry
  ON orbit_thought_consents(expires_at);
