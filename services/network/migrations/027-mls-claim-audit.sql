-- REV-03 MLS claim audit ledger. REV-02 audited only consumed
-- one-time packages (claimed_by_* columns), last-resort packages
-- are reusable and were therefore claimed unaudited and outside
-- the claim-drain caps. This ledger records every claim (regular
-- and last-resort) so drain caps cover both. Account/device/package
-- ids and a timestamp only, no key material or plaintext.
-- Retention: cleanup prunes rows older than 30 days (drain window
-- is 24h, so pruning never weakens the cap).
CREATE TABLE orbit_mls_claim_audit (
  id uuid PRIMARY KEY,
  claimer_account uuid NOT NULL,
  claimer_device uuid NOT NULL,
  target_device uuid NOT NULL,
  package_id uuid NOT NULL,
  last_resort boolean NOT NULL DEFAULT false,
  claimed_at timestamptz NOT NULL
);
CREATE INDEX orbit_mls_claim_audit_claimer
  ON orbit_mls_claim_audit(claimer_account, claimed_at);
-- Backfill REV-02 audited consumptions so caps survive the upgrade.
INSERT INTO orbit_mls_claim_audit
  (id, claimer_account, claimer_device, target_device, package_id,
   last_resort, claimed_at)
SELECT gen_random_uuid(), claimed_by_account, claimed_by_device,
       device_id, id, false, consumed_at
FROM orbit_mls_key_packages
WHERE claimed_by_account IS NOT NULL AND consumed_at IS NOT NULL;
