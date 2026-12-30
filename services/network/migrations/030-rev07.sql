-- REV-07: widen audit event CHECK for refresh_grace/session_evicted
-- add rooms.closed_at for MLS retention-from-closure (nullable,
-- backfill unknown for already-closed rooms writers stamp on close
-- in a follow-up, retention stays flag-off until then).
ALTER TABLE orbit_security_audit DROP CONSTRAINT IF EXISTS orbit_security_audit_event_check;
ALTER TABLE orbit_security_audit ADD CONSTRAINT orbit_security_audit_event_check CHECK (event IN (
  'device_revoked','logout_all','refresh_reuse','session_issued',
  'device_added','device_approval_requested','device_approval_decided',
  'refresh_grace','session_evicted'));
ALTER TABLE orbit_rooms ADD COLUMN IF NOT EXISTS closed_at timestamptz;
