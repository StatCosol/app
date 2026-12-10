-- One checklist per audit. Once an audit has a statutory checklist
-- (audit_entry_sessions), its statutory points are the audit: a workspace
-- checklist point nobody touched (PENDING) no longer stops submission or the
-- report. Evidence attached to a point (UPLOADED) and generated remarks that
-- were not cross-checked still do, for every audit. Audits without a statutory
-- checklist keep the rule exactly as it was.
-- Replaces the function from 20261023_audit_fieldwork.sql, which is already
-- applied and must not be edited; the triggers keep pointing at this name.
CREATE OR REPLACE FUNCTION audit_fieldwork_closure_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_id uuid;
BEGIN
 IF TG_TABLE_NAME='audits' THEN target_id := NEW.id; ELSE target_id := NEW.audit_id; END IF;
 IF NEW.status IN ('SUBMITTED','APPROVED','PUBLISHED','COMPLETED','CLOSED') THEN
  PERFORM id FROM audits WHERE id=target_id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM audit_checklist_items WHERE audit_id=target_id) THEN
   IF EXISTS(
     SELECT 1 FROM audit_checklist_items i
      WHERE i.audit_id=target_id
        AND (i.status='UPLOADED'
          OR (i.automated_remarks IS NOT NULL AND NOT i.automation_reviewed)
          OR (i.status='PENDING' AND NOT EXISTS(SELECT 1 FROM audit_entry_sessions s WHERE s.audit_id=i.audit_id)))
   ) THEN
    RAISE EXCEPTION 'Review all audit evidence before submitting or finalizing' USING ERRCODE='23514';
   END IF;
   IF TG_TABLE_NAME='audits' AND NEW.status IN ('COMPLETED','CLOSED') AND EXISTS(SELECT 1 FROM audit_checklist_items WHERE audit_id=target_id AND status='NON_COMPLIED') THEN
    RAISE EXCEPTION 'Resolve audit point corrections before closing the audit' USING ERRCODE='23514';
   END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;
