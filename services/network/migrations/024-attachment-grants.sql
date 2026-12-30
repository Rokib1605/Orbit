-- MB16 attachment digest binding and one-time download grants.
-- Grants are stored hashed and bound to attachment, account and
-- device. Knowing an attachment id alone never grants access.
ALTER TABLE orbit_attachments ADD COLUMN sha256 text
  CHECK (sha256 IS NULL OR length(sha256) = 43);
ALTER TABLE orbit_attachments DROP CONSTRAINT orbit_attachments_kind_check;
ALTER TABLE orbit_attachments ADD CONSTRAINT orbit_attachments_kind_check
  CHECK (kind IN ('image','voice','file','video','audio','document'));
CREATE TABLE orbit_attachment_grants (
  grant_hash text PRIMARY KEY,
  attachment_id uuid NOT NULL REFERENCES orbit_attachments(id),
  account_id uuid NOT NULL,
  device_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  FOREIGN KEY (device_id, account_id) REFERENCES orbit_devices(id, account_id)
);
CREATE INDEX orbit_attachment_grants_expiry ON orbit_attachment_grants(expires_at);
