-- REV-04 hardening (independent-review deferred items).
-- A12 append-only security audit trail. Identifiers are SHA-256
-- hashes only. No tokens, no message content, no plaintext fields.
CREATE TABLE orbit_security_audit (
  id uuid PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  event text NOT NULL CHECK (event IN (
    'device_revoked','logout_all','refresh_reuse','session_issued',
    'device_added','device_approval_requested','device_approval_decided')),
  actor_hash text CHECK (actor_hash IS NULL OR length(actor_hash) = 43),
  target_hash text CHECK (target_hash IS NULL OR length(target_hash) = 43)
);
CREATE INDEX orbit_security_audit_at ON orbit_security_audit(at);
-- B-F9 compaction marker. NULL envelope means the payload was
-- compacted away after delete plus retention. Row, seq and kind
-- stay so cursors and history shape never develop holes.
ALTER TABLE orbit_events ALTER COLUMN envelope DROP NOT NULL;
ALTER TABLE orbit_events ADD COLUMN compacted_at timestamptz;
-- B-F6 scheduled retention. Settled jobs keep metadata for the
-- owner list but the envelope is nulled at settle time.
ALTER TABLE orbit_scheduled ALTER COLUMN envelope DROP NOT NULL;
ALTER TABLE orbit_scheduled ADD COLUMN settled_at timestamptz;
-- B-F4 meetup roster scoping. A meetup is visible only under the
-- room revision it was created at, like polls retiring on roster
-- change, so later joiners never see earlier plaintext locations.
ALTER TABLE orbit_meetups ADD COLUMN revision integer NOT NULL DEFAULT 1
  CHECK (revision > 0);
-- B-F4 idempotent meetup create key, unique per creator.
ALTER TABLE orbit_meetups ADD COLUMN client_id uuid;
CREATE UNIQUE INDEX orbit_meetups_client
  ON orbit_meetups(created_by, client_id) WHERE client_id IS NOT NULL;
-- B-F5 poll plaintext minimization after retention. Closed polls
-- past retention have question and options nulled by cleanup.
ALTER TABLE orbit_polls ALTER COLUMN question DROP NOT NULL;
ALTER TABLE orbit_polls ALTER COLUMN options DROP NOT NULL;
-- A8/A10/C-F10 supporting indexes for bounded checks and caps.
-- orbit_blocks_target already exists from migration 016.
CREATE INDEX orbit_friends_b ON orbit_friends(b, a);
CREATE INDEX orbit_sessions_account_live
  ON orbit_sessions(account_id, device_id) WHERE ended_at IS NULL;
CREATE INDEX orbit_attachments_account_ready
  ON orbit_attachments(account_id) WHERE status = 'ready';
CREATE INDEX orbit_attachments_room_created
  ON orbit_attachments(room_id, created_at, id);
CREATE INDEX orbit_scheduled_settled
  ON orbit_scheduled(settled_at) WHERE settled_at IS NOT NULL;
CREATE INDEX orbit_reminder_jobs_at ON orbit_reminder_jobs(at)
  WHERE status IN ('pending','claimed');
-- MLS rekey second-cycle trap. The old unique covered done rows,
-- so a device revoked, rekeyed, re-added and revoked again could
-- never queue a second rekey. Only pending rows must be unique.
ALTER TABLE orbit_mls_rekey_queue
  DROP CONSTRAINT orbit_mls_rekey_queue_room_id_device_id_reason_status_key;
CREATE UNIQUE INDEX orbit_mls_rekey_pending
  ON orbit_mls_rekey_queue(room_id, device_id, reason)
  WHERE status = 'pending';
