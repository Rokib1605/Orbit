-- CP03 multi-room indexes: inbox last-message/unread scans,
-- scheduled due sweep, reminder claim, saved/attachment lists.
CREATE INDEX IF NOT EXISTS orbit_events_room_kind_seq
  ON orbit_events(room_id, kind, seq DESC);
CREATE INDEX IF NOT EXISTS orbit_events_sender_client
  ON orbit_events(sender, client_id);
CREATE INDEX IF NOT EXISTS orbit_scheduled_due_status
  ON orbit_scheduled(status, send_at);
CREATE INDEX IF NOT EXISTS orbit_reminder_claim
  ON orbit_reminder_jobs(status, at);
CREATE INDEX IF NOT EXISTS orbit_saved_account_saved
  ON orbit_saved_messages(account_id, saved_at DESC);
CREATE INDEX IF NOT EXISTS orbit_attachments_account_status
  ON orbit_attachments(account_id, status, expires_at);
CREATE INDEX IF NOT EXISTS orbit_blocks_target
  ON orbit_blocks(target, actor);
