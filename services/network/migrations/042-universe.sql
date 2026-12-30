-- B46-B F10 Friendship Universe: per-source consent backend +
-- viewer-local appearance overrides, behind flag f10_universe
-- (default OFF in every mode incl. lab, staging synthetic-ack
-- opt-in only, production/unknown forced off in flags.mjs and
-- explicit :on startup-refused in config.mjs). Tables existing
-- promote nothing (0/56). Consent is per source (node /
-- availability / meetup), default none, revoke instant and
-- retroactive at next fetch. Presence/availability-to-friends
-- is never universe consent. No message content, last-seen,
-- activity counts or interaction ranking is stored or served.
-- Consent + appearance rows are server-readable plaintext
-- metadata until P01 + P03 + P06 promotion, never E2EE.
CREATE TABLE IF NOT EXISTS orbit_universe_consents (
  owner uuid NOT NULL REFERENCES orbit_accounts(id),
  source text NOT NULL CHECK (source IN
    ('node','availability','meetup')),
  scope text NOT NULL DEFAULT 'none' CHECK (scope IN
    ('none','friends','rooms')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  client_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner, source)
);
CREATE TABLE IF NOT EXISTS orbit_universe_consent_rooms (
  owner uuid NOT NULL REFERENCES orbit_accounts(id),
  source text NOT NULL CHECK (source IN
    ('node','availability','meetup')),
  room_id uuid NOT NULL REFERENCES orbit_rooms(id),
  PRIMARY KEY (owner, source, room_id),
  FOREIGN KEY (owner, source)
    REFERENCES orbit_universe_consents(owner, source)
    ON DELETE CASCADE
);
-- Viewer-local appearance overrides: own data only, never
-- visible to the person/room overridden (universe.mjs).
CREATE TABLE IF NOT EXISTS orbit_universe_appearance (
  viewer uuid NOT NULL REFERENCES orbit_accounts(id),
  kind text NOT NULL CHECK (kind IN ('friend','room')),
  target uuid NOT NULL,
  appearance text NOT NULL CHECK (appearance IN
    ('default','mint','lilac','gold','sky','rose')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (viewer, kind, target)
);
