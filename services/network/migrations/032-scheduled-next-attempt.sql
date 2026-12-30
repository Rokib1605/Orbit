-- B3-B: scheduled dispatch deferral. MLS-suspended jobs and
-- transient internal-error retries previously burned one of 5
-- attempts per worker tick (5 s default), terminally failing
-- (envelope nulled) in ~25 s, and suspended jobs head-of-line
-- blocked the LIMIT 50 due scan. next_attempt_at defers a job
-- without touching its user-visible send_at/idempotency shape.
ALTER TABLE orbit_scheduled ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz;
CREATE INDEX IF NOT EXISTS orbit_scheduled_next_attempt
  ON orbit_scheduled(next_attempt_at) WHERE next_attempt_at IS NOT NULL;
