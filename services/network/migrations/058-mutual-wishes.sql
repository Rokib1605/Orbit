-- B53-B F18 Secret Mutual Wishes: private catalogue wish
-- toward a friend, revealed only on mutual same-kind
-- match, behind flag f18_mutual_wishes (default OFF in
-- every mode incl. lab, staging synthetic-ack opt-in
-- only, production/unknown forced off in flags.mjs and
-- explicit :on startup-refused in config.mjs). Tables
-- existing promote nothing (0/56). Mismatch is
-- indistinguishable from absence , 7-day lock/cooldown
-- bounds catalogue probing (clear does not unlock).
-- Server-readable plaintext, not secret from the server,
-- until P01 + P02 + private-matching design. 30-day
-- expiry, cleanup wishes section. Counted in privacy
-- previews (mutualWishes, wouldDelete).
CREATE TABLE IF NOT EXISTS orbit_mutual_wishes (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  peer_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  wish text NOT NULL CHECK (wish IN
    ('meet', 'call', 'play', 'talk', 'help', 'celebrate')),
  client_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'cleared')),
  created_at timestamptz NOT NULL,
  cooldown_until timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK (account_id <> peer_id),
  CHECK (cooldown_until > created_at),
  CHECK (expires_at > cooldown_until),
  UNIQUE (account_id, peer_id)
);
CREATE INDEX IF NOT EXISTS orbit_mutual_wishes_expiry
  ON orbit_mutual_wishes(expires_at);
