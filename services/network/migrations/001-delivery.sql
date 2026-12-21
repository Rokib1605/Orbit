-- Fresh isolated network foundation. No existing fixture databases are migrated.
CREATE TABLE IF NOT EXISTS orbit_accounts (
  id uuid PRIMARY KEY,
  issuer text NOT NULL,
  subject text NOT NULL,
  UNIQUE (issuer, subject)
);
CREATE TABLE IF NOT EXISTS orbit_devices (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  revoked_at timestamptz,
  UNIQUE (id, account_id)
);
CREATE TABLE IF NOT EXISTS orbit_rooms (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('direct', 'group')),
  owner uuid NOT NULL REFERENCES orbit_accounts(id),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  last_seq integer NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  closed boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS orbit_members (
  room_id uuid NOT NULL REFERENCES orbit_rooms(id),
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  -- A future invite flow must set this to the room's last committed sequence.
  joined_after integer NOT NULL DEFAULT 0 CHECK (joined_after >= 0),
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (room_id, account_id)
);
CREATE INDEX IF NOT EXISTS orbit_active_rooms
  ON orbit_members(account_id, room_id) WHERE active;
CREATE TABLE IF NOT EXISTS orbit_events (
  room_id uuid NOT NULL REFERENCES orbit_rooms(id),
  seq integer NOT NULL CHECK (seq > 0),
  id uuid NOT NULL UNIQUE,
  sender uuid NOT NULL,
  device_id uuid NOT NULL,
  client_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  envelope text NOT NULL CHECK (length(envelope) BETWEEN 1 AND 16384),
  reply uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (room_id, seq),
  UNIQUE (sender, client_id),
  UNIQUE (room_id, id),
  FOREIGN KEY (device_id, sender) REFERENCES orbit_devices(id, account_id),
  FOREIGN KEY (room_id, sender) REFERENCES orbit_members(room_id, account_id),
  FOREIGN KEY (room_id, reply) REFERENCES orbit_events(room_id, id)
);
CREATE TABLE IF NOT EXISTS orbit_receipts (
  room_id uuid NOT NULL,
  account_id uuid NOT NULL,
  through integer NOT NULL CHECK (through > 0),
  PRIMARY KEY (room_id, account_id),
  FOREIGN KEY (room_id, account_id) REFERENCES orbit_members(room_id, account_id),
  FOREIGN KEY (room_id, through) REFERENCES orbit_events(room_id, seq)
);
