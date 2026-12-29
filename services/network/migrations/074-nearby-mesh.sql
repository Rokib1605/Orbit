-- B58-B F42 Nearby Mesh: synthetic relay envelope
-- queue, behind flag f42_nearby_mesh
-- (synthetic-only). Opt-in modes ble/wifi_direct +
-- battery budget, unsupported modes refused. Relayer
-- never sees payload, ack/withdraw/expiry null it.
-- Payload server-readable PLAINTEXT synthetic data,
-- not encryption, not a real mesh transport, until
-- P01+P02+P03. Tombstones reaped 30 d (cleanup mesh).
-- Privacy (meshRelay).
CREATE TABLE IF NOT EXISTS orbit_mesh_optins (
  account_id uuid PRIMARY KEY
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  mode text NOT NULL CHECK (mode IN
    ('ble', 'wifi_direct')),
  battery_budget_pct integer NOT NULL
    CHECK (battery_budget_pct BETWEEN 1 AND 50),
  state text NOT NULL CHECK (state IN
    ('active', 'opted_out')),
  updated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS orbit_mesh_envelopes (
  id uuid PRIMARY KEY,
  sender uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  recipient uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  payload text CHECK (payload IS NULL OR
    (char_length(payload) >= 1 AND
     char_length(payload) <= 512)),
  hops integer NOT NULL DEFAULT 0 CHECK (hops >= 0),
  max_hops integer NOT NULL
    CHECK (max_hops BETWEEN 1 AND 5),
  claimed_by uuid REFERENCES orbit_accounts(id)
    ON DELETE SET NULL,
  state text NOT NULL CHECK (state IN
    ('queued', 'claimed', 'delivered', 'acked',
     'withdrawn', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (sender <> recipient),
  CHECK (hops <= max_hops),
  CHECK (expires_at > created_at),
  CHECK ((state IN ('queued', 'claimed', 'delivered')) =
    (terminal_at IS NULL)),
  CHECK ((state IN ('queued', 'claimed', 'delivered')) =
    (payload IS NOT NULL)),
  UNIQUE (sender, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_mesh_envelopes_recipient
  ON orbit_mesh_envelopes(recipient)
  WHERE state IN ('queued', 'claimed', 'delivered');
