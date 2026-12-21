-- B06 scheduled-message queue prototype. Stores only the opaque
-- envelope (never plaintext), room revision at schedule time, and
-- dispatch state. Isolated until auth + encryption gates pass.
CREATE TABLE orbit_scheduled (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  device_id uuid NOT NULL,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id),
  revision integer NOT NULL CHECK (revision > 0),
  client_id uuid NOT NULL,
  envelope text NOT NULL CHECK (length(envelope) BETWEEN 1 AND 16384),
  reply uuid,
  send_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','sending','sent','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  failure text,
  claim_id uuid,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (account_id, client_id),
  FOREIGN KEY (device_id, account_id) REFERENCES orbit_devices(id, account_id)
);
CREATE INDEX orbit_scheduled_due ON orbit_scheduled(send_at) WHERE status='pending';
