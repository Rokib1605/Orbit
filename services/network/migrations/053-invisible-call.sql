-- B52-B F02 Invisible Call: durable own-account preference
-- behind flag f02_invisible_call (default OFF in every mode
-- incl. lab, staging synthetic-ack opt-in only,
-- production/unknown forced off in flags.mjs and explicit
-- :on startup-refused in config.mjs). Tables existing
-- promote nothing (0/56). invisible=true hides the account's
-- online/typing presence from other room members while it
-- is in a live call (presence.mjs roomState, checked
-- regardless of flag so turning the flag off mid-call does
-- not expose someone who opted to hide), the call peer
-- still knows via the call itself -- this never hides
-- caller identity from the callee and never records.
-- join_muted is the client's join-muted default (no
-- surprise mic). One row per account overwritten in place,
-- monotonic client_at guard in invisible-call.mjs. Pref is
-- server-readable plaintext metadata until P01 + P05.
-- Counted in privacy previews (invisibleCallPref,
-- wouldDelete). No expiry: own pref persists like sky pref.
CREATE TABLE IF NOT EXISTS orbit_invisible_call_prefs (
  account_id uuid PRIMARY KEY
    REFERENCES orbit_accounts(id) ON DELETE CASCADE,
  invisible boolean NOT NULL,
  join_muted boolean NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  client_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
