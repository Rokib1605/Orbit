-- MB01 MLS coordination state. Opaque key packages and commits only.
-- The server never holds private keys or plaintext and performs no
-- cryptography beyond hashing opaque blobs for integrity bookkeeping.
-- Real messaging stays disabled until CP02 gates pass.
CREATE TABLE orbit_mls_key_packages (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  device_id uuid NOT NULL,
  package_hash text NOT NULL UNIQUE,
  package text NOT NULL CHECK (length(package) BETWEEN 1 AND 65536),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (device_id, account_id) REFERENCES orbit_devices(id, account_id)
);
CREATE INDEX orbit_mls_key_packages_device
  ON orbit_mls_key_packages(device_id) WHERE consumed_at IS NULL;
CREATE TABLE orbit_mls_groups (
  room_id uuid PRIMARY KEY REFERENCES orbit_rooms(id),
  epoch integer NOT NULL DEFAULT 0 CHECK (epoch >= 0),
  roster_hash text NOT NULL,
  suspended boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE orbit_mls_members (
  room_id uuid NOT NULL REFERENCES orbit_mls_groups(room_id),
  account_id uuid NOT NULL,
  device_id uuid NOT NULL,
  added_epoch integer NOT NULL CHECK (added_epoch >= 0),
  removed_epoch integer CHECK (removed_epoch > added_epoch),
  PRIMARY KEY (room_id, device_id),
  FOREIGN KEY (device_id, account_id) REFERENCES orbit_devices(id, account_id)
);
CREATE TABLE orbit_mls_commits (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_mls_groups(room_id),
  epoch_from integer NOT NULL CHECK (epoch_from >= 0),
  sender_device uuid NOT NULL,
  commit_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (room_id, epoch_from)
);
CREATE TABLE orbit_mls_rekey_queue (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_mls_groups(room_id),
  device_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('device_removed', 'device_revoked', 'epoch_stale')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_epoch integer,
  UNIQUE (room_id, device_id, reason, status)
);
