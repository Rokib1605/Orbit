-- Existing experimental polls cannot be assigned a trustworthy historical
-- roster. NULL revisions retire them rather than granting later members access.
ALTER TABLE orbit_polls ADD COLUMN revision integer CHECK (revision > 0);
