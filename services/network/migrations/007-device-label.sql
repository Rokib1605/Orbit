-- Optional user-facing name, no authentication or encryption claim.
ALTER TABLE orbit_devices ADD COLUMN label text
  CHECK (label IS NULL OR length(label) BETWEEN 1 AND 64);
