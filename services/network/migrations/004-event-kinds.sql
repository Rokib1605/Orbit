-- A06: edits and delete tombstones as ordered events.
ALTER TABLE orbit_events ADD COLUMN kind text NOT NULL DEFAULT 'message' CHECK (kind IN ('message','edit','delete'));
ALTER TABLE orbit_events ADD COLUMN target uuid;
ALTER TABLE orbit_events ADD CONSTRAINT orbit_events_target_fk FOREIGN KEY (room_id, target) REFERENCES orbit_events(room_id, id);
