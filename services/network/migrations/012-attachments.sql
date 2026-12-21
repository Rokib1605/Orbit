-- A07 attachment manifest prototype. Metadata only: opaque blob
-- reference, size, expiry. No content, no plaintext names. Upload/
-- download and encryption wait for A05 + storage review.
CREATE TABLE orbit_attachments (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  room_id uuid NOT NULL REFERENCES orbit_rooms(id),
  blob_ref text NOT NULL CHECK (length(blob_ref) BETWEEN 8 AND 128),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 26214400),
  kind text NOT NULL CHECK (kind IN ('image','voice','file')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','ready','expired','deleted')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (account_id, blob_ref)
);
CREATE INDEX orbit_attachments_room ON orbit_attachments(room_id, created_at);
