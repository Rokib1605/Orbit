-- MB13 MLS delivery-service hardening. Commit blobs are opaque
-- client-produced ciphertext, storing them lets offline members
-- fetch the exact commit that advanced each epoch. Key packages
-- record the pinned ciphersuite, last-resort flag and the device
-- credential thumbprint they claim to bind to.
ALTER TABLE orbit_mls_commits ADD COLUMN commit text
  CHECK (commit IS NULL OR length(commit) BETWEEN 1 AND 65536);
ALTER TABLE orbit_mls_key_packages ADD COLUMN ciphersuite integer NOT NULL DEFAULT 1
  CHECK (ciphersuite = 1);
ALTER TABLE orbit_mls_key_packages ADD COLUMN last_resort boolean NOT NULL DEFAULT false;
ALTER TABLE orbit_mls_key_packages ADD COLUMN credential_thumbprint text
  CHECK (credential_thumbprint IS NULL OR length(credential_thumbprint) = 43);
CREATE INDEX orbit_mls_commits_room_epoch ON orbit_mls_commits(room_id, epoch_from);
