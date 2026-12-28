-- B41-B IQ-09/F07 Parallel Chat: branch threads anchored to a
-- parent message, each with its own ordered event log (own seq),
-- behind the existing p3_parallel_chat flag (default OFF in
-- every mode incl. lab, staging synthetic-ack opt-in only,
-- production/unknown forced off in flags.mjs and explicit :on
-- startup-refused in config.mjs). Tables existing promote
-- nothing (0/56). Branch existence, anchor, membership and
-- timing are server-visible plaintext metadata, and branch
-- envelopes are the same server-readable lab envelopes as the
-- main log, until P01 + P02 give each branch its own MLS group
-- (foundation doc), never present as E2EE. Closing a branch is
-- not deletion: rows follow event retention (indefinite today).
CREATE TABLE IF NOT EXISTS orbit_branches (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id),
  anchor_event_id uuid NOT NULL,
  created_by uuid NOT NULL,
  creator_device uuid NOT NULL,
  client_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  last_seq integer NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  closed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz,
  UNIQUE (id, room_id),
  UNIQUE (created_by, client_id),
  FOREIGN KEY (room_id, anchor_event_id)
    REFERENCES orbit_events(room_id, id),
  FOREIGN KEY (room_id, created_by)
    REFERENCES orbit_members(room_id, account_id),
  FOREIGN KEY (creator_device, created_by)
    REFERENCES orbit_devices(id, account_id),
  CHECK (closed = (closed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS orbit_branches_room
  ON orbit_branches(room_id, closed, created_at DESC, id);
CREATE INDEX IF NOT EXISTS orbit_branches_creator
  ON orbit_branches(created_by);
CREATE TABLE IF NOT EXISTS orbit_branch_events (
  branch_id uuid NOT NULL,
  room_id uuid NOT NULL,
  seq integer NOT NULL CHECK (seq > 0),
  id uuid NOT NULL UNIQUE,
  sender uuid NOT NULL,
  device_id uuid NOT NULL,
  client_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  envelope text NOT NULL CHECK (length(envelope) BETWEEN 1 AND 16384),
  reply uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, seq),
  UNIQUE (branch_id, id),
  UNIQUE (sender, client_id),
  FOREIGN KEY (branch_id, room_id)
    REFERENCES orbit_branches(id, room_id),
  FOREIGN KEY (room_id, sender)
    REFERENCES orbit_members(room_id, account_id),
  FOREIGN KEY (device_id, sender)
    REFERENCES orbit_devices(id, account_id),
  FOREIGN KEY (branch_id, reply)
    REFERENCES orbit_branch_events(branch_id, id)
);
CREATE INDEX IF NOT EXISTS orbit_branch_events_sender
  ON orbit_branch_events(sender);
