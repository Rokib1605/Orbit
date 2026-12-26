-- REV-02 MLS claim audit: record who consumed a one-time key
-- package so claim-drain caps per claimer/target can be enforced.
-- Account/device ids only, no key material or plaintext.
ALTER TABLE orbit_mls_key_packages ADD COLUMN claimed_by_account uuid;
ALTER TABLE orbit_mls_key_packages ADD COLUMN claimed_by_device uuid;
CREATE INDEX orbit_mls_key_packages_claimer
  ON orbit_mls_key_packages(claimed_by_account, consumed_at)
  WHERE claimed_by_account IS NOT NULL;
