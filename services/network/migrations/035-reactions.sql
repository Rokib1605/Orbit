-- B40-B IQ-09/F14: versioned live reactions as ordered events.
-- New stored kind reaction plus a closed-enum reaction column
-- and an active flag (removal is active false, never a row
-- delete, so clients fold by seq and convergence is the event
-- log). Written only behind the f14_reactions flag (default OFF
-- in every mode, staging synthetic-ack only, production forced
-- off) and the columns existing promote nothing (0/56). The
-- reaction choice is server-readable plaintext metadata until
-- P01 plus P02 MLS move it inside the envelope. The legacy
-- heart and unheart kinds stay valid and fold as the heart
-- reaction. No free text can be stored in the reaction column.
ALTER TABLE orbit_events DROP CONSTRAINT orbit_events_kind_check;
ALTER TABLE orbit_events ADD CONSTRAINT orbit_events_kind_check
  CHECK (kind IN ('message','edit','delete','heart','unheart','reaction'));
ALTER TABLE orbit_events ADD COLUMN reaction text
  CHECK (reaction IN ('heart','laugh','wow','sad','thanks'));
ALTER TABLE orbit_events ADD COLUMN reaction_active boolean;
ALTER TABLE orbit_events ADD CONSTRAINT orbit_events_reaction_shape
  CHECK ((kind = 'reaction') =
    (reaction IS NOT NULL AND reaction_active IS NOT NULL));
CREATE INDEX IF NOT EXISTS orbit_event_reaction_state
  ON orbit_events(room_id, target, sender, seq DESC)
  WHERE kind IN ('heart','unheart','reaction');
