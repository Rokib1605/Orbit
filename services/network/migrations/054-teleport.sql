-- B52-B F08 Teleport: durable one-time device handover for
-- a live call, behind flag f08_teleport (default OFF in
-- every mode incl. lab, staging synthetic-ack opt-in only,
-- production/unknown forced off in flags.mjs and explicit
-- :on startup-refused in config.mjs). Tables existing
-- promote nothing (0/56). The source device (the device
-- currently bound to the call) offers a handover to another
-- own active device, only the SHA-256 hash of the one-time
-- token is stored. Claim from the target device within
-- 60 seconds moves the in-memory call device binding
-- (calls.mjs moveDevice) and clears the signal queue for
-- renegotiation, the source device loses the call, so
-- presence/media never duplicate across devices. call_id
-- has no FK: calls are process-memory signalling state.
-- Signalling only -- no WebRTC media/TURN claim.
-- Handover metadata is server-readable plaintext until
-- P01 + P05. Expired pendings are marked expired and
-- terminal rows reaped at 30 days by cleanup.mjs teleport
-- section. Counted in privacy previews
-- (teleportHandovers, wouldDelete).
CREATE TABLE IF NOT EXISTS orbit_teleport_handovers (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  source_device uuid NOT NULL REFERENCES orbit_devices(id)
    ON DELETE CASCADE,
  target_device uuid NOT NULL REFERENCES orbit_devices(id)
    ON DELETE CASCADE,
  call_id uuid NOT NULL,
  client_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE
    CHECK (length(token_hash) BETWEEN 1 AND 128),
  state text NOT NULL CHECK (state IN
    ('pending', 'claimed', 'cancelled', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (source_device <> target_device),
  CHECK (expires_at > created_at),
  CHECK ((state IN ('claimed', 'cancelled', 'expired')) =
    (terminal_at IS NOT NULL)),
  UNIQUE (account_id, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_teleport_pending_target
  ON orbit_teleport_handovers(target_device, expires_at)
  WHERE state = 'pending';
CREATE INDEX IF NOT EXISTS orbit_teleport_expiry
  ON orbit_teleport_handovers(expires_at)
  WHERE state = 'pending';
