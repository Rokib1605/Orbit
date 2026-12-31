-- B54-B F22 Message Teleportation: own-device draft
-- handover, behind flag f22_message_teleport
-- (synthetic-only like f05_memory_engine). Claim once
-- by a different own device, claim/cancel/expiry null
-- the envelope at rest. Envelope plaintext-labelled
-- (base64 is not encryption) until P01+P02+verified
-- pairing. Terminal rows reaped 30 d (cleanup drafts).
-- Counted in privacy previews (draftHandovers).
CREATE TABLE IF NOT EXISTS orbit_draft_handovers (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  from_device uuid NOT NULL,
  client_id uuid NOT NULL,
  label text NOT NULL CHECK
    (char_length(label) BETWEEN 1 AND 80),
  envelope text CHECK (envelope IS NULL OR
    char_length(envelope) BETWEEN 1 AND 16384),
  payload_hash text NOT NULL,
  state text NOT NULL CHECK (state IN
    ('live', 'claimed', 'cancelled', 'expired')),
  claimed_by uuid,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state = 'live' AND envelope IS NOT NULL
      AND terminal_at IS NULL)
    OR (state <> 'live' AND envelope IS NULL
      AND terminal_at IS NOT NULL)),
  UNIQUE (account_id, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_draft_handovers_owner
  ON orbit_draft_handovers(account_id, state, expires_at);
