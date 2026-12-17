-- A submitted audit keeps the score it was submitted with. One exception: the
-- auditor corrects a point the CRM queried before approval. The published
-- answers change then, so the score has to change with them. The correcting
-- transaction names the audit; every other update still keeps the old score.
CREATE OR REPLACE FUNCTION preserve_submitted_audit_score() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.submitted_at IS NOT NULL AND NOT (
    NEW.status='IN_PROGRESS' AND NEW.submitted_at IS NULL AND NEW.score IS NULL
    AND (OLD.status IN ('COMPLETED','CLOSED') OR EXISTS(
      SELECT 1 FROM audit_reports draft JOIN audit_reports issued ON issued.audit_id=draft.audit_id
      WHERE draft.audit_id=OLD.id AND draft.status='DRAFT' AND issued.status='PUBLISHED'
        AND draft.version_no>issued.version_no
    ))
  ) THEN
    NEW.submitted_at := OLD.submitted_at;
    IF NEW.status IS DISTINCT FROM OLD.status
      OR current_setting('statco.audit_query_correction', true) IS DISTINCT FROM OLD.id::text THEN
      NEW.score := OLD.score;
      NEW.score_calculated_at := OLD.score_calculated_at;
    END IF;
  END IF;
  RETURN NEW;
END $$;
