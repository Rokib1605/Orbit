-- B1-A F26 reminder dispatch prep (flag f26_reminders, default OFF,
-- synthetic dispatcher only, no FCM/APNs, no OS alarm claim).
-- Bounded job-level retries + quiet-hours deferral need durable
-- attempt/backoff state. Previously a throwing notify() left the
-- job claimed and reclaimable every 60s lease until its window
-- passed (implicit, unbounded within the window).
ALTER TABLE orbit_reminder_jobs
  ADD COLUMN attempts integer NOT NULL DEFAULT 0
    CHECK (attempts >= 0 AND attempts <= 100);
ALTER TABLE orbit_reminder_jobs
  ADD COLUMN next_attempt_at timestamptz;
CREATE INDEX orbit_reminder_due_retry
  ON orbit_reminder_jobs(next_attempt_at)
  WHERE status='pending' AND next_attempt_at IS NOT NULL;
