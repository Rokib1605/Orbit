-- B48-B F11 Message Time Travel: date->seq resolver index for
-- history_jump (flag p3_memory reuse, synthetic-only, the op
-- also inherits the core content gate in flags.mjs). No new
-- table, no new rows, no retention change: jump reads existing
-- orbit_events through the same membership/floor/redaction
-- path as history/sync (delivery.mjs), so privacy-preview
-- counts are unchanged by this migration. Index existing
-- promotes nothing (0/56), envelopes remain lab plaintext-
-- labelled until P02, exactly as history serves them.
CREATE INDEX IF NOT EXISTS orbit_events_room_created_seq
  ON orbit_events(room_id, created_at, seq);
