-- B45-B F32 Claim & Cover: responsibility handover inside a
-- group behind flag f32_claim_cover (default OFF in every mode
-- incl. lab, staging synthetic-ack opt-in only, production/
-- unknown forced off in flags.mjs and explicit :on startup-
-- refused in config.mjs). Tables existing promote nothing
-- (0/56). This is never account/device/session takeover and
-- grants no credential, identity, room-owner, member-management
-- or history rights , an active meetup cover grants only that
-- meetup's cancel right (meetups.mjs, exact-true wiring only).
-- Task labels are server-readable plaintext metadata until
-- P03 + P06 promotion, never present as E2EE. Rows and their
-- append-only audit are retained <=180 days (cleanup.mjs
-- covers section, meetup minimisation parity).
CREATE TABLE IF NOT EXISTS orbit_covers (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id),
  owner uuid NOT NULL REFERENCES orbit_accounts(id),
  to_account uuid REFERENCES orbit_accounts(id),
  claimer uuid REFERENCES orbit_accounts(id),
  coverer uuid REFERENCES orbit_accounts(id),
  meetup_id uuid REFERENCES orbit_meetups(id),
  task_label text CHECK (task_label IS NULL OR
    (char_length(task_label) >= 1 AND
     char_length(task_label) <= 80)),
  state text NOT NULL CHECK (state IN ('offered','claimed',
    'active','declined','ended','expired','voided')),
  revision integer NOT NULL CHECK (revision > 0),
  client_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((meetup_id IS NULL) <> (task_label IS NULL)),
  CHECK (to_account IS NULL OR to_account <> owner),
  CHECK (claimer IS NULL OR claimer <> owner),
  CHECK (coverer IS NULL OR coverer <> owner)
);
CREATE UNIQUE INDEX IF NOT EXISTS orbit_covers_client
  ON orbit_covers(owner, client_id);
CREATE INDEX IF NOT EXISTS orbit_covers_room
  ON orbit_covers(room_id, created_at);
CREATE INDEX IF NOT EXISTS orbit_covers_owner
  ON orbit_covers(owner);
-- One active cover per object: the double-accept race loser
-- hits room_conflict in claim-cover.mjs (checked in-transaction
-- under the room advisory lock) , these partial unique indexes
-- are the backstop that can never store two active covers.
CREATE UNIQUE INDEX IF NOT EXISTS orbit_covers_active_meetup
  ON orbit_covers(meetup_id)
  WHERE state = 'active' AND meetup_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS orbit_covers_active_task
  ON orbit_covers(room_id, task_label)
  WHERE state = 'active' AND task_label IS NOT NULL;
-- Append-only audit: offer/claim/accept/decline/end/expire/
-- void with actor (null for server expiry/block-void) and
-- instant. Decline/void/claim entries are parties-only at
-- read time (public decline = pressure, banned).
CREATE TABLE IF NOT EXISTS orbit_cover_audit (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cover_id uuid NOT NULL REFERENCES orbit_covers(id),
  room_id uuid NOT NULL REFERENCES orbit_rooms(id),
  kind text NOT NULL CHECK (kind IN ('offer','claim','accept',
    'decline','end','expire','void')),
  actor uuid REFERENCES orbit_accounts(id),
  at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS orbit_cover_audit_cover
  ON orbit_cover_audit(cover_id, seq);
CREATE INDEX IF NOT EXISTS orbit_cover_audit_room
  ON orbit_cover_audit(room_id, seq);
