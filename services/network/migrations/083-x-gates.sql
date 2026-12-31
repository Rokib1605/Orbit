-- B60-B X01/X02 gate evaluations behind flags
-- x01_gate and x02_gate (synthetic-only). Counts and
-- violation counts only, never content. An evaluation
-- can never record promotion readiness, the verdict
-- vocabulary has no promoted value. Reaped at expiry
-- (cleanup xgate). Privacy (xGateEvaluations).
CREATE TABLE IF NOT EXISTS orbit_x_gate_evaluations (
  id uuid PRIMARY KEY,
  gate text NOT NULL CHECK (gate IN ('X01', 'X02')),
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  verdict text NOT NULL CHECK (verdict IN
    ('synthetic_pass_promotion_blocked',
     'synthetic_failed')),
  violation_count integer NOT NULL
    CHECK (violation_count >= 0),
  checks_json text NOT NULL
    CHECK (char_length(checks_json) BETWEEN 2 AND 8192),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > created_at),
  CHECK ((verdict = 'synthetic_failed')
    = (violation_count > 0)),
  UNIQUE (account_id, gate, client_id)
);
CREATE INDEX IF NOT EXISTS orbit_x_gate_evaluations_room
  ON orbit_x_gate_evaluations(gate, room_id, created_at);
