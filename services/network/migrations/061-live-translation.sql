-- B54-B F25 Live Translation: owner BN<->EN glossary,
-- behind flag f25_live_translation (synthetic-only
-- like f05_memory_engine). NO machine translation:
-- lookup returns only owner-saved entries. Texts
-- server-readable plaintext until P01+P02+owner MT
-- choice. Delete nulls texts at rest, tombstones
-- reaped 30 d (cleanup glossary). Counted in privacy
-- previews (translationGlossary).
CREATE TABLE IF NOT EXISTS orbit_translation_glossary (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES orbit_accounts(id)
    ON DELETE CASCADE,
  client_id uuid NOT NULL,
  source_lang text NOT NULL CHECK (source_lang IN ('bn', 'en')),
  target_lang text NOT NULL CHECK (target_lang IN ('bn', 'en')),
  source_text text CHECK (source_text IS NULL OR
    char_length(source_text) BETWEEN 1 AND 500),
  target_text text CHECK (target_text IS NULL OR
    char_length(target_text) BETWEEN 1 AND 500),
  payload_hash text NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'deleted')),
  created_at timestamptz NOT NULL,
  deleted_at timestamptz,
  CHECK (source_lang <> target_lang),
  CHECK ((state = 'active' AND source_text IS NOT NULL
      AND target_text IS NOT NULL AND deleted_at IS NULL)
    OR (state = 'deleted' AND source_text IS NULL
      AND target_text IS NULL AND deleted_at IS NOT NULL)),
  UNIQUE (account_id, client_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS
  orbit_translation_glossary_phrase
  ON orbit_translation_glossary
    (account_id, source_lang, target_lang,
     lower(source_text))
  WHERE state = 'active';
CREATE INDEX IF NOT EXISTS orbit_translation_glossary_owner
  ON orbit_translation_glossary(account_id, state, created_at);
