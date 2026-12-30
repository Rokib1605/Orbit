-- B53-B F16 Digital Touch: mutual-opt-in ephemeral touch
-- signals between friends, behind flag f16_digital_touch
-- (default OFF in every mode incl. lab, staging synthetic-
-- ack opt-in only, production/unknown forced off in
-- flags.mjs and explicit :on startup-refused in
-- config.mjs). Tables existing promote nothing (0/56).
-- Kind + intensity only, no free text/media , both sides
-- opted in, friends, not blocked. 5-minute inbox TTL,
-- expired rows deleted by cleanup.mjs touch section.
-- Metadata is server-readable plaintext until P01 + P02.
-- Counted in privacy previews (digitalTouches, wouldDelete).
CREATE TABLE IF NOT EXISTS orbit_touch_optins (
  account_id uuid PRIMARY KEY
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  on_flag boolean NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS orbit_touches (
  id uuid PRIMARY KEY,
  sender uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  recipient uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN
    ('tap', 'hold', 'pulse', 'wave')),
  intensity integer NOT NULL CHECK (intensity BETWEEN 1 AND 5),
  client_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  acked_at timestamptz,
  CHECK (sender <> recipient),
  CHECK (expires_at > created_at),
  UNIQUE (sender, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_touches_inbox
  ON orbit_touches(recipient, expires_at)
  WHERE acked_at IS NULL;
CREATE INDEX IF NOT EXISTS orbit_touches_expiry
  ON orbit_touches(expires_at);
