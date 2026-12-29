-- B62-B F03 Double Lock (CP07-08) coordination state
-- behind registered flag p3_double_lock (default OFF
-- every mode incl. lab, staging synthetic-ack opt-in
-- only, production/unknown forced off in flags.mjs and
-- explicit :on startup-refused in config.mjs). Tables
-- existing promote nothing (0/56). COORDINATION ONLY:
-- mutual opt-in + time-boxed unlock approvals, no
-- encryption, no content gating, not a security
-- boundary until P01 + P02 (audited MLS) + owner
-- promotion. Consent counted in privacy previews
-- (doubleLockConsents, wouldDelete), stale pending
-- locks reaped by cleanup doubleLock section (90 d).
CREATE TABLE IF NOT EXISTS orbit_double_locks (
  room_id uuid PRIMARY KEY REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  unlock_until timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CHECK (updated_at >= created_at)
);
CREATE TABLE IF NOT EXISTS orbit_double_lock_consents (
  room_id uuid NOT NULL REFERENCES orbit_double_locks(room_id)
    ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  opted_at timestamptz NOT NULL,
  approved_at timestamptz,
  PRIMARY KEY (room_id, account_id)
);
CREATE INDEX IF NOT EXISTS orbit_double_lock_consents_account
  ON orbit_double_lock_consents(account_id);
