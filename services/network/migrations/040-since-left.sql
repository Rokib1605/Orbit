-- B44-B F30 Since You Left: confirmed-changes digest behind
-- flag f30_since_left (default OFF in every mode incl. lab,
-- staging synthetic-ack opt-in only, production/unknown
-- forced off in flags.mjs and explicit :on startup-refused in
-- config.mjs). Tables existing promote nothing (0/56).
-- Metadata only: kind/room/actor/subject ids + instant. No
-- meetup title/location, no poll question/options, no message
-- snippets or per-sender counts ever enter this log, rows are
-- server-readable plaintext metadata until P03 + P06
-- promotion, never present as E2EE. Change rows are written
-- in the same transaction as the confirmed change (meetups/
-- polls/relationships/delivery hooks, exact-true wiring only,
-- so flag-off source ops write nothing here) and retained
-- <=180 days (cleanup.mjs digest section, meetup/poll
-- minimisation parity). Cursors are server-issued opaque ids
-- bound to one account, a forged/other-account cursor is
-- cursor_ahead, never a position oracle.
CREATE TABLE IF NOT EXISTS orbit_digest_changes (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES orbit_rooms(id),
  actor uuid NOT NULL REFERENCES orbit_accounts(id),
  subject_id uuid NOT NULL,
  secondary_id uuid,
  kind text NOT NULL CHECK (kind IN ('meetup_created',
    'meetup_cancelled','poll_closed','plan_confirmed',
    'member_joined','member_left')),
  room_revision integer NOT NULL CHECK (room_revision > 0),
  at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS orbit_digest_changes_room
  ON orbit_digest_changes(room_id, seq);
CREATE INDEX IF NOT EXISTS orbit_digest_changes_actor
  ON orbit_digest_changes(actor);
CREATE INDEX IF NOT EXISTS orbit_digest_changes_at
  ON orbit_digest_changes(at);
-- One confirmed transition per subject for the idempotent
-- kinds (create/close/convert/cancel replays and the lazy
-- deadline-close materialisation can never duplicate a row).
-- Member joined/left legitimately repeat, so no index there.
CREATE UNIQUE INDEX IF NOT EXISTS orbit_digest_meetup_created
  ON orbit_digest_changes(subject_id)
  WHERE kind = 'meetup_created';
CREATE UNIQUE INDEX IF NOT EXISTS orbit_digest_meetup_cancelled
  ON orbit_digest_changes(subject_id)
  WHERE kind = 'meetup_cancelled';
CREATE UNIQUE INDEX IF NOT EXISTS orbit_digest_poll_closed
  ON orbit_digest_changes(subject_id)
  WHERE kind = 'poll_closed';
CREATE UNIQUE INDEX IF NOT EXISTS orbit_digest_plan_confirmed
  ON orbit_digest_changes(subject_id)
  WHERE kind = 'plan_confirmed';
CREATE TABLE IF NOT EXISTS orbit_digest_state (
  account_id uuid PRIMARY KEY REFERENCES orbit_accounts(id),
  ack_seq bigint NOT NULL DEFAULT 0 CHECK (ack_seq >= 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS orbit_digest_cursors (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id),
  seq bigint NOT NULL CHECK (seq >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS orbit_digest_cursors_account
  ON orbit_digest_cursors(account_id, created_at);
-- Deadline-closed polls are materialised into the log lazily
-- by digest_get (bounded batch), this keeps that scan indexed.
CREATE INDEX IF NOT EXISTS orbit_polls_closes_at
  ON orbit_polls(closes_at) WHERE closed_at IS NULL;
