-- B55-B F28 Adda Switch: private-threshold topic switch
-- in a group room, behind flag f28_adda_switch (default
-- OFF every mode incl. lab, staging synthetic-ack opt-in
-- only, production/unknown forced off in flags.mjs,
-- explicit :on startup-refused in config.mjs). Tables
-- existing promote nothing (0/56). Threshold shown only
-- to proposer, vote count/voters never exposed, votes
-- deleted at any terminal state. Topic server-readable
-- plaintext until P01+P02. Terminal tombstones reaped
-- 30 d (cleanup switch). Counted in privacy previews
-- (switchProposals).
CREATE TABLE IF NOT EXISTS orbit_switch_proposals (
  id uuid PRIMARY KEY,
  created_seq bigint GENERATED ALWAYS AS IDENTITY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  proposer uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  topic text NOT NULL CHECK
    (char_length(topic) BETWEEN 1 AND 80),
  threshold integer NOT NULL CHECK (threshold BETWEEN 2 AND 16),
  payload_hash text NOT NULL,
  state text NOT NULL CHECK (state IN
    ('open', 'switched', 'cancelled', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state = 'open') = (terminal_at IS NULL)),
  UNIQUE (proposer, client_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS orbit_switch_one_open
  ON orbit_switch_proposals(room_id) WHERE state = 'open';
CREATE INDEX IF NOT EXISTS orbit_switch_room_created
  ON orbit_switch_proposals(room_id, created_at DESC);
CREATE TABLE IF NOT EXISTS orbit_switch_votes (
  proposal_id uuid NOT NULL
    REFERENCES orbit_switch_proposals(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (proposal_id, account_id),
  UNIQUE (account_id, client_id)
);
