-- B38-B IQ-06/F09: durable Social Battery availability.
-- One row per account: live entry (status/expires_at/quiet
-- window/client_at) and/or replay-guard tombstone, plus a
-- monotonic version bumped on every mutation. Written only
-- behind the f09_durable_availability flag (default OFF,
-- staging synthetic-ack only, production forced off) and the
-- table existing promotes nothing (0/56). Status is
-- server-readable plaintext metadata, friends-only at the
-- service layer, expires within 24 h, tombstone swept after
-- 24 h (availability-durable.mjs sweep).
CREATE TABLE IF NOT EXISTS orbit_availability (
  account_id uuid PRIMARY KEY REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  status text CHECK (status IN ('available','busy','quiet','away')),
  expires_at timestamptz,
  quiet_start smallint CHECK (quiet_start >= 0 AND quiet_start < 1440),
  quiet_end smallint CHECK (quiet_end >= 0 AND quiet_end < 1440),
  client_at bigint CHECK (client_at > 0),
  tombstone_at bigint CHECK (tombstone_at >= 0),
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status IS NULL) = (expires_at IS NULL)),
  CHECK ((quiet_start IS NULL) = (quiet_end IS NULL)),
  CHECK (quiet_start IS NULL OR quiet_start <> quiet_end),
  CHECK (status IS NOT NULL OR quiet_start IS NULL)
);
CREATE INDEX IF NOT EXISTS orbit_availability_expiry
  ON orbit_availability(expires_at) WHERE status IS NOT NULL;
