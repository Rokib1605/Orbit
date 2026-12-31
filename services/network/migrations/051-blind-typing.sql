-- B51-B F12 Blind Typing: mutual-opt-in blind rounds in
-- direct rooms, behind flag f12_blind_typing (default OFF in
-- every mode incl. lab, staging synthetic-ack opt-in only,
-- production/unknown forced off in flags.mjs and explicit
-- :on startup-refused in config.mjs). Tables existing
-- promote nothing (0/56). A round is pending until both
-- parties consent, then composing for at most 5 minutes.
-- Each side commits one envelope into escrow and when both
-- have committed the reveal inserts both as normal message
-- events in one transaction or neither lands. Revoke,
-- timeout, block, roster change or device revocation
-- discards the round and deletes both escrow rows, so an
-- unrevealed draft is never revealed or sent. Lab escrow
-- envelopes are server-readable base64 plaintext (labelled
-- as such, base64 is not encryption and the round is NOT
-- blind to the server) until the P02 hard gate (MLS
-- commit/reveal with padding, no plaintext fallback).
-- Terminal round tombstones carry only consent metadata
-- plus revealed event ids and are reaped by cleanup.mjs
-- blind section 30 days after termination. Rounds are
-- counted in privacy previews (blindRounds, wouldDelete).
CREATE TABLE IF NOT EXISTS orbit_blind_rounds (
  id uuid PRIMARY KEY,
  created_seq bigint GENERATED ALWAYS AS IDENTITY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  initiator uuid NOT NULL
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  initiator_device uuid NOT NULL REFERENCES orbit_devices(id)
    ON DELETE CASCADE,
  initiator_client_id uuid NOT NULL,
  peer uuid NOT NULL
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  peer_device uuid REFERENCES orbit_devices(id)
    ON DELETE CASCADE,
  peer_client_id uuid,
  state text NOT NULL CHECK (state IN
    ('pending', 'composing', 'revealed', 'discarded')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  initiator_event_id uuid,
  initiator_seq integer CHECK (initiator_seq > 0),
  peer_event_id uuid,
  peer_seq integer CHECK (peer_seq > 0),
  initiator_commit_client_id uuid,
  peer_commit_client_id uuid,
  CHECK (initiator <> peer),
  CHECK (expires_at > created_at),
  CHECK ((state IN ('revealed', 'discarded')) =
    (terminal_at IS NOT NULL)),
  CHECK ((state = 'revealed') =
    (initiator_event_id IS NOT NULL AND peer_event_id IS NOT NULL
     AND initiator_seq IS NOT NULL AND peer_seq IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS orbit_blind_rounds_one_live
  ON orbit_blind_rounds(room_id)
  WHERE state IN ('pending', 'composing');
CREATE INDEX IF NOT EXISTS orbit_blind_rounds_room_created
  ON orbit_blind_rounds(room_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orbit_blind_rounds_expiry
  ON orbit_blind_rounds(expires_at)
  WHERE state IN ('pending', 'composing');
CREATE TABLE IF NOT EXISTS orbit_blind_commits (
  round_id uuid NOT NULL REFERENCES orbit_blind_rounds(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES orbit_devices(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  envelope text NOT NULL
    CHECK (length(envelope) BETWEEN 1 AND 16384),
  committed_at timestamptz NOT NULL,
  PRIMARY KEY (round_id, account_id),
  UNIQUE (account_id, client_id)
);
