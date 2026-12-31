-- B53-B F17 Parallel Watching: synchronized playback state
-- for a room, behind flag f17_parallel_watching (default
-- OFF in every mode incl. lab, staging synthetic-ack
-- opt-in only, production/unknown forced off in flags.mjs
-- and explicit :on startup-refused in config.mjs). Tables
-- existing promote nothing (0/56). media_ref is an opaque
-- client-supplied label/id: never fetched, no media bytes,
-- no streaming/hosting/DRM claim , members play their own
-- lawful copy. One live session per room, roster-revision
-- bound, 4 h expiry, host-only versioned control. Cleanup
-- watch section ends expired sessions and reaps terminal
-- rows at 30 days. Metadata plaintext until P01 + P02.
-- Counted in privacy previews (watchSessions, wouldDelete).
CREATE TABLE IF NOT EXISTS orbit_watch_sessions (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id)
    ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  host uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  media_ref text NOT NULL
    CHECK (length(media_ref) BETWEEN 1 AND 200),
  playing boolean NOT NULL,
  position_ms bigint NOT NULL
    CHECK (position_ms BETWEEN 0 AND 43200000),
  rate_permille integer NOT NULL
    CHECK (rate_permille BETWEEN 250 AND 2000),
  version integer NOT NULL CHECK (version > 0),
  state text NOT NULL CHECK (state IN ('live', 'ended')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  terminal_at timestamptz,
  updated_at timestamptz NOT NULL,
  CHECK (expires_at > created_at),
  CHECK ((state = 'ended') = (terminal_at IS NOT NULL)),
  UNIQUE (host, client_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS orbit_watch_one_live
  ON orbit_watch_sessions(room_id) WHERE state = 'live';
CREATE INDEX IF NOT EXISTS orbit_watch_expiry
  ON orbit_watch_sessions(expires_at) WHERE state = 'live';
CREATE TABLE IF NOT EXISTS orbit_watch_participants (
  session_id uuid NOT NULL
    REFERENCES orbit_watch_sessions(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, account_id)
);
