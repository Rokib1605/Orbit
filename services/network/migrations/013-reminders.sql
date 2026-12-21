-- A08 durable reminder jobs: claim/dedup so a reminder fires once.
CREATE TABLE orbit_reminder_jobs (
  job_id text PRIMARY KEY,
  plan_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  offset_minutes integer NOT NULL CHECK (offset_minutes IN (10,30)),
  at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','claimed','sent','skipped')),
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX orbit_reminder_due ON orbit_reminder_jobs(at) WHERE status='pending';
