-- B49-B F15 Friendship Wrapped: consent rows only, behind the
-- registered synthetic-only p3_memory flag (default OFF in
-- every mode incl. lab, staging synthetic-ack opt-in only,
-- production/unknown forced off, startup-refused via the
-- existing p3_memory config lists). Table existing promotes
-- nothing (0/56). Wrapped generation is ON-DEVICE from data
-- the client already holds: the server stores no wrapped
-- artefact, aggregates nothing, and never reads envelope
-- content for F15 (promotion CP14-15/P02+P03, P01 for
-- consented-friend identity, no cloud AI/summarisation in v1).
-- One row per (account, source) from the closed source list,
-- default all off (no row = off), monotonic client_at guard
-- in wrapped.mjs so an offline consent replay cannot resurrect
-- a revoked source. Consent metadata is server-readable
-- plaintext until promotion. Rows are own consent state:
-- privacy-counted, deleted with the account (FK cascade), no
-- expiry section (revoke, not age, ends consent).
CREATE TABLE IF NOT EXISTS orbit_wrapped_consents (
  account_id uuid NOT NULL
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  source text NOT NULL
    CHECK (source IN ('own_counts', 'meetups_attended',
      'polls_joined')),
  enabled boolean NOT NULL DEFAULT false,
  version integer NOT NULL CHECK (version > 0),
  client_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, source)
);
