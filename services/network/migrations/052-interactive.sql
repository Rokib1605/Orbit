-- B51-B F19 Interactive Messages: versioned interactive
-- payloads as ordered events, behind flag f19_interactive
-- (default OFF in every mode incl. lab, staging
-- synthetic-ack opt-in only, production/unknown forced off
-- in flags.mjs and explicit :on startup-refused in
-- config.mjs). Kinds existing promote nothing (0/56). The
-- payload ({v, kind, fallback, ...}) lives INSIDE the
-- opaque envelope and the server never parses, validates
-- or executes it, so no server-interpreted payload path is
-- created for P02 to un-build. Lab envelopes are
-- server-readable base64 plaintext (labelled as such)
-- until the P02 hard gate (payload inside the MLS
-- envelope, no plaintext fallback). interactive is a
-- message-like content event and interactive_result is
-- one result per account per interactive target, folded
-- by seq like reactions. No new table, so no new privacy
-- category (eventsSent already counts both kinds,
-- reaction parity). Deleted interactive and result
-- envelopes compact with the delete tombstone in
-- cleanup.mjs.
ALTER TABLE orbit_events DROP CONSTRAINT orbit_events_kind_check;
ALTER TABLE orbit_events ADD CONSTRAINT orbit_events_kind_check
  CHECK (kind IN ('message','edit','delete','heart','unheart',
    'reaction','interactive','interactive_result'));
CREATE INDEX IF NOT EXISTS orbit_event_interactive_result_state
  ON orbit_events(room_id, target, sender, seq DESC)
  WHERE kind = 'interactive_result';
