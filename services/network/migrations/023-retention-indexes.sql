-- MB15 retention cleanup indexes. Cleanup deletes only expired or
-- long-ended operational rows, never message events or membership.
CREATE INDEX orbit_sessions_ended ON orbit_sessions(ended_at) WHERE ended_at IS NOT NULL;
CREATE INDEX orbit_invites_expiry ON orbit_invites(expires_at);
CREATE INDEX orbit_mls_key_packages_expiry ON orbit_mls_key_packages(expires_at);
CREATE INDEX orbit_push_tokens_updated ON orbit_push_tokens(updated_at);
CREATE INDEX orbit_attachments_expiry ON orbit_attachments(expires_at) WHERE status IN ('pending','ready');
