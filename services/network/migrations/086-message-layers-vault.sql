-- B63-B F13 Message Layers (CP07-08) + F24 Friendship
-- Vault (CP16-17) coordination state behind flags
-- f13_message_layers / p3_vault (default OFF every mode
-- incl. lab, staging synthetic-ack opt-in only,
-- production/unknown forced off in flags.mjs and explicit
-- :on startup-refused in config.mjs). Tables existing
-- promote nothing (0/56). COORDINATION ONLY: F13 rows are
-- an intended audience + consent, no layer content and no
-- visibility enforcement (cryptographic per-member
-- visibility blocked on CP02 MLS) , F24 rows are a recovery
-- quorum policy + consent/approvals, no vault item/key and
-- no recovery execution (blocked on CP02 + audit). Own
-- audience/consent rows counted in privacy previews
-- (messageLayerAudiences / vaultConsents, wouldDelete) ,
-- stale pending rows reaped by cleanup (90 d).
CREATE TABLE IF NOT EXISTS orbit_message_layers (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  creator uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CHECK (updated_at >= created_at)
);
CREATE INDEX IF NOT EXISTS orbit_message_layers_room
  ON orbit_message_layers(room_id);
CREATE TABLE IF NOT EXISTS orbit_message_layer_audience (
  layer_id uuid NOT NULL REFERENCES orbit_message_layers(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  consented_at timestamptz,
  PRIMARY KEY (layer_id, account_id)
);
CREATE INDEX IF NOT EXISTS orbit_message_layer_audience_account
  ON orbit_message_layer_audience(account_id);
CREATE TABLE IF NOT EXISTS orbit_vault_policies (
  room_id uuid PRIMARY KEY REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  proposer uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  threshold integer NOT NULL CHECK (threshold >= 2),
  revision integer NOT NULL CHECK (revision > 0),
  recovery_until timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CHECK (updated_at >= created_at)
);
CREATE TABLE IF NOT EXISTS orbit_vault_consents (
  room_id uuid NOT NULL REFERENCES orbit_vault_policies(room_id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  consented_at timestamptz NOT NULL,
  approved_at timestamptz,
  PRIMARY KEY (room_id, account_id)
);
CREATE INDEX IF NOT EXISTS orbit_vault_consents_account
  ON orbit_vault_consents(account_id);
