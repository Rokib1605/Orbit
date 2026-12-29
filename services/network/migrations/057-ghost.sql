-- B53-B F06 Ghost Messages: disappearing room messages
-- behind the registered flag p3_ghost (default OFF in
-- every mode incl. lab, staging synthetic-ack opt-in
-- only, production/unknown forced off in flags.mjs and
-- explicit :on startup-refused in config.mjs). Tables
-- existing promote nothing (0/56). NOT anonymous: sender
-- is named to recipients and known to the server. Bounded
-- lifetime 10 s..24 h , on expiry/revoke the envelope is
-- nulled at rest and never served again (cleanup ghost
-- section, terminal rows reaped at 30 days). Cannot stop
-- screenshots/copying/client retention. Lab envelopes are
-- server-readable base64 plaintext until P01 + P02.
-- Counted in privacy previews (ghostMessages, wouldDelete).
CREATE TABLE IF NOT EXISTS orbit_ghost_messages (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  sender uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  envelope text CHECK (envelope IS NULL OR
    length(envelope) BETWEEN 1 AND 16384),
  ttl_seconds integer NOT NULL
    CHECK (ttl_seconds BETWEEN 10 AND 86400),
  state text NOT NULL CHECK (state IN
    ('live', 'revoked', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state IN ('revoked', 'expired')) =
    (terminal_at IS NOT NULL)),
  CHECK (state = 'live' OR envelope IS NULL),
  UNIQUE (sender, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_ghost_room_live
  ON orbit_ghost_messages(room_id, expires_at)
  WHERE state = 'live';
CREATE INDEX IF NOT EXISTS orbit_ghost_expiry
  ON orbit_ghost_messages(expires_at) WHERE state = 'live';
