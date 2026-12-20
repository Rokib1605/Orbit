CREATE TABLE IF NOT EXISTS orbit_friends (
  a uuid NOT NULL REFERENCES orbit_accounts(id),
  b uuid NOT NULL REFERENCES orbit_accounts(id),
  PRIMARY KEY (a,b),
  CHECK (a<b)
);
CREATE TABLE IF NOT EXISTS orbit_blocks (
  actor uuid NOT NULL REFERENCES orbit_accounts(id),
  target uuid NOT NULL REFERENCES orbit_accounts(id),
  PRIMARY KEY (actor,target),
  CHECK (actor<>target)
);
CREATE TABLE IF NOT EXISTS orbit_invites (
  hash text PRIMARY KEY,
  issuer uuid NOT NULL REFERENCES orbit_accounts(id),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS orbit_invites_by_issuer ON orbit_invites(issuer,expires_at);
CREATE TABLE IF NOT EXISTS orbit_cancelled_invites (
  hash text NOT NULL REFERENCES orbit_invites(hash) ON DELETE CASCADE,
  recipient uuid NOT NULL REFERENCES orbit_accounts(id),
  PRIMARY KEY (hash,recipient)
);
CREATE TABLE IF NOT EXISTS orbit_direct_pairs (
  a uuid NOT NULL REFERENCES orbit_accounts(id),
  b uuid NOT NULL REFERENCES orbit_accounts(id),
  room_id uuid NOT NULL UNIQUE REFERENCES orbit_rooms(id),
  PRIMARY KEY (a,b),
  CHECK (a<b)
);
-- Recover the mapping for any open direct rooms created by the internal
-- foundation before this migration. Ambiguous pairs fail migration atomically.
WITH pairs AS (
  SELECT r.id, array_agg(m.account_id ORDER BY m.account_id) AS people
  FROM orbit_rooms r JOIN orbit_members m ON m.room_id=r.id AND m.active
  WHERE r.kind='direct' AND NOT r.closed
  GROUP BY r.id HAVING count(*)=2
)
INSERT INTO orbit_direct_pairs(a,b,room_id)
  SELECT people[1],people[2],id FROM pairs;
