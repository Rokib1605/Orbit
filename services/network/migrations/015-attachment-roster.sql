-- Historical manifests have no provable audience. Keep their revision NULL
-- so they cannot be published or listed to a different room membership.
ALTER TABLE orbit_attachments ADD COLUMN roster_revision integer
  CHECK (roster_revision > 0);
