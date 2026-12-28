-- B39-B IQ-09/F20: durable user-chosen mood appearance prefs.
-- One self row per account plus one chat row per account and
-- room, overwritten in place with a monotonic version (no
-- history). Written only behind the f20_mood flag (default OFF
-- in every mode, staging synthetic-ack only, production forced
-- off) and the table existing promotes nothing (0/56). Mood is
-- a closed enum chosen by the user, never inferred, appearance
-- only, and visible to nobody but the owning account at the
-- service layer (mood.mjs). Clearing stores mood default and
-- keeps the row so version continuity blocks stale replays.
CREATE TABLE IF NOT EXISTS orbit_mood_prefs (
  account_id uuid NOT NULL REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  scope text NOT NULL CHECK (scope IN ('self','chat')),
  room_id uuid REFERENCES orbit_rooms(id) ON DELETE CASCADE,
  mood text NOT NULL CHECK (mood IN ('calm','bright','focus','night','default')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((scope = 'chat') = (room_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS orbit_mood_prefs_self
  ON orbit_mood_prefs(account_id) WHERE scope = 'self';
CREATE UNIQUE INDEX IF NOT EXISTS orbit_mood_prefs_chat
  ON orbit_mood_prefs(account_id, room_id) WHERE scope = 'chat';
