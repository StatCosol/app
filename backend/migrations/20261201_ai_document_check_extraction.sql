-- AI document check now reads the uploaded file and stores what it read.
-- Mirrored by a boot patch in src/main.ts (no workflow runs migrations).
ALTER TABLE ai_document_checks
  ADD COLUMN IF NOT EXISTS source           VARCHAR(20) NOT NULL DEFAULT 'CONTRACTOR',
  ADD COLUMN IF NOT EXISTS extracted_fields JSONB NULL,
  ADD COLUMN IF NOT EXISTS extraction_mode  VARCHAR(20) NULL,
  ADD COLUMN IF NOT EXISTS summary          TEXT NULL,
  ADD COLUMN IF NOT EXISTS file_sha256      VARCHAR(64) NULL,
  ADD COLUMN IF NOT EXISTS ai_model         VARCHAR(100) NULL,
  ADD COLUMN IF NOT EXISTS created_by       UUID NULL;

CREATE INDEX IF NOT EXISTS idx_ai_doc_checks_source_doc
  ON ai_document_checks (source, document_id, created_at DESC);

-- Pre-upload checks waiting to be attached to the saved document.
CREATE INDEX IF NOT EXISTS idx_ai_doc_checks_pending_sha
  ON ai_document_checks (file_sha256, created_by)
  WHERE document_id IS NULL;
