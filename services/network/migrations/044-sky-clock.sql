-- B47-B F51 Sky Clock: own coarse-zone + manual-override
-- preference sync, behind flag f51_sky_clock (default OFF in
-- every mode incl. lab, staging synthetic-ack opt-in only,
-- production/unknown forced off in flags.mjs and explicit :on
-- startup-refused in config.mjs). Table existing promotes
-- nothing (0/56). Sunset is computed on the client from the
-- coarse zone label (Muse 2 owns the algorithm/vectors), and the
-- server never computes or corrects it and stores no GPS,
-- coordinates or precise location -- zone is a closed
-- division-level label only. One row per account, overwritten
-- in place (no override history). Zone/offset are
-- server-readable plaintext metadata until P01 + P06
-- promotion, never present as E2EE.
CREATE TABLE IF NOT EXISTS orbit_sky_prefs (
  account_id uuid PRIMARY KEY
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  zone text NOT NULL CHECK (zone IN ('Asia/Dhaka','dhaka',
    'chattogram','khulna','rajshahi','barishal','sylhet',
    'rangpur','mymensingh')),
  override_minutes integer
    CHECK (override_minutes BETWEEN -120 AND 120),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  client_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
