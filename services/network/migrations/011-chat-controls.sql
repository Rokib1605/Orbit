-- B07 chat controls sync prototype. Synced: pin/archive/mute/read
-- preference per account+room, saved-message bookmarks. Drafts stay
-- local-only on device (never synced). Isolated until gates pass.
CREATE TABLE orbit_chat_prefs (
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  room_id uuid NOT NULL REFERENCES orbit_rooms(id),
  pinned boolean NOT NULL DEFAULT false,
  archived boolean NOT NULL DEFAULT false,
  mute_until timestamptz,
  read_receipts boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (account_id, room_id)
);
CREATE TABLE orbit_saved_messages (
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  room_id uuid NOT NULL REFERENCES orbit_rooms(id),
  event_id uuid NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (account_id, event_id)
);
