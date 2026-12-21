ALTER TABLE orbit_events DROP CONSTRAINT orbit_events_kind_check;
ALTER TABLE orbit_events ADD CONSTRAINT orbit_events_kind_check
  CHECK (kind IN ('message','edit','delete','heart','unheart'));
CREATE INDEX orbit_event_deletion ON orbit_events(room_id,target) WHERE kind='delete';
